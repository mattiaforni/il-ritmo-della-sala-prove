// ============================================================
// Il ritmo della sala prove
// Vanilla JS + Firebase (Auth con account condiviso, Firestore, Storage)
// ============================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, getFirestore,
  collection, doc, addDoc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot,
  query, orderBy, serverTimestamp, writeBatch, arrayUnion, arrayRemove, deleteField, FieldPath
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getStorage, ref as storageRef, uploadBytesResumable, getDownloadURL, deleteObject
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { creaDiretta } from "./diretta.js";

// ---------- costanti ----------
// Email dell'unico account condiviso della band (creato in Console Firebase → Authentication).
// Non è una casella vera: serve solo a Firebase. La password non sta nel codice.
const BAND_EMAIL = window.BAND_EMAIL || "band@il-ritmo-della-sala-prove.web.app";
// Secondo account condiviso, per i fan: guardano scaletta e proposte e ascoltano, ma non modificano nulla
// (lo impongono le regole del database) e non vedono cassa e pagine personali. La password la imposta la band da Personale.
const FAN_EMAIL = window.FAN_EMAIL || "fan@il-ritmo-della-sala-prove.web.app";
const GENERALE_ID = "generale";
const PALETTE = ["#b4552d", "#d99a2b", "#5b7553", "#5a6b8c", "#8c5a7a", "#3a6b6b", "#a04a4a"];
const LIGHT_BG = new Set(["#d99a2b"]); // sfondi chiari: testo scuro
const SP_FALLBACK = "data:image/svg+xml," + encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='#1a9a48'>" +
  "<path d='M8.6 5.6 19.4 3.4v3.2L8.6 8.8z'/><path d='M9.6 6.2v11.4M18.4 4.2v11' stroke='#1a9a48' stroke-width='2' fill='none'/>" +
  "<ellipse cx='6.9' cy='17.9' rx='3' ry='2.3' transform='rotate(-18 6.9 17.9)'/>" +
  "<ellipse cx='15.7' cy='15.6' rx='3' ry='2.3' transform='rotate(-18 15.7 15.6)'/></svg>");
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
// A ogni pubblicazione aumentare insieme: APP_VERSION qui, "version" in version.json, CACHE in sw.js.
const APP_VERSION = "78";
// Versione dei dati salvati sul telefono: si aumenta solo quando serve una pulizia (vedi MIGRAZIONI).
const DATA_VERSION = 2;
// parti del setup di una canzone: legate alla parte, non alla persona (chi suona cosa cambia da pezzo a pezzo).
// Ogni canzone ha le sue parti (chiavi di canzoni.setup, anche con testo vuoto); oltre a queste si possono
// aggiungere parti con un nome libero (la chiave è il nome stesso, es. "Banjo").
const STRUMENTI = [
  { key: "chitarra1", nome: "Chitarra 1" },
  { key: "chitarra2", nome: "Chitarra 2" },
  { key: "acustica", nome: "Acustica" },
  { key: "basso", nome: "Basso" },
  { key: "batteria", nome: "Batteria" },
  { key: "tastiera", nome: "Tastiera" },
  { key: "fisarmonica", nome: "Fisarmonica" },
  { key: "voce", nome: "Voce" }
];
const ordineParte = (k) => { const i = STRUMENTI.findIndex(s => s.key === k); return i < 0 ? 100 : i; };
const nomeParte = (k) => STRUMENTI.find(s => s.key === k)?.nome || k;
const ordinaParti = (a, b) => ordineParte(a) - ordineParte(b) || a.localeCompare(b, "it");
// parti di una canzone, nell'ordine dell'elenco e poi quelle con nome libero
const partiDi = (c) => Object.keys(c.setup || {}).filter(k => typeof c.setup[k] === "string").sort(ordinaParti);
// parti con nome libero già usate in qualche canzone: si propongono anche nelle altre
function partiLibere() {
  const s = new Set();
  state.canzoni.forEach(c => Object.keys(c.setup || {}).forEach(k => { if (ordineParte(k) === 100) s.add(k); }));
  return [...s].sort(ordinaParti);
}
// dal nome scritto alla chiave: le parti dell'elenco e quelle già usate si riconoscono anche scritte diverse
function chiaveParte(nome) {
  let n = String(nome || "").replace(/["'`<>\\.]/g, "").trim().replace(/\s+/g, " ").slice(0, 24);
  if (!n) return "";
  const basso = n.toLowerCase();
  const std = STRUMENTI.find(s => s.nome.toLowerCase() === basso || s.key === basso);
  if (std) return std.key;
  const gia = partiLibere().find(k => k.toLowerCase() === basso);
  return gia || n.charAt(0).toUpperCase() + n.slice(1);
}
const SPOTIFY_RE = /https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/[A-Za-z0-9]+/;
const SONGSTERR_RE = /https:\/\/(?:www\.)?songsterr\.com\/a\/[^\s"'<>]+/;
// l'app Songsterr su Android apre solo le pagine delle canzoni su www.songsterr.com
const normalizzaSongsterr = (u) => String(u || "").replace(/^https:\/\/songsterr\.com/i, "https://www.songsterr.com").replace(/[?#].*$/, "");
// funzione che tiene aggiornate le playlist Spotify (vedi functions/index.js)
const PLAYLIST_FN = "https://us-central1-il-ritmo-della-sala-prove.cloudfunctions.net/playlist";
// notifiche push (vedi functions/notifiche.js): ognuno sceglie sul suo telefono quali ricevere
const NOTIFICHE_FN = "https://us-central1-il-ritmo-della-sala-prove.cloudfunctions.net/notifiche";
// password dei fan (la imposta, cambia o disattiva la band) e messaggi dei fan alla band: vedi functions/accesso.js
const ACCESSO_FN = "https://us-central1-il-ritmo-della-sala-prove.cloudfunctions.net/accesso";
const TAB_FN = "https://us-central1-il-ritmo-della-sala-prove.cloudfunctions.net/tab";
// prove dal calendario Google della band, in sola lettura (v70): vedi functions/calendario.js
const CALENDARIO_FN = "https://us-central1-il-ritmo-della-sala-prove.cloudfunctions.net/calendario";
// pagina di una tab (quella da cui la funzione sa scaricare), e il numero del pezzo su Songsterr (…-tab-s27)
const TAB_PAGINA_RE = /^https:\/\/(?:www\.)?songsterr\.com\/a\/wsa\/[^\s"'<>]+$/i;
const idSongsterr = (u) => { const m = String(u || "").replace(/[?#].*$/, "").match(/-s(\d+)(?:t\d+)?$/); return m ? Number(m[1]) : null; };
const EVENTI_PUSH = [
  { key: "proposta", nome: "Nuove proposte da votare" },
  { key: "task", nome: "Task assegnate a te" },
  { key: "registrazione", nome: "Nuove registrazioni" },
  { key: "diretta", nome: "Diretta dalla sala avviata" },
  { key: "scaletta", nome: "Proposte passate in scaletta" },
  { key: "bacheca", nome: "Post e commenti in Bacheca" },
  { key: "commento", nome: "Commenti alle registrazioni" }
];
// con quale elenco di eventi è stata salvata l'iscrizione sul telefono: le iscrizioni fatte prima della
// Bacheca (v41) ricevono anche quella (la funzione lo sa) e qui si aggiornano alla prima apertura
const EVENTI_PUSH_V = 3;
// eventi arrivati con ogni versione dell'elenco: le iscrizioni più vecchie li ricevono accesi
const NUOVI_DA_V = { 2: ["bacheca"], 3: ["commento"] };
const nuoviDopo = (v) => Object.entries(NUOVI_DA_V).filter(([k]) => Number(k) > (Number(v) || 1)).flatMap(([, e]) => e);
// i fan non hanno task e non votano: le proposte arrivano solo come novità
const eventiPush = () => state.fan
  ? EVENTI_PUSH.filter(e => e.key !== "task").map(e => e.key === "proposta" ? { ...e, nome: "Nuove proposte" } : e)
  : EVENTI_PUSH;
const PUSH_OK = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const IN_APP = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;

// ---------- configurazione ----------
const cfg = window.FIREBASE_CONFIG || {};
if (!cfg.projectId || cfg.projectId.includes("INCOLLA")) {
  document.getElementById("setup-notice").classList.remove("hidden");
  document.querySelector("main").classList.add("hidden");
  document.querySelector(".tabs").classList.add("hidden");
  throw new Error("Firebase non configurato: compila config.js");
}
const app = initializeApp(cfg);
let db;
try {
  db = initializeFirestore(app, IS_IOS
    ? { localCache: memoryLocalCache() }
    : { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  db = getFirestore(app);
}
const auth = getAuth(app);
const storage = getStorage(app);

// ---------- stato ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};
// Ogni voce porta i dati del telefono dalla versione precedente a quella indicata.
const MIGRAZIONI = {
  2: () => {
    // la tab "Persone" è diventata "Personale"; via le chiavi delle prime versioni
    if (store.get("prove_tab") === "persone") store.set("prove_tab", "personale");
    ["prove_user_google", "prove_login"].forEach(k => store.del(k));
  }
};
(function migraDatiLocali() {
  const da = Number(store.get("prove_data_version") || 1);
  if (da >= DATA_VERSION) return;
  for (let n = da + 1; n <= DATA_VERSION; n++) {
    try { MIGRAZIONI[n] && MIGRAZIONI[n](); } catch (e) { console.error("migrazione", n, e); }
  }
  store.set("prove_data_version", String(DATA_VERSION));
})();

const state = {
  account: null,
  accorda: null,               // accordatore aperto (v72): strumento, accordatura, La, corda scelta
  fan: false,                 // entrato con la password dei fan: sola lettura, niente cassa e pagine personali
  fanNome: store.get("prove_fan_nome"),   // il nome del fan resta sul telefono, come quello della band
  fanMenu: false,             // pannello del fan (tocco sul nome in alto)
  fanCambia: false,           // nel pannello: campo per cambiare nome
  user: store.get("prove_user"),
  userId: store.get("prove_user_id"),   // l'identità del telefono segue la persona anche se cambia nome
  renaming: null,                        // id della persona che si sta rinominando
  membri: [], canzoni: [], tasks: [], registrazioni: [], movimenti: [], bacheca: [],
  studio: [],                 // pezzi «Da cantare» (fuori da scaletta e proposte), di ognuno: collezione "studio" (v49)
  ready: { membri: false, canzoni: false, tasks: false, registrazioni: false, movimenti: false, bacheca: false, studio: false },
  studioNegato: false,
  appunti: [],                // appunti personali per pezzo: collezione "appunti", id <persona>_<canzone> (v68)
  appuntiNegati: false,       // le regole del database non includono ancora "appunti"
  editAppunti: null,          // id della canzone con gli appunti personali in modifica        // le regole del database non includono ancora "studio"
  studioModifica: false,
  cal: leggiCacheCalendario(), // prove dal calendario Google: { collegato, nome, prove, letto } (copia sul telefono)
  calLetto: 0,                // quando l'app l'ha chiesto alla funzione l'ultima volta (ms)
  calAperto: false,           // pagina «Prove in calendario» aperta (dal riquadro nella testata)
  odg: [],                    // ordine del giorno delle prove (v76): collezione "odg", id = giorno "AAAA-MM-GG", solo band
  odgNegato: false,           // le regole del database non includono ancora "odg"
  calProva: null,             // id della prova aperta nel calendario (pagina della prova con l'ODG)
  provaDiretta: false,        // la pagina della prova è stata aperta dalla riga «ODG» della Scaletta (non dall'elenco)
  odgAperto: null,            // pezzo dell'ODG aperto (task e appunti)
  odgFoglio: null,            // foglio «Aggiungi all'ODG»: { giorno, lista, scelti }
  calScroll: 0,
  calConf: null,              // in Personale: { collegato, nome, da, aggiornata, prove, errore }
  calConfStato: "",           // "" | "carico" | "errore"
  calForm: false, calOcc: false,      // «Da cantare» con i cestini al posto di Spartito e Canta
  accordi: null,              // pagina Accordi aperta: { id, trasp, scorri, vel }
  accFoglio: null,            // id del pezzo nel foglio «Accordi» (band: incolla o cambia il testo)
  cerca: null,                // foglio «Aggiungi un pezzo»: { q, stato: "" | "cerco" | "errore", errore, risultati }
  tabInCorso: new Set(),      // pezzi di cui la funzione sta scaricando la tab (la freccetta gira)
  subscribed: false,
  generaleOk: false,
  tab: (store.get("prove_tab") || "scaletta").replace("persone", "personale"),
  viewPerson: null,           // di chi si guarda la pagina personale (null = la propria)
  songPage: null,             // id della canzone aperta nella sua pagina (dentro Scaletta)
  listScroll: 0,              // dove era la lista della scaletta prima di aprire una canzone
  addTaskOpen: null,
  ltTaskOpen: null,           // id della canzone con "nuovo task" aperto nel lettore          // id della canzone con il modulo "nuovo task" aperto
  partePicker: null,          // id della canzone con l'elenco delle parti da aggiungere aperto
  parteAltro: false,          // nell'elenco: campo per una parte con nome libero
  editSetup: null,            // { song, key } riga di setup in modifica
  linkEdit: null,             // id della canzone con il modulo dei link aperto
  enrichTried: new Set(),
  votersOpen: new Set(),
  addOpen: { scaletta: false, proposte: false, personale: false, cassa: false },
  drafts: {},                 // songId → Set di nomi selezionati per il nuovo task
  tipoMov: "spesa",
  movOpen: null,
  pendingFiles: [],
  righeUpload: [],            // una riga per file scelto: { file, breve, data, ora, canzoneId, etichetta, salta }
  upload: { active: false, pct: 0, txt: "" },
  playId: null,
  coda: null,                 // registrazioni da ascoltare di fila (id), quella in riproduzione compresa
  push: null,                 // { endpoint, membroId, eventi } se le notifiche sono attive su questo telefono
  pushOcc: false,
  vaiCanzone: null,           // canzone da aprire appena arrivano i dati (tocco su una notifica)
  lettore: false,             // lettore a schermo intero aperto
  codaFonte: "",              // da dove viene la coda in ascolto ("Prova del 26 ottobre", "Preferite", il pezzo)
  dopoLettore: null,          // cosa fare appena il lettore si è chiuso (aprire la canzone, andare in Audio)
  ltTrascina: false,          // si sta trascinando la linea del lettore
  commentaPost: null,         // bacheca: post con il campo del commento aperto
  recInfo: null,              // registrazione con i dettagli aperti (file, chi l'ha caricata, Elimina)
  accesso: null,              // per la band: { attivo, password, aggiornata, da } dell'accesso dei fan
  accessoStato: "",             // "" | "carico" | "errore"
  pushRiep: null,               // { band: [id], fan: n | null }: chi ha le notifiche attive (solo band)
  commenti: [],                 // commenti alle registrazioni (collezione "commenti", dalla v43)
  commentiNegati: false,        // le regole del database non includono ancora "commenti"
  commentiReg: null,            // "id:modo": commenti aperti sotto una registrazione
  vaiReg: null,                 // registrazione da mostrare appena arrivano i dati (tocco su una notifica)
  pushRiepStato: "",            // "" | "carico" | "errore"
  accessoForm: false, accessoOcc: false, accessoVedi: false,
  spIcon: "icons/spotify.png",
  sigle: {},
  deniedShown: false
};

try { state.push = JSON.parse(store.get("prove_push") || "null"); } catch { state.push = null; }
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- formattazione ----------
const oggi = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parseIso = (iso) => { const [y, m, d] = (iso || "").split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const annoCorrente = new Date().getFullYear();
const fmtGiorno = (iso) => {
  if (!iso) return "";
  const d = parseIso(iso);
  const s = d.toLocaleDateString("it-IT", { day: "numeric", month: "long" });
  return d.getFullYear() === annoCorrente ? s : `${s} ${d.getFullYear()}`;
};
const fmtDataLunga = (iso) => {
  if (!iso) return "Senza data";
  const d = parseIso(iso);
  const opts = { weekday: "long", day: "numeric", month: "long" };
  if (d.getFullYear() !== annoCorrente) opts.year = "numeric";
  const s = d.toLocaleDateString("it-IT", opts);
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const fmtDdMm = (iso) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return Number(y) === annoCorrente ? `${d}/${m}` : `${d}/${m}/${y.slice(2)}`;
};
const fmtTime = (sec) => {
  if (!isFinite(sec) || sec <= 0) return "";
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const EUR = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const NUM = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const euro = (cent) => EUR.format((cent || 0) / 100);
const fmtMB = (b) => b ? (b / 1048576).toLocaleString("it-IT", { maximumFractionDigits: 1 }) + " MB" : "";

// ---------- persone: colori e sigle a tre lettere ----------
function computeSigle() {
  const map = {}, used = new Set();
  state.membri.forEach(m => {
    const clean = m.nome.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z ]/g, "").trim();
    const words = clean.split(/\s+/).filter(Boolean);
    let s = (words.join("").slice(0, 3) || m.nome.slice(0, 3)).toUpperCase();
    if (used.has(s) && words.length > 1) s = (words[0][0] + words[words.length - 1].slice(0, 2)).toUpperCase();
    const base = s; let k = 2;
    while (used.has(s)) { s = base.slice(0, 2) + k++; }
    used.add(s); map[m.nome] = s;
  });
  state.sigle = map;
}
const colorOf = (nome) => {
  const i = state.membri.findIndex(m => m.nome === nome);
  return i < 0 ? "#8a7d70" : PALETTE[i % PALETTE.length];
};
const siglaOf = (nome) => state.sigle[nome] || String(nome || "?").slice(0, 3).toUpperCase();
const iniTag = (nome) => {
  const c = colorOf(nome);
  return `<span class="ini${LIGHT_BG.has(c) ? " light" : ""}" style="background:${c}" title="${esc(nome)}">${esc(siglaOf(nome))}</span>`;
};
function whoTags(nomi = []) {
  const tutti = state.membri.length > 1 && state.membri.every(m => nomi.includes(m.nome));
  if (tutti) return `<span class="who"><span class="tutti">Tutti</span></span>`;
  return nomi.length ? `<span class="who">${nomi.map(iniTag).join("")}</span>` : "";
}

// ---------- canzoni ----------
const isGenerale = (c) => c.id === GENERALE_ID || c.stato === "generale";
// pezzi nostri: canzoni della band, non su Spotify (niente ricerca automatica, niente icone, fuori dalle playlist)
const isNostro = (c) => !!(c && c.nostro);
const scaletta = () => state.canzoni.filter(c => !isGenerale(c) && c.stato !== "proposta");
const proposte = () => state.canzoni.filter(c => c.stato === "proposta");
// Voti: la band in "reazioni" (nome → "up"/"down"), dalla v43 i fan in "votiFan"
// (id del telefono → { voto, nome, il }, li scrive la funzione "accesso"). Ogni voto vale uno.
const votiFanDi = (c, v) => Object.values(c.votiFan || {}).filter(x => x && x.voto === v);
const contaVoti = (c, v) => Object.values(c.reazioni || {}).filter(x => x === v).length + votiFanDi(c, v).length;
// classifica delle proposte: più 👍 prima; a parità, meno 👎; poi la più vecchia
const perClassifica = (a, b) => contaVoti(b, "up") - contaVoti(a, "up") || contaVoti(a, "down") - contaVoti(b, "down") || (a.ordine || 0) - (b.ordine || 0);
// il voto di chi usa l'app: la persona della band o il telefono del fan
const mioVoto = (c) => state.fan ? ((c.votiFan || {})[fanId()] || {}).voto || null : (state.user ? (c.reazioni || {})[state.user] || null : null);
const conMioVoto = (c, voto) => state.fan
  ? { ...c, votiFan: { ...(c.votiFan || {}), [fanId()]: voto ? { voto, nome: state.fanNome || "" } : undefined } }
  : { ...c, reazioni: { ...(c.reazioni || {}), [state.user]: voto } };
// dove finisce una proposta nella classifica di chi usa l'app dopo il suo voto
function posizioneDopoVoto(id, voto) {
  const lista = proposte()
    .map(c => c.id === id ? conMioVoto(c, voto) : c)
    .filter(c => mioVoto(c)).sort(perClassifica);
  return { pos: lista.findIndex(c => c.id === id) + 1, tot: lista.length };
}
const msgPosizione = (id, voto) => { const { pos, tot } = posizioneDopoVoto(id, voto); return pos ? ` Ora è ${pos}ª su ${tot}.` : ""; };
const tasksOf = (id) => state.tasks.filter(t => t.canzoneId === id);
// Task con più persone: ognuno spunta la sua parte (campo fattiDa, elenco di nomi);
// la task è fatta quando l'hanno spuntata tutti. Task senza fattiDa (vecchie): vale "fatto".
const assegnati = (t) => t.assegnatari || [];
const multipla = (t) => assegnati(t).length > 1;
function fattiDi(t) {
  if (multipla(t) && Array.isArray(t.fattiDa)) return t.fattiDa.filter(n => assegnati(t).includes(n));
  return t.fatto ? assegnati(t).slice() : [];
}
const taskFatta = (t) => multipla(t) ? assegnati(t).every(n => fattiDi(t).includes(n)) : !!t.fatto;
const parteFatta = (t, nome) => multipla(t) ? fattiDi(t).includes(nome) : !!t.fatto;
const recsOf = (id) => state.registrazioni.filter(r => r.canzoneId === id);
// dentro lo stesso giorno le registrazioni vanno nell'ordine in cui sono state caricate (l'ordine della prova)
const msDi = (t) => (t && t.toMillis ? t.toMillis() : t && t.seconds ? t.seconds * 1000 : 0);
const perOrdineDiProva = (a, b) => msDi(a.creato) - msDi(b.creato) || String(a.nomeFile || "").localeCompare(String(b.nomeFile || ""), "it", { numeric: true });
// riproduzione di fila: le registrazioni dello stesso giorno (da Audio) o della stessa canzone (dalla sua pagina)
const codaGiorno = (data) => state.registrazioni.filter(r => (r.data || "") === (data || "")).sort(perOrdineDiProva).map(r => r.id);
const codaCanzone = (canzoneId) => recsOf(canzoneId).slice().sort(perData).map(r => r.id);
// preferite: le registrazioni venute meglio (campo preferita), nell'ordine della scaletta, poi proposte,
// poi quelle senza canzone; a parità di canzone dalla più recente
const perData = (a, b) => String(b.data || "").localeCompare(String(a.data || "")) || perOrdineDiProva(b, a);
function preferite() {
  const ordine = [...scaletta(), ...proposte()].map(c => c.id);
  const pos = (r) => { const i = ordine.indexOf(r.canzoneId); return i < 0 ? ordine.length : i; };
  return state.registrazioni.filter(r => r.preferita).sort((a, b) => pos(a) - pos(b) || perData(a, b));
}
const codaPreferite = () => preferite().map(r => r.id);
// la nostra registrazione di un pezzo: la preferita se c'è, altrimenti la più recente
function regDelPezzo(c) {
  const rs = recsOf(c.id);
  return rs.find(r => r.preferita) || rs.slice().sort(perData)[0] || null;
}
// la «scaletta suonata da noi»: per ogni pezzo in scaletta la sua registrazione (i pezzi senza si saltano)
const codaScaletta = () => scaletta().map(regDelPezzo).filter(Boolean).map(r => r.id);
// la coda da cui parte una registrazione dipende da dove la si tocca: blocco delle preferite, pagina della canzone o giorno
function codaDi(btn, id) {
  const r = state.registrazioni.find(x => x.id === id);
  if (btn.closest(".pref-group")) return codaPreferite();
  return r && btn.closest(".pagina") && r.canzoneId ? codaCanzone(r.canzoneId) : codaGiorno(r && r.data);
}
const pct = (d, t) => t ? Math.round(d / t * 100) : 0;
const songQuery = (c) => c.titolo + (c.artista ? " " + c.artista : "");

// link che su Android chiedono di aprire l'app, con ripiego sul browser
function appLink(httpsUrl, pkg) {
  if (!IS_ANDROID) return `href="${esc(httpsUrl)}" target="_blank" rel="noopener"`;
  const u = new URL(httpsUrl);
  const intent = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=${pkg};` +
    `S.browser_fallback_url=${encodeURIComponent(httpsUrl)};end`;
  return `href="${esc(intent)}"`;
}
// Con le playlist collegate il brano si apre "dentro" la playlist della sua sezione:
// finito il brano, Spotify continua con i successivi della scaletta (o delle proposte).
// Parametro "context" non documentato da Spotify: se lo ignora, si apre il brano da solo come prima.
function linkSpotify(c) {
  const track = (c.spotifyUrl || "").match(/track\/([A-Za-z0-9]+)/);
  if (!track) return null;
  const info = playlistInfo();
  const kind = c.stato === "proposta" ? "proposte" : "scaletta";
  const pl = info && (String(info[kind] || "").match(/playlist\/([A-Za-z0-9]+)/) || [])[1];
  if (!pl) return { url: c.spotifyUrl, kind: null };
  return { url: `https://open.spotify.com/track/${track[1]}?context=${encodeURIComponent("spotify:playlist:" + pl)}`, kind };
}
// icone a linea sottile (simboli in index.html)
const IC = (nome, cls = "i") => `<svg class="${cls}" aria-hidden="true"><use href="#i-${nome}"/></svg>`;
// logo di Spotify a tinta unica (maschera sull'icona ufficiale, colore del testo)
const SP_ICO = `<span class="ico-sp" aria-hidden="true"></span>`;
// icona Spotify: icons/spotify.png; se non si carica, un'icona di ripiego
document.addEventListener("error", e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains("ico-sp")) return;
  if (img.getAttribute("src") !== state.spIcon) { img.src = state.spIcon; return; }
  if (state.spIcon.endsWith(".svg")) state.spIcon = "icons/spotify.png";
  else if (state.spIcon.endsWith(".png")) state.spIcon = SP_FALLBACK;
  else return;
  document.querySelectorAll("img.ico-sp").forEach(i => { i.src = state.spIcon; });
}, true);

// ---------- playlist Spotify ----------
// Le playlist "Scaletta" e "Proposte" stanno sull'account Spotify collegato e le scrive
// solo la funzione. I loro link arrivano nel documento Generale (campo playlist).
const playlistInfo = () => state.canzoni.find(c => c.id === GENERALE_ID)?.playlist || null;
const haLinkSpotify = (c) => SPOTIFY_RE.test(c.spotifyUrl || "");
function contaBrani(lista) {
  const con = lista.filter(haLinkSpotify).length, nostri = lista.filter(isNostro).length;
  return { con, nostri, senza: lista.length - con - nostri };
}
function descriviBrani(lista) {
  const { con, nostri, senza } = contaBrani(lista);
  return `${con} ${con === 1 ? "brano" : "brani"}${senza ? ` · ${senza} senza link` : ""}${nostri ? ` · ${nostri} ${nostri === 1 ? "nostro" : "nostri"}` : ""}`;
}
// accordatore (v73, solo band): bottoncino sopra il «+» della Scaletta, sempre a portata di pollice
function acFab() {
  return `<button type="button" class="fab fab-mini" data-action="ac-apri" aria-label="Accordatore" title="Accordatore">${IC("diapason")}</button>`;
}
function plStrip(kind) {
  const info = playlistInfo();
  if (!info || !info[kind]) return "";
  const lista = kind === "scaletta" ? scaletta() : proposte();
  return `
    <a class="pl-strip" ${appLink(info[kind], "com.spotify.music")} data-link>
      ${SP_ICO}
      <span class="pl-txt"><b>${kind === "scaletta" ? "Playlist della scaletta" : "Playlist delle proposte"}</b><small>${descriviBrani(lista)}${kind === "proposte" ? " · dalla più votata" : ""}</small></span>
      <span class="pl-go" aria-hidden="true">${IC("freccia")}</span>
    </a>`;
}
async function chiamaPlaylist(op, extra = {}, keepalive = false) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(PLAYLIST_FN, {
    method: "POST", keepalive,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ op, ...extra })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `errore ${r.status}`);
  return j;
}
// ---------- notifiche push ----------
async function chiamaNotifiche(op, extra = {}, keepalive = false) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(NOTIFICHE_FN, {
    method: "POST", keepalive,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ op, ...extra })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `errore ${r.status}`);
  return j;
}
function salvaPush(p) {
  state.push = p;
  if (p) store.set("prove_push", JSON.stringify(p)); else store.del("prove_push");
}
const chiaveInByte = (b64) => {
  const s = (b64 + "=".repeat((4 - b64.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
// segnala un evento: le notifiche le prepara e le manda la funzione (chi fa l'azione non la riceve)
function notifica(tipo, extra = {}) {
  if (!auth.currentUser || state.fan) return;
  chiamaNotifiche("evento", { tipo, da: state.user || "", ...extra }, true).catch(e => console.warn("[notifiche]", e.message));
}
// l'id del telefono del fan: lo stesso dei mi piace in Bacheca; nelle iscrizioni alle notifiche
// e nei post serve a non mandargli i suoi post e a trovarlo quando qualcuno gli risponde
function fanId() {
  let id = store.get("prove_fan_id");
  if (!id) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); store.set("prove_fan_id", id); }
  return id;
}
async function attivaNotifiche() {
  if (!state.userId && !state.fan) { toast("Scegli prima il tuo nome."); return; }
  state.pushOcc = true; render();
  try {
    // il permesso va chiesto subito, dentro il tocco sul pulsante
    const permesso = await Notification.requestPermission();
    if (permesso !== "granted") {
      toast(permesso === "denied" ? "Notifiche bloccate: si riattivano dalle impostazioni del telefono." : "Notifiche non attivate.");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await chiamaNotifiche("chiave");
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chiaveInByte(publicKey) });
    const eventi = eventiPush().map(e => e.key);
    const membroId = state.fan ? null : state.userId;
    await chiamaNotifiche("iscrivi", { sub: sub.toJSON(), membroId, eventi, ...(state.fan ? { fanId: fanId() } : {}) });
    salvaPush({ endpoint: sub.endpoint, membroId, fan: state.fan, eventi, eventiV: EVENTI_PUSH_V });
    toast("Notifiche attive su questo telefono.");
    if (!state.fan) caricaRiepilogoPush();
  } catch (e) {
    toast("Notifiche non attivate: " + (e.message || e));
  } finally {
    state.pushOcc = false; render();
  }
}
async function disattivaNotifiche() {
  const p = state.push;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe().catch(() => {});
  } catch (e) { /* niente da togliere */ }
  if (p) chiamaNotifiche("disiscrivi", { endpoint: p.endpoint }).catch(() => {});
  salvaPush(null);
  render();
  toast("Notifiche disattivate su questo telefono.");
  if (!state.fan) setTimeout(caricaRiepilogoPush, 800);
}
// tiene allineata l'iscrizione: persona cambiata sul telefono, permesso tolto, iscrizione rinnovata dal browser.
// I fan si riscrivono a ogni apertura: se la band ha cambiato la password, l'iscrizione passa a quella nuova.
async function riallineaNotifiche() {
  if (!state.push || !PUSH_OK || !auth.currentUser) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub || Notification.permission !== "granted") { salvaPush(null); render(); return; }
    const membroId = state.fan ? null : state.userId;
    const cambiata = sub.endpoint !== state.push.endpoint || (state.push.membroId || null) !== membroId || !!state.push.fan !== state.fan;
    // eventi arrivati dopo l'iscrizione (es. Bacheca): partono accesi
    const vecchia = (Number(state.push.eventiV) || 1) < EVENTI_PUSH_V;
    const ammessi = eventiPush().map(e => e.key);
    const eventi = [...state.push.eventi, ...nuoviDopo(state.push.eventiV)].filter((k, i, a) => ammessi.includes(k) && a.indexOf(k) === i);
    if (cambiata || state.fan) {
      if (!membroId && !state.fan) return;
      await chiamaNotifiche("iscrivi", { sub: sub.toJSON(), membroId, eventi, ...(state.fan ? { fanId: fanId() } : {}) });
      if (sub.endpoint !== state.push.endpoint) chiamaNotifiche("disiscrivi", { endpoint: state.push.endpoint }).catch(() => {});
      salvaPush({ ...state.push, endpoint: sub.endpoint, membroId, fan: state.fan, eventi, eventiV: EVENTI_PUSH_V });
    } else if (vecchia) {
      await chiamaNotifiche("preferenze", { endpoint: sub.endpoint, eventi });
      salvaPush({ ...state.push, eventi, eventiV: EVENTI_PUSH_V });
      render();
    }
  } catch (e) { console.warn("[notifiche] riallineamento", e.message); }
}
function notificheCorpo() {
  if (IS_IOS && !IN_APP) {
    return `<p class="nt-txt">Su iPhone le notifiche arrivano solo all'app aggiunta alla schermata Home. In Safari tocca <b>Condividi</b> → <b>Aggiungi alla schermata Home</b>, poi apri l'app da lì e torna qui.</p>`;
  }
  if (!PUSH_OK) return `<p class="nt-txt">Questo browser non riceve notifiche.</p>`;
  if (Notification.permission === "denied" && !state.push) {
    return `<p class="nt-txt">Le notifiche dell'app sono bloccate nelle impostazioni del telefono: vanno riattivate lì, poi torna qui.</p>`;
  }
  if (!state.push) {
    return `<p class="nt-txt">Avvisi sul telefono anche ad app chiusa: proposte nuove, ${state.fan ? "" : "task assegnate a te, "}registrazioni e commenti, diretta, passaggi in scaletta e post in Bacheca. Poi scegli quali tenere.</p>
      <button class="btn fill" data-action="push-attiva" ${state.pushOcc ? "disabled" : ""}>${state.pushOcc ? "Attivo…" : "Attiva notifiche"}</button>`;
  }
  const vecchia = (Number(state.push.eventiV) || 1) < EVENTI_PUSH_V;
  return eventiPush().map(e => {
    const on = state.push.eventi.includes(e.key) || (vecchia && nuoviDopo(state.push.eventiV).includes(e.key));
    return `<button class="nt-row" data-action="push-evento" data-key="${e.key}" aria-pressed="${on}"><span class="nt-box">${on ? IC("check") : ""}</span><span>${e.nome}</span></button>`;
  }).join("") + `<button class="btn quiet nt-off" data-action="push-disattiva">Disattiva su questo telefono</button>`;
}
function notificheCard() {
  return `
    <article class="card ntcard">
      <h3 class="sec-title">Notifiche <small>${state.push ? "attive su questo telefono" : ""}</small></h3>
      <div class="pg-sec">${notificheCorpo()}${riepilogoPush()}</div>
    </article>`;
}
// chi della band ha le notifiche attive e quanti fan: si legge dalla funzione quando si apre Personale
async function caricaRiepilogoPush() {
  if (state.fan || !auth.currentUser || state.pushRiepStato === "carico") return;
  state.pushRiepStato = "carico";
  try { state.pushRiep = await chiamaNotifiche("riepilogo"); state.pushRiepStato = ""; }
  catch (e) { console.warn("[notifiche] riepilogo", e.message); state.pushRiepStato = "errore"; }
  render();
}
const elencoNomi = (l) => l.length > 1 ? l.slice(0, -1).join(", ") + " e " + l[l.length - 1] : (l[0] || "");
function riepilogoPush() {
  const r = state.pushRiep;
  if (!r || !Array.isArray(r.band)) return "";
  const con = state.membri.filter(m => r.band.includes(m.id)).map(m => m.nome);
  const senza = state.membri.filter(m => !r.band.includes(m.id)).map(m => m.nome);
  const fan = typeof r.fan === "number" ? ` · ${r.fan === 1 ? "1 telefono" : r.fan + " telefoni"} di fan` : "";
  const t = (con.length ? `Attive per ${elencoNomi(con)}` : "Nessuno della band le ha attive") + fan + "."
    + (con.length && senza.length ? ` Mancano ${elencoNomi(senza)}.` : "");
  return `<p class="nt-riep">${esc(t)}</p>`;
}

// ---------- invito alle notifiche ----------
// Una volta sola per telefono: appena l'app è pronta e la persona ha un nome, chi non ha le notifiche
// e può ancora attivarle trova un foglio con «Non ora» e «Attiva» (il telefono chiede il permesso solo
// dentro un tocco, quindi non si possono accendere da sole). Su iPhone, fuori dall'app aggiunta alla
// Home, spiega come aggiungerla. Chi le ha bloccate nelle impostazioni non vede niente.
let invitoTimer = null;
function invitoPossibile() {
  if (!state.account || state.push || store.get("prove_invito_push")) return null;
  if (novitaTabDaMostrare() || novitaFanDaMostrare()) return null;   // prima le novità, poi (eventualmente) l'invito
  if (state.fan ? !state.fanNome : !state.userId) return null;
  if (IS_IOS && !IN_APP) return "ios";
  if (!PUSH_OK || Notification.permission === "denied") return null;
  return "attiva";
}
function controllaInvito() {
  if (invitoTimer || !invitoPossibile()) return;
  invitoTimer = setTimeout(() => {
    invitoTimer = null;
    const tipo = invitoPossibile();
    // non sopra altre finestre (nome, pannello del fan, lettore): riprova al prossimo aggiornamento
    if (!tipo || document.hidden || state.lettore || document.querySelector(".overlay:not(.hidden)")) return;
    store.set("prove_invito_push", String(Date.now()));
    mostraInvito(tipo);
  }, 1500);
}
function mostraInvito(tipo) {
  const cosa = state.fan
    ? "Un avviso sul telefono quando c'è un post nuovo in Bacheca o qualcuno risponde ai tuoi commenti, quando arriva una proposta, la band carica una registrazione o va in diretta."
    : "Un avviso sul telefono quando qualcuno scrive in Bacheca, propone un pezzo, carica una registrazione o avvia la diretta, e quando ti assegnano una task.";
  const dove = state.fan ? "Le scegli e le spegni toccando il tuo nome in alto." : "Le scegli e le spegni da Personale.";
  $("#invito-card").innerHTML = tipo === "ios" ? `
      <h2 class="overlay-title">Notifiche su iPhone</h2>
      <p class="overlay-sub">${cosa}</p>
      <p class="overlay-sub">Su iPhone arrivano solo all'app aggiunta alla schermata Home: in Safari tocca <b>Condividi</b> → <b>Aggiungi alla schermata Home</b>, poi apri l'app da lì e attivale.</p>
      <div class="fan-azioni"><button class="btn fill" data-action="invito-chiudi">Ho capito</button></div>`
    : `
      <h2 class="overlay-title">Vuoi le notifiche?</h2>
      <p class="overlay-sub">${cosa}</p>
      <p class="overlay-sub">${dove}</p>
      <div class="fan-azioni"><button class="btn quiet" data-action="invito-chiudi">Non ora</button><button class="btn fill" data-action="invito-attiva">Attiva</button></div>`;
  $("#invito-push").classList.remove("hidden");
}
const chiudiInvito = () => $("#invito-push")?.classList.add("hidden");

// ---------- novità di Spartito e Canta ----------
// Una volta per telefono (prove_novita_tab = NOVITA_TAB), a chi suona e ai fan con il nome, appena l'app
// aggiornata è pronta: due pagine con le schermate. Prima delle novità dei fan e dell'invito alle notifiche.
const NOVITA_TAB = "58";
let novitaTabTimer = null, novitaTabPagina = 0;
const novitaTabDaMostrare = () => !!(state.account && (state.fan ? state.fanNome : state.userId) && store.get("prove_novita_tab") !== NOVITA_TAB);
function controllaNovitaTab() {
  if (novitaTabTimer || !novitaTabDaMostrare()) return;
  novitaTabTimer = setTimeout(() => {
    novitaTabTimer = null;
    if (!novitaTabDaMostrare() || document.hidden || state.lettore || document.querySelector(".overlay:not(.hidden)") || !$("#spartito-ov").classList.contains("hidden")) return;
    store.set("prove_novita_tab", NOVITA_TAB);
    novitaTabPagina = 0; disegnaNovitaTab();
    $("#novita-tab").classList.remove("hidden");
  }, 900);
}
function disegnaNovitaTab() {
  const band = !state.fan;
  const voce = (ic, tit, testo) => `<div class="nf-voce">${ic}<div><b>${tit}</b><span>${testo}</span></div></div>`;
  const pagine = [
    { tit: "Spartito e tablature", sub: "Le tab dei pezzi, da leggere mentre suona la base.", img: "img/novita-spartito.webp", alt: "Lo Spartito con i comandi chiusi e aperti",
      voci: [
        voce(CLEF.replace('class="ico"', 'class="i"'), "Dalla pagina del pezzo", band ? "La chiave apre lo Spartito, il microfono Canta. La lente sceglie la tablatura: da Songsterr o un file Guitar Pro vostro." : "La chiave apre lo Spartito, il microfono Canta."),
        voce(IC("paletta"), "I comandi sono in basso", "Il primo tasto sceglie lo strumento. Tira su la barra per parti, tonalità, metronomo e suoni; tocca lo spartito per richiuderla."),
        voce(IC("tonalita"), "Accordature", "Accanto allo strumento c'è l'accordatura, per esempio «Drop D». Abbassando la tonalità scegli se spostare i tasti o accordare più basso.")
      ] },
    { tit: "Canta", sub: "Esercitati a cantare sui pezzi della band, con la base.", img: "img/novita-canta.webp", alt: "Canta: le note che scorrono e la linea della voce",
      voci: [
        voce(IC("mic"), "Canta sulla base", "Le note scorrono verso la riga rossa e la tua voce è la linea nera: se sta sulla nota sei intonato. Un'ottava sotto va bene lo stesso."),
        voce(IC("cuffie"), "Con le cuffie", "Così il microfono sente solo te. In pausa la base resta dov'è e riparte dopo il conto alla rovescia."),
        band ? voce(IC("nota"), "Da provare", "In Personale aggiungi i pezzi che non sono né in scaletta né fra le proposte, per esercitarti.")
             : voce(IC("stella"), "Il punteggio", "Alla fine vedi quanto sei stato intonato, parte per parte.")
      ] }
  ];
  const p = pagine[novitaTabPagina];
  const punti = `<span class="nt-punti" aria-hidden="true">${pagine.map((_, i) => `<i class="${i === novitaTabPagina ? "on" : ""}"></i>`).join("")}</span>`;
  const tasti = novitaTabPagina === 0
    ? `<button class="btn quiet" data-action="nt-chiudi">Salta</button><button class="btn fill" data-action="nt-avanti">Avanti</button>`
    : `<button class="btn quiet" data-action="nt-indietro">Indietro</button><button class="btn fill" data-action="nt-chiudi">Ho capito</button>`;
  $("#novita-tab-card").innerHTML = `
    <h2 class="overlay-title">${p.tit}</h2>
    <p class="overlay-sub">${p.sub}</p>
    <img class="nt-img" src="${p.img}" alt="${p.alt}">
    <div class="nf-voci">${p.voci.join("")}</div>
    <div class="fan-azioni">${punti}${tasti}</div>`;
  $("#novita-tab-card").scrollTop = 0;
}
function chiudiNovitaTab() { $("#novita-tab")?.classList.add("hidden"); render(); }
$("#novita-tab")?.addEventListener("click", e => {
  if (e.target.id === "novita-tab") { chiudiNovitaTab(); return; }
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
// scorrere a destra e a sinistra cambia pagina
(() => {
  const el = $("#novita-tab"); if (!el) return; let x0 = null;
  el.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener("touchend", e => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) < 50) return;
    const n = Math.max(0, Math.min(1, novitaTabPagina + (dx < 0 ? 1 : -1)));
    if (n !== novitaTabPagina) { novitaTabPagina = n; disegnaNovitaTab(); }
  }, { passive: true });
})();

// ---------- novità per i fan ----------
// Una volta per telefono e per novità (prove_novita_fan = NOVITA_FAN), solo ai fan con il nome:
// cosa possono fare di nuovo nell'app. Compare prima dell'invito alle notifiche.
const NOVITA_FAN = "43";
let novitaTimer = null;
const novitaFanDaMostrare = () => !!(state.fan && state.account && state.fanNome && store.get("prove_novita_fan") !== NOVITA_FAN && !novitaTabDaMostrare());
function controllaNovitaFan() {
  if (novitaTimer || !novitaFanDaMostrare()) return;
  novitaTimer = setTimeout(() => {
    novitaTimer = null;
    if (!novitaFanDaMostrare() || document.hidden || state.lettore || document.querySelector(".overlay:not(.hidden)")) return;
    store.set("prove_novita_fan", NOVITA_FAN);
    $("#novita-card").innerHTML = `
      <h2 class="overlay-title">Novità per i fan</h2>
      <p class="overlay-sub">Tre cose nuove nell'app.</p>
      <div class="nf-voci">
        <div class="nf-voce">${IC("piu")}<div><b>Proponi canzoni</b><span>In Proposte tocca il + in basso a destra: la tua proposta va fra quelle della band.</span></div></div>
        <div class="nf-voce">${IC("su")}<div><b>Vota le proposte</b><span>Pollice su o pollice giù su ogni proposta: il tuo voto conta come quello di chi suona.</span></div></div>
        <div class="nf-voce">${IC("audio")}<div><b>Commenta le registrazioni</b><span>Mentre ascolti, in fondo al lettore. Sotto le registrazioni già commentate tocca «commenti».</span></div></div>
      </div>
      <div class="fan-azioni"><button class="btn quiet" data-action="novita-proposte">Vai alle proposte</button><button class="btn fill" data-action="novita-chiudi">Ho capito</button></div>`;
    $("#novita-fan").classList.remove("hidden");
  }, 900);
}
function chiudiNovitaFan() { $("#novita-fan")?.classList.add("hidden"); render(); }
$("#novita-fan")?.addEventListener("click", e => {
  if (e.target.id === "novita-fan") { chiudiNovitaFan(); return; }
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
$("#invito-push")?.addEventListener("click", e => {
  if (e.target.id === "invito-push") { chiudiInvito(); return; }
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
// ---------- accesso dei fan ----------
// la band imposta la password; i fan pubblicano in Bacheca
async function chiamaAccesso(op, extra = {}) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(ACCESSO_FN, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ op, da: state.fan ? (state.fanNome || "") : (state.user || ""), ...extra })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `errore ${r.status}`);
  return j;
}
async function caricaAccesso() {
  if (state.fan || state.accessoStato === "carico") return;
  state.accessoStato = "carico";
  try { state.accesso = await chiamaAccesso("stato"); state.accessoStato = ""; }
  catch (e) { console.warn("[accesso]", e.message); state.accessoStato = "errore"; }
  render();
}
// la password dei fan non può essere quella della band: si prova a entrare come band con un'app separata
async function eLaPasswordDellaBand(pw) {
  const prova = getAuth(initializeApp(cfg, "verifica-" + Date.now()));
  try { await signInWithEmailAndPassword(prova, BAND_EMAIL, pw); await signOut(prova).catch(() => {}); return true; }
  catch (e) { return false; }
}
// link d'invito: contiene la password, così il fan scrive solo il nome
const linkInvito = () => `${location.origin}/?fan=${encodeURIComponent((state.accesso && state.accesso.password) || "")}`;
function invitoFan() {
  const pw = (state.accesso && state.accesso.password) || "";
  return `Il ritmo della sala prove: la scaletta, le registrazioni delle prove, la diretta dalla sala e una bacheca per scriverci.\n` +
    `Entra da qui: ${linkInvito()}\n` +
    `(se te la chiede, la password da fan è: ${pw})`;
}
const quandoGiorno = (t) => t ? new Date(t).toLocaleDateString("it-IT", { day: "numeric", month: "long" }) : "";
function accessoCard() {
  const a = state.accesso;
  let corpo;
  if (!a) {
    corpo = state.accessoStato === "errore"
      ? `<p class="nt-txt">Non riesco a leggere l'accesso dei fan.</p><button class="btn quiet" data-action="accesso-riprova">Riprova</button>`
      : `<p class="nt-txt">Controllo l'accesso dei fan…</p>`;
  } else if (state.accessoForm) {
    corpo = `
      <form class="am-form" data-form="accesso">
        <input class="field" name="password" data-keep="accesso-pw" placeholder="Password per i fan" minlength="6" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" required>
        <button class="btn fill" type="submit" ${state.accessoOcc ? "disabled" : ""}>${state.accessoOcc ? "Salvo…" : "Salva"}</button>
        <button type="button" class="btn quiet" data-action="accesso-annulla">Annulla</button>
      </form>
      <p class="am-hint">Almeno 6 caratteri, diversa da quella della band.${a.attivo ? " Chi usa quella di adesso esce entro un'ora." : ""}</p>`;
  } else if (!a.attivo) {
    corpo = `<p class="nt-txt">Una seconda password per i fan, da mandare con il link d'invito. Entrano con il loro nome e vedono Scaletta, Proposte, Audio e Bacheca.</p>
      <button class="btn fill" data-action="accesso-apri">Imposta la password</button>`;
  } else {
    const pw = a.password || "";
    corpo = `
      <div class="am-row"><span class="am-lbl">Password</span><span class="am-pw">${state.accessoVedi ? esc(pw) : "•".repeat(Math.min(pw.length || 8, 12))}</span>
        <button class="btn quiet am-mini" data-action="accesso-vedi">${state.accessoVedi ? "nascondi" : "mostra"}</button></div>
      ${a.aggiornata ? `<p class="am-meta">Impostata il ${esc(quandoGiorno(a.aggiornata))}${a.da ? ` da ${esc(a.da)}` : ""}.</p>` : ""}
      <div class="am-actions">
        <button class="btn fill" data-action="accesso-invita">Manda l'invito</button>
        <button class="btn quiet" data-action="accesso-apri">Cambia</button>
        <button class="btn quiet" data-action="accesso-disattiva">Disattiva</button>
      </div>`;
  }
  return `
    <article class="card ntcard amcard">
      <h3 class="sec-title">Accesso fan <small>${a && a.attivo ? "attivo" : a ? "spento" : ""}</small></h3>
      <div class="pg-sec">${corpo}</div>
    </article>`;
}
// ---------- fan: nome (se manca) e pannello dal nome in alto ----------
function renderFan() {
  const box = $("#fan-box");
  if (!box) return;
  const serveNome = state.fan && state.account && !state.fanNome;
  const aperto = state.fan && state.account && (serveNome || state.fanMenu);
  box.classList.toggle("hidden", !aperto);
  if (!aperto) { box.dataset.vista = ""; return; }
  const kept = {};
  box.querySelectorAll("[data-keep]").forEach(el => { kept[el.dataset.keep] = el.value; });
  let html;
  if (serveNome || state.fanCambia) {
    html = `
      <h2 class="overlay-title">${serveNome ? "Come ti chiami?" : "Cambia nome"}</h2>
      <form class="fan-nome" data-form="fan-nome">
        <input class="field" name="nome" data-keep="fan-nome" value="${esc(serveNome ? "" : state.fanNome || "")}" placeholder="Il tuo nome" maxlength="30" autocomplete="given-name" autocapitalize="words" required>
        <div class="fan-azioni">${serveNome ? "" : `<button type="button" class="btn quiet" data-action="fan-annulla">Annulla</button>`}<button class="btn amb" type="submit">${serveNome ? "Entra" : "Salva"}</button></div>
      </form>`;
  } else {
    html = `
      <div class="fan-top"><h2 class="overlay-title">${esc(state.fanNome)}</h2><button class="x" data-action="fan-chiudi" aria-label="Chiudi">${IC("x")}</button></div>
      <section class="fan-sez">
        <h3 class="fan-h">Notifiche${state.push ? " <small>attive</small>" : ""}</h3>
        ${notificheCorpo()}
      </section>
      ${donaStrip()}
      <div class="fan-fondo"><button class="btn quiet" data-action="fan-cambia">Cambia nome</button><button class="btn quiet" data-action="esci">Esci</button></div>`;
  }
  $("#fan-card").innerHTML = html;
  box.dataset.vista = serveNome || state.fanCambia ? "nome" : "menu";
  Object.entries(kept).forEach(([k, v]) => { const el = box.querySelector(`[data-keep="${k}"]`); if (el && v) el.value = v; });
}
function salvaNomeFan(nome) {
  state.fanNome = nome;
  store.set("prove_fan_nome", nome);
  state.fanCambia = false;
  ensureUser();
  render();
}

// tocco su una notifica: la pagina giusta (?vai=proposte|audio|bacheca|canzone&id=…|registrazione&id=…)
function vaiA(url) {
  let q;
  try { q = new URL(url, location.href).searchParams; } catch { return; }
  const vai = q.get("vai");
  if (vai === "canzone") {
    const id = q.get("id");
    if (state.ready.canzoni && state.canzoni.some(c => c.id === id)) { showTab("scaletta"); apriCanzone(id); }
    else { state.vaiCanzone = id; showTab("scaletta"); }
  } else if (vai === "registrazione") { state.vaiReg = q.get("id"); showTab("audio"); render(); }
  else if (vai === "proposte" || vai === "audio" || vai === "bacheca") showTab(vai);
}
navigator.serviceWorker?.addEventListener("message", e => {
  if (e.data && e.data.tipo === "vai") vaiA(e.data.url);
});

// dopo una modifica a canzoni o voti: un solo aggiornamento anche per più tocchi di fila
let plTimer = null;
function playlistDaAggiornare() {
  if (!playlistInfo()?.scaletta) return;
  clearTimeout(plTimer);
  plTimer = setTimeout(() => { plTimer = null; chiamaPlaylist("aggiorna").catch(e => console.warn("[playlist]", e.message)); }, 2500);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || !plTimer) return;
  clearTimeout(plTimer); plTimer = null;
  chiamaPlaylist("aggiorna", {}, true).catch(() => {});
});
function quandoBreve(d) {
  if (!d) return "";
  const ora = d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
  const oggi = new Date().toDateString() === d.toDateString();
  return oggi ? `oggi alle ${ora}` : `il ${d.toLocaleDateString("it-IT", { day: "numeric", month: "long" })} alle ${ora}`;
}
function spotifyCard() {
  const info = playlistInfo();
  if (!info || !info.scaletta) {
    return `
    <article class="card spcard">
      <h3 class="sec-title">Playlist Spotify</h3>
      <p class="sp-txt">Due playlist pubbliche, <b>Scaletta</b> e <b>Proposte</b>, che si aggiornano da sole quando cambiate qualcosa qui. Si collegano una volta sola, con l'account Spotify che ha creato l'app Spotify della band.</p>
      <div class="sp-actions"><button class="btn fill" data-action="sp-collega">Collega Spotify</button></div>
    </article>`;
  }
  const senza = [...scaletta(), ...proposte()].filter(c => !haLinkSpotify(c) && !isNostro(c)).map(c => c.titolo);
  const riga = (kind, nome, lista) => `
      <div class="sp-row">
        ${SP_ICO}
        <span class="t"><b>${nome}</b><span>${descriviBrani(lista)}</span></span>
        <a class="btn quiet" ${appLink(info[kind], "com.spotify.music")} data-link>Apri</a>
      </div>`;
  const agg = info.aggiornata?.toDate ? info.aggiornata.toDate() : null;
  return `
    <article class="card spcard">
      <h3 class="sec-title">Playlist Spotify <small>account di ${esc(info.account || "—")}</small></h3>
      ${info.errore ? `<p class="sp-err">${esc(info.errore)}</p>` : ""}
      ${riga("scaletta", "Scaletta", scaletta())}
      ${riga("proposte", "Proposte", proposte())}
      ${senza.length ? `<p class="sp-txt sp-senza">Non sono in playlist perché manca il link Spotify: ${senza.map(esc).join(", ")}. Aggiungilo da «Link» nella scheda della canzone.</p>` : ""}
      <div class="sp-actions">
        <span class="sp-meta">${agg ? `Aggiornata ${quandoBreve(agg)}` : ""}</span>
        <button class="btn quiet" data-action="sp-aggiorna">Aggiorna adesso</button>
        <button class="btn quiet" data-action="sp-collega">Ricollega</button>
      </div>
    </article>`;
}

// ---------- prove dal calendario Google (v70, sola lettura) ----------
// La funzione "calendario" legge il calendario dal suo indirizzo segreto iCal (salvato sul server da Personale)
// e restituisce le prove dei prossimi 6 mesi. Nella testata, tra il titolo e la sigla, il riquadro con il
// prossimo appuntamento; toccandolo si apre «Prove in calendario». Lo vedono band e fan.
// Sul telefono resta una copia (prove_calendario), così il riquadro c'è subito anche senza rete.
function leggiCacheCalendario() {
  try { const c = JSON.parse(store.get("prove_calendario") || "null"); return c && Array.isArray(c.prove) ? c : null; }
  catch (e) { return null; }
}
function salvaCacheCalendario() {
  if (state.cal) store.set("prove_calendario", JSON.stringify(state.cal)); else store.del("prove_calendario");
}
async function chiamaCalendario(op, extra = {}) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(CALENDARIO_FN, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ op, da: state.fan ? (state.fanNome || "") : (state.user || ""), ...extra })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `errore ${r.status}`);
  return j;
}
let calInCorso = false;
async function caricaCalendario(forza = false) {
  if (!state.account || calInCorso) return;
  if (!forza && Date.now() - state.calLetto < 10 * 60 * 1000) return;
  calInCorso = true;
  try {
    const j = await chiamaCalendario("leggi");
    state.cal = { collegato: !!j.collegato, nome: j.nome || "", prove: j.prove || [], letto: j.letto || Date.now() };
    state.calLetto = Date.now();
    salvaCacheCalendario();
    render();
  } catch (e) {
    console.warn("[calendario]", e.message);   // resta la copia sul telefono
  } finally { calInCorso = false; }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") caricaCalendario(); });
// ogni minuto: le prove finite escono dal riquadro e il giorno stesso si colora
setInterval(() => { if (state.account && state.cal) { rigaProssimaProva(); if (state.calAperto) renderCalendario(); } }, 60000);

// date e ore come in Italia, qualunque sia il fuso del telefono
const FUSO = "Europe/Rome";
const giornoRoma = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
// gli eventi di tutto il giorno arrivano come "AAAA-MM-GG": mezzogiorno UTC di quel giorno, letto in UTC
const daGiorno = (g) => { const [a, m, d] = g.split("-").map(Number); return Date.UTC(a, m - 1, d, 12); };
function partiData(p) {
  const tz = p.tuttoIlGiorno ? "UTC" : FUSO;
  const ms = p.tuttoIlGiorno ? daGiorno(p.giorno) : p.inizio;
  const f = (o) => new Intl.DateTimeFormat("it-IT", { timeZone: tz, ...o }).format(new Date(ms));
  return {
    gs: f({ weekday: "short" }).replace(".", ""),
    n: f({ day: "numeric" }),
    mese: f({ month: "short" }).replace(".", ""),
    meseLungo: f({ month: "long" }),
    anno: f({ year: "numeric" }),
    chiave: p.tuttoIlGiorno ? p.giorno : giornoRoma(p.inizio)
  };
}
const oraRoma = (ms) => new Intl.DateTimeFormat("it-IT", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
// prove non ancora finite (quelle di tutto il giorno valgono fino a fine giornata)
function proveFuture() {
  const c = state.cal;
  if (!c || !c.collegato) return [];
  const ora = Date.now(), oggi = giornoRoma(ora);
  return (c.prove || []).filter(p => p.tuttoIlGiorno ? (p.giornoFine || p.giorno) > oggi : (p.fine > ora || (p.fine === p.inizio && p.inizio >= ora - 3600000)));
}
const eOggi = (p) => {
  const ora = Date.now();
  if (!p.tuttoIlGiorno && p.inizio <= ora && p.fine > ora) return true;   // in corso
  return partiData(p).chiave === giornoRoma(ora);
};
function orarioProva(p) {
  if (p.tuttoIlGiorno) {
    // più giorni: fino all'ultimo (giornoFine è il giorno dopo la fine)
    const ultimo = p.giornoFine ? giornoRoma(daGiorno(p.giornoFine) - 86400000) : p.giorno;
    if (ultimo && ultimo > p.giorno) {
      const f = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(daGiorno(ultimo))).replace(/\./g, "");
      return `Tutto il giorno, fino a ${f}`;
    }
    return "Tutto il giorno";
  }
  const stessoGiorno = giornoRoma(p.inizio) === giornoRoma(p.fine - 1);
  if (p.fine <= p.inizio) return oraRoma(p.inizio);
  const fine = oraRoma(p.fine);
  return `${oraRoma(p.inizio)} – ${stessoGiorno || fine === "00:00" ? (fine === "00:00" ? "24:00" : fine) : fine}`;
}
// riquadro nella testata: «Prossimo / appuntamento / nome» e accanto giorno, numero e ora
function rigaProssimaProva() {
  const b = $("#tb-prova");
  if (!b) return;
  const p = state.account ? proveFuture()[0] : null;
  b.classList.toggle("hidden", !p);
  if (!p) { b.innerHTML = ""; return; }
  const d = partiData(p), oggi = eOggi(p);
  b.classList.toggle("oggi", oggi);
  const ora = p.tuttoIlGiorno ? "tutto il g." : oraRoma(p.inizio);
  b.setAttribute("aria-label", `Prossimo appuntamento: ${p.titolo}, ${oggi ? "oggi" : `${d.gs} ${d.n} ${d.meseLungo}`}${p.tuttoIlGiorno ? ", tutto il giorno" : ` alle ${ora}`}. Apri le prove in calendario`);
  b.innerHTML = `<span class="tp-txt"><small>Prossimo</small><small>appuntamento</small><b>${esc(p.titolo)}</b></span>`
    + `<span class="tp-data"><small>${esc(d.gs)}</small><b>${esc(d.n)}</b><em>${esc(ora)}</em></span>`;
}
$("#tb-prova")?.addEventListener("click", () => { if (state.calAperto) chiudiCalendario(); else apriCalendario(); });

function apriCalendario() {
  if (state.calAperto) return;
  state.calAperto = true;
  state.calScroll = window.scrollY;
  history.pushState({ calendario: true }, "");
  document.body.classList.add("cal-aperto");
  renderCalendario();
  window.scrollTo({ top: 0 });
  caricaCalendario();
}
// dalla freccia o dal tasto indietro si torna dov'eri, alla stessa altezza
function chiudiCalendario(daIndietro = false) {
  if (!state.calAperto) return;
  state.calAperto = false;
  state.calProva = null; state.provaDiretta = false; state.odgAperto = null; state.odgFoglio = null;
  document.body.classList.remove("cal-aperto");
  if (!daIndietro && history.state && history.state.calendario) history.back();
  window.scrollTo({ top: state.calScroll });
}
function rigaCalendario(p) {
  const d = partiData(p), oggi = eOggi(p);
  const sotto = [orarioProva(p), p.luogo].filter(Boolean).map(esc).join(" · ");
  if (!state.fan) {
    const n = vociOdg(d.chiave).length;
    return `<button type="button" class="cal-riga cal-tocca" data-action="prova-apri" data-id="${esc(p.id)}">
      <span class="cal-data${oggi ? " oggi" : ""}"><small>${esc(d.gs)}</small><b>${esc(d.n)}</b><small>${esc(d.mese)}</small></span>
      <span class="prova-txt">${oggi ? `<span class="quando oggi">${!p.tuttoIlGiorno && p.inizio <= Date.now() ? "In corso" : "Oggi"}</span>` : ""}<b>${esc(p.titolo)}</b><small>${sotto}</small>${n ? `<span class="cal-odg">ODG · ${plurale(n, "pezzo", "pezzi")}</span>` : ""}</span>
      <span class="pl-go" aria-hidden="true">${IC("freccia")}</span>
    </button>`;
  }
  return `<div class="cal-riga">
      <span class="cal-data${oggi ? " oggi" : ""}"><small>${esc(d.gs)}</small><b>${esc(d.n)}</b><small>${esc(d.mese)}</small></span>
      <span class="prova-txt">${oggi ? `<span class="quando oggi">${!p.tuttoIlGiorno && p.inizio <= Date.now() ? "In corso" : "Oggi"}</span>` : ""}<b>${esc(p.titolo)}</b><small>${sotto}</small>${p.note ? `<span class="desc">${esc(p.note)}</span>` : ""}</span>
    </div>`;
}
function renderCalendario() {
  const v = $("#view-calendario");
  if (!v) return;
  if (state.calProva && !state.fan) {
    const p = proveFuture().find(x => x.id === state.calProva);
    if (p) { renderProva(v, p); return; }
    state.calProva = null; state.odgFoglio = null;
  }
  const prove = proveFuture();
  const annoOra = new Date().getFullYear();
  let corpo = "", mese = null;
  const perMese = {};
  prove.forEach(p => { const d = partiData(p); const k = d.chiave.slice(0, 7); (perMese[k] = perMese[k] || []).push(p); });
  for (const k of Object.keys(perMese)) {
    const d = partiData(perMese[k][0]);
    const nomeMese = d.meseLungo.charAt(0).toUpperCase() + d.meseLungo.slice(1) + (Number(d.anno) !== annoOra ? ` ${d.anno}` : "");
    corpo += `<p class="fascia">${esc(nomeMese)}<small>${plurale(perMese[k].length, "appuntamento", "appuntamenti")}</small></p>`;
    corpo += perMese[k].map(rigaCalendario).join("");
  }
  const c = state.cal;
  if (!prove.length) {
    corpo = `<p class="empty big">${c && c.collegato ? "Nessuna prova in calendario nei prossimi 6 mesi." : state.fan ? "Il calendario delle prove non è collegato." : "Il calendario delle prove non è collegato: si collega da Personale."}</p>`;
  }
  const letto = c && c.letto ? `Aggiornato ${giornoRoma(c.letto) === giornoRoma(Date.now()) ? "alle " + oraRoma(c.letto) : quandoBreve(new Date(c.letto))} · ` : "";
  v.innerHTML = `
    <div class="pg-top"><button class="pg-back" data-action="cal-chiudi" aria-label="Indietro">${IC("indietro")}${esc(TITOLI[state.tab] || "Indietro")}</button></div>
    <h2 class="cal-titolo">Prove in calendario</h2>
    <p class="cal-nota">${IC("calendario")}Dal calendario Google${c && c.nome ? ` «${esc(c.nome)}»` : " della band"} · sola lettura</p>
    ${corpo}
    ${c && c.collegato ? `<p class="cal-piede">${letto}le prove si cambiano da Google Calendar</p>` : ""}`;
}

// in Personale (band): collegare, cambiare o scollegare il calendario
async function caricaConfCalendario() {
  if (state.fan || state.calConfStato === "carico") return;
  state.calConfStato = "carico";
  try { state.calConf = await chiamaCalendario("stato"); state.calConfStato = ""; }
  catch (e) { console.warn("[calendario]", e.message); state.calConfStato = "errore"; }
  render();
}
function calendarioCard() {
  const c = state.calConf;
  let corpo;
  if (!c) {
    corpo = state.calConfStato === "errore"
      ? `<p class="nt-txt">Non riesco a leggere il collegamento del calendario.</p><button class="btn quiet" data-action="cal-riprova">Riprova</button>`
      : `<p class="nt-txt">Controllo il calendario…</p>`;
  } else if (!c.collegato || state.calForm) {
    corpo = `
      <p class="nt-txt">Le prove del calendario Google della band compaiono in alto nell'app, per la band e per i fan. L'app le legge soltanto: si cambiano da Google Calendar.</p>
      <p class="am-hint">Da computer: Google Calendar → impostazioni del calendario delle prove → «Integra calendario» → copia l'<b>indirizzo segreto in formato iCal</b> e incollalo qui. Resta solo sul server.</p>
      <form class="am-form" data-form="calendario">
        <input class="field" name="url" data-keep="cal-url" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" required>
        <button class="btn fill" type="submit" ${state.calOcc ? "disabled" : ""}>${state.calOcc ? "Controllo…" : "Collega"}</button>
        ${c.collegato ? `<button type="button" class="btn quiet" data-action="cal-annulla">Annulla</button>` : ""}
      </form>`;
  } else {
    corpo = `
      <div class="am-row"><span class="am-lbl">Calendario</span><b class="cal-nome">${esc(c.nome || "senza nome")}</b></div>
      ${c.errore ? `<p class="sp-err">${esc(c.errore)}</p>` : `<p class="am-meta">${c.prove == null ? "" : `${plurale(c.prove, "appuntamento", "appuntamenti")} nei prossimi 6 mesi. `}${c.aggiornata ? `Collegato il ${esc(quandoGiorno(c.aggiornata))}${c.da ? ` da ${esc(c.da)}` : ""}.` : ""}</p>`}
      <div class="am-actions">
        <button class="btn quiet" data-action="cal-cambia">Cambia</button>
        <button class="btn quiet" data-action="cal-scollega">Scollega</button>
      </div>`;
  }
  return `
    <article class="card ntcard amcard calcard">
      <h3 class="sec-title">Calendario prove <small>${c && c.collegato ? "collegato" : c ? "non collegato" : ""}</small></h3>
      <div class="pg-sec">${corpo}</div>
    </article>`;
}

// ---------- accesso ----------
onAuthStateChanged(auth, (account) => {
  // un accesso rimasto da versioni precedenti (es. login Google) non vale:
  // si esce e si chiede la password
  const email = ((account && account.email) || "").toLowerCase();
  if (account && email !== BAND_EMAIL.toLowerCase() && email !== FAN_EMAIL.toLowerCase()) {
    signOut(auth).catch(() => {});
    return;
  }
  state.account = account;
  // i fan non sono nella band: il loro nome sta solo sul telefono, niente firma e niente voti
  state.fan = !!account && email === FAN_EMAIL.toLowerCase();
  document.body.classList.toggle("fan", state.fan);
  if (state.fan) { state.user = null; state.userId = null; if (state.tab === "cassa" || state.tab === "personale") showTab("scaletta"); }
  else { state.user = store.get("prove_user"); state.userId = store.get("prove_user_id"); }
  state.accesso = null; state.accessoStato = ""; state.fanMenu = false; state.fanCambia = false;
  state.pushRiep = null; state.pushRiepStato = "";
  state.calConf = null; state.calConfStato = ""; state.calForm = false;
  if (!account) { $("#invito-push")?.classList.add("hidden"); $("#novita-fan")?.classList.add("hidden"); }
  if (account) {
    $("#gate").classList.add("hidden");
    subscribe();
    ensureUser();
    render();
    caricaCalendario(true);
    setTimeout(riallineaNotifiche, 4000);   // permesso tolto o iscrizione rinnovata dal telefono
  } else {
    $("#gate").classList.remove("hidden");
    $("#overlay").classList.add("hidden");
    $("#user-chip").classList.add("hidden");
    renderFan();
    setTimeout(() => (gateModo === "fan" ? $("#gate-nome") : $("#gate-pw"))?.focus(), 50);
  }
});

// ingresso: "Band" (password della band) o "Fan" (nome e password da fan).
// Il link d'invito dei fan (?fan=…) porta la password: al fan resta solo da scrivere il nome.
const INVITO = (() => {
  const q = new URLSearchParams(location.search);
  const v = q.get("fan");
  if (v === null) return "";
  q.delete("fan");
  history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : ""));
  return v.trim();
})();
let gateModo = INVITO ? "fan" : (store.get("prove_gate_modo") === "fan" ? "fan" : "band");
let invitoValido = !!INVITO;
function modoGate(m) {
  gateModo = m;
  const fan = m === "fan", conInvito = fan && invitoValido;
  document.querySelectorAll(".gate-seg button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.modo === m)));
  $(".gate-seg").classList.toggle("hidden", conInvito);
  $(".gate-nome").classList.toggle("hidden", !fan);
  $(".gate-pw-row").classList.toggle("hidden", conInvito);
  $("#gate-pw").placeholder = fan ? "Password da fan" : "Password della band";
  $("#gate-user").value = fan ? "fan" : "band";
  const puoNotifiche = PUSH_OK && !(IS_IOS && !IN_APP) && Notification.permission !== "denied";
  $(".gate-check").classList.toggle("hidden", !fan || !puoNotifiche);
  $("#gate-nota").textContent = conInvito ? "La band ti ha mandato l'invito. Come ti chiami?"
    : fan ? "Il tuo nome e la password da fan che ti ha dato la band."
    : "La password della band: il telefono la ricorda.";
  $("#gate-err").textContent = "";
}
document.querySelectorAll(".gate-seg button").forEach(b => b.addEventListener("click", () => {
  modoGate(b.dataset.modo);
  (gateModo === "fan" ? $("#gate-nome") : $("#gate-pw")).focus();
}));
modoGate(gateModo);

$("#gate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#gate-err");
  const fan = gateModo === "fan";
  const nome = $("#gate-nome").value.trim().replace(/\s+/g, " ").slice(0, 30);
  const pw = fan && invitoValido ? INVITO : $("#gate-pw").value;
  if (fan && !nome) { err.textContent = "Scrivi il tuo nome."; $("#gate-nome").focus(); return; }
  if (!pw) { err.textContent = fan ? "Scrivi la password da fan." : "Scrivi la password della band."; $("#gate-pw").focus(); return; }
  err.textContent = "";
  // il permesso per le notifiche va chiesto adesso, dentro il tocco su «Entra»
  const conNotifiche = fan && !$(".gate-check").classList.contains("hidden") && $("#gate-notifiche").checked;
  const permesso = conNotifiche ? Notification.requestPermission().catch(() => "default") : null;
  const btn = e.target.querySelector(".enter");
  btn.disabled = true; btn.textContent = "Accesso…";
  const sbagliata = (ex) => ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-login-credentials"].includes(ex.code || "");
  // il nome del fan si salva prima, così entrando non lo si chiede di nuovo
  const nomePrima = state.fanNome;
  if (fan) { state.fanNome = nome; store.set("prove_fan_nome", nome); }
  try {
    await signInWithEmailAndPassword(auth, fan ? FAN_EMAIL : BAND_EMAIL, pw);
    store.set("prove_gate_modo", gateModo);
    $("#gate-pw").value = ""; $("#gate-nome").value = "";
    if (permesso && (await permesso) === "granted") attivaNotifiche();
    else if (fan) toast(`Ciao ${nome}!`);
  } catch (ex) {
    if (fan) { state.fanNome = nomePrima; if (nomePrima) store.set("prove_fan_nome", nomePrima); else store.del("prove_fan_nome"); }
    const code = ex.code || "";
    if (fan && invitoValido && sbagliata(ex)) {
      // la password è cambiata dopo l'invito: si chiede quella nuova
      invitoValido = false; modoGate("fan");
      err.textContent = "Questo invito non vale più: chiedi alla band la password nuova.";
      return;
    }
    err.textContent =
      sbagliata(ex) ? "Password non corretta." :
      code === "auth/user-disabled" ? "L'ingresso dei fan per ora è chiuso." :
      code === "auth/too-many-requests" ? "Troppi tentativi. Riprova tra qualche minuto." :
      code === "auth/network-request-failed" ? "Nessuna connessione. Riprova quando sei online." :
      code === "auth/operation-not-allowed" ? "L'accesso con password non è ancora attivo su Firebase." :
      `Accesso non riuscito (${code || ex.message}).`;
  } finally {
    btn.disabled = false; btn.textContent = "Entra";
  }
});
$("#gate-show").addEventListener("click", () => {
  const i = $("#gate-pw");
  const show = i.type === "password";
  i.type = show ? "text" : "password";
  $("#gate-show").textContent = show ? "nascondi" : "mostra";
});

// ---------- dati in tempo reale ----------
function onDenied(err) {           // errori di lettura: i dati smettono di aggiornarsi
  console.error(err);
  const box = document.getElementById("conn-banner");
  if (box) {
    box.querySelector("span").textContent = err && err.code === "permission-denied"
      ? "Il database ha rifiutato l'accesso: i dati non si aggiornano."
      : "Collegamento ai dati interrotto: i dati non si aggiornano.";
    box.classList.remove("hidden");
  }
}
function erroreScrittura(err) {    // errori di scrittura: sempre un messaggio
  console.error(err);
  const code = (err && err.code) || "";
  toast(code === "permission-denied"
    ? "Non salvato: il database ha rifiutato la modifica. Chiudi e riapri l'app."
    : `Non salvato${code ? " (" + code + ")" : ""}. Controlla la connessione e riprova.`);
}
// scrive, avvisa se resta in sospeso, rimette il testo nei campi se fallisce
async function scrivi(promessa, ripristina) {
  const lento = setTimeout(() => toast("Salvataggio in sospeso: controlla la connessione."), 10000);
  try { return await promessa; }
  catch (ex) { if (ripristina) ripristina(); erroreScrittura(ex); return null; }
  finally { clearTimeout(lento); }
}
function rimetti(key, valore) {
  const el = document.querySelector(`main [data-keep="${CSS.escape(key)}"]`);
  if (el && !el.value) el.value = valore;
}
// diretta dalla sala (vedi diretta.js): ha i suoi dati e la sua scheda in cima ad Audio
const diretta = creaDiretta({
  db, toast: (m) => toast(m), utente: () => state.fan ? (state.fanNome || "Fan") : state.user, esc, iniTag: (n) => iniTag(n),
  puoTrasmettere: () => !state.fan,
  alAvvio: () => notifica("diretta"),
  // ascoltando la diretta si ferma la registrazione eventualmente in riproduzione
  primaDiAscoltare: () => { if (state.playId) fermaRiproduzione(); },
  ripristinaComandi: () => comandiRegistrazioni(),
  isMobile: IS_ANDROID || IS_IOS, isIOS: IS_IOS
});
function subscribe() {
  if (state.subscribed) return;
  state.subscribed = true;
  diretta.subscribe();
  const listen = (name, q, key, opts, errore) => onSnapshot(q, opts || {}, snap => {
    state[key] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.ready[key] = true;
    if (key === "bacheca") state.bachecaNegata = false;
    if (key === "commenti") state.commentiNegati = false;
    if (key === "appunti") state.appuntiNegati = false;
    if (key === "odg") state.odgNegato = false;
    if (key === "membri") { computeSigle(); ensureUser(); }
    if (key === "canzoni") ensureGenerale(snap);
    render();
  }, errore || onDenied);
  listen("membri", query(collection(db, "membri"), orderBy("creato")), "membri");
  listen("canzoni", query(collection(db, "canzoni"), orderBy("ordine")), "canzoni", { includeMetadataChanges: true });
  listen("tasks", query(collection(db, "tasks"), orderBy("creato")), "tasks");
  listen("registrazioni", query(collection(db, "registrazioni"), orderBy("data", "desc")), "registrazioni");
  // finché le regole del database non includono la bacheca: avviso solo nella sezione, non la barra rossa
  listen("bacheca", query(collection(db, "bacheca"), orderBy("creato", "desc")), "bacheca", null, err => {
    console.warn("[bacheca]", err);
    state.ready.bacheca = true;
    state.bachecaNegata = !!err && err.code === "permission-denied";
    render();
  });
  // commenti alle registrazioni (v43): finché le regole non li includono, niente barra rossa
  listen("commenti", query(collection(db, "commenti"), orderBy("creato")), "commenti", null, err => {
    console.warn("[commenti]", err);
    state.ready.commenti = true;
    state.commentiNegati = !!err && err.code === "permission-denied";
    render();
  });
  // la cassa i fan non la vedono (e il database non gliela darebbe)
  if (!state.fan) listen("movimenti", query(collection(db, "movimenti"), orderBy("data", "desc")), "movimenti");
  // pezzi «Da cantare» (v49): finché le regole non li includono, avviso solo nella sezione
  // appunti personali (v68): finché le regole non includono "appunti" la sezione lo dice, niente barra rossa
  if (!state.fan) listen("appunti", collection(db, "appunti"), "appunti", null, err => {
    state.appuntiNegati = !!err && err.code === "permission-denied";
    if (!state.appuntiNegati) onDenied(err); else render();
  });
  // ODG delle prove (v76, solo band): finché le regole non includono "odg" la pagina della prova lo dice
  if (!state.fan) listen("odg", collection(db, "odg"), "odg", null, err => {
    console.warn("[odg]", err);
    state.odgNegato = !!err && err.code === "permission-denied";
    if (!state.odgNegato) onDenied(err); else render();
  });
  if (!state.fan) listen("studio", query(collection(db, "studio"), orderBy("creato")), "studio", null, err => {
    console.warn("[studio]", err);
    state.ready.studio = true;
    state.studioNegato = !!err && err.code === "permission-denied";
    render();
  });
  else state.ready.movimenti = true;
}
// la scheda Generale è un documento con id fisso: crearla due volte non produce doppioni
function ensureGenerale(snap) {
  if (state.generaleOk || state.fan) return;
  if (state.canzoni.some(c => c.id === GENERALE_ID)) { state.generaleOk = true; return; }
  if (snap.metadata.fromCache) return; // aspetta la risposta del server
  state.generaleOk = true;
  setDoc(doc(db, "canzoni", GENERALE_ID), {
    titolo: "Generale", artista: "", stato: "generale", ordine: 0, creato: serverTimestamp()
  }, { merge: true }).catch(erroreScrittura);
}

// ---------- nome con cui firmare ----------
function ensureUser() {
  if (!state.account || !state.ready.membri) return;
  const overlay = $("#overlay");
  const chip = $("#user-chip");
  if (state.userId) {
    const me = state.membri.find(m => m.id === state.userId);
    if (!me) { state.userId = null; store.del("prove_user_id"); }
    else if (me.nome !== state.user) { state.user = me.nome; store.set("prove_user", me.nome); }
  }
  if (state.user && !state.userId) {
    const me = state.membri.find(m => m.nome === state.user);
    if (me) { state.userId = me.id; store.set("prove_user_id", me.id); }
  }
  updateNavMe();
  if (state.fan) {
    overlay.classList.add("hidden");
    chip.textContent = state.fanNome || "Fan";
    chip.title = "Notifiche, nome, esci";
    chip.classList.remove("hidden");
    renderFan();
    return;
  }
  if (state.user && state.membri.some(m => m.nome === state.user)) {
    overlay.classList.add("hidden");
    chip.textContent = state.user;
    chip.classList.remove("hidden");
    return;
  }
  chip.classList.add("hidden");
  overlay.classList.remove("hidden");
  $("#member-picker").innerHTML = state.membri.map(m =>
    `<button class="member-pick" data-nome="${esc(m.nome)}">${iniTag(m.nome)}${esc(m.nome)}</button>`
  ).join("");
}
function updateNavMe() {
  const el = document.getElementById("nav-me");
  if (!el) return;
  const known = state.user && state.membri.some(m => m.nome === state.user);
  el.textContent = known ? siglaOf(state.user) : "—";
  const col = known ? colorOf(state.user) : "";
  el.style.background = col && state.tab === "personale" ? col : "";
  el.style.color = col && state.tab === "personale" && LIGHT_BG.has(col) ? "var(--legno)" : "";
}
function setUser(nome) {
  state.user = nome;
  state.viewPerson = null;
  store.set("prove_user", nome);
  const me = state.membri.find(m => m.nome === nome);
  state.userId = me ? me.id : null;
  if (me) store.set("prove_user_id", me.id); else store.del("prove_user_id");
  ensureUser();
  render();
  riallineaNotifiche();
}
$("#member-picker").addEventListener("click", e => {
  const b = e.target.closest(".member-pick");
  if (b) setUser(b.dataset.nome);
});
$("#new-member-form").addEventListener("submit", async e => {
  e.preventDefault();
  if (state.fan) return;
  const input = $("#new-member-name");
  const nome = input.value.trim().replace(/\s+/g, " ");
  if (!nome) return;
  input.value = "";
  if (!state.membri.some(m => m.nome.toLowerCase() === nome.toLowerCase())) {
    await addDoc(collection(db, "membri"), { nome, creato: serverTimestamp() }).catch(erroreScrittura);
  }
  setUser(state.membri.find(m => m.nome.toLowerCase() === nome.toLowerCase())?.nome || nome);
});
$("#user-chip").addEventListener("click", () => {
  if (state.fan) { state.fanMenu = true; state.fanCambia = false; renderFan(); return; }
  store.del("prove_user");
  store.del("prove_user_id");
  state.user = null;
  state.userId = null;
  ensureUser();
});

// ---------- testata: nome della sezione e una riga di contesto ----------
const TITOLI = { scaletta: "Scaletta", proposte: "Proposte", audio: "Audio", bacheca: "Bacheca", cassa: "Cassa", personale: "Personale" };
const plurale = (n, uno, molti) => `${n} ${n === 1 ? uno : molti}`;
function contesto(tab) {
  if (!state.account || !state.ready.canzoni) return "";
  if (tab === "scaletta") {
    // si dice solo quanti pezzi mancano di registrazione: la riga resta corta accanto al prossimo appuntamento
    const l = scaletta(), senza = state.ready.registrazioni ? l.filter(c => !regDelPezzo(c)).length : 0;
    return plurale(l.length, "pezzo", "pezzi") + (senza ? ` · ${senza} senza audio` : "");
  }
  if (tab === "proposte") {
    const l = proposte(), dv = state.user || state.fan ? l.filter(c => !mioVoto(c)).length : 0;
    return plurale(l.length, "proposta", "proposte") + (dv ? ` · ${dv} da votare` : "");
  }
  if (tab === "audio") {
    if (!state.ready.registrazioni) return "";
    const giorni = new Set(state.registrazioni.map(r => r.data || "")).size;
    return plurale(state.registrazioni.length, "registrazione", "registrazioni") + (giorni ? ` · ${plurale(giorni, "prova", "prove")}` : "");
  }
  if (tab === "bacheca") {
    if (!state.ready.bacheca) return "";
    return plurale(state.bacheca.filter(m => !m.postId).length, "post", "post");
  }
  if (tab === "personale") return state.ctxPersonale || "";
  if (tab === "cassa") {
    if (!state.ready.movimenti) return "";
    const s = state.movimenti.reduce((t, m) => t + (m.tipo === "versamento" ? 1 : -1) * (m.importoCent || 0), 0);
    return `In cassa ${euro(s)}`;
  }
  return "";
}
function testata() {
  const t = $("#tb-titolo"), s = $("#tb-sub");
  if (!t) return;
  t.textContent = state.account ? (TITOLI[state.tab] || "") : "Il ritmo della sala prove";
  s.textContent = contesto(state.tab);
  rigaProssimaProva();
}

// ---------- tab ----------
function showTab(name, verso) {
  if (!document.getElementById("view-" + name)) name = "scaletta";
  if (state.fan && (name === "cassa" || name === "personale")) name = "scaletta";
  if (state.calAperto) chiudiCalendario();
  if (state.songPage) { lasciaCanzone(); if (history.state && history.state.canzone) history.back(); render(); }
  state.tab = name;
  store.set("prove_tab", name);
  document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x.dataset.tab === name));
  document.querySelectorAll(".view").forEach(v => {
    v.classList.remove("entra-sx", "entra-dx");
    v.classList.toggle("active", v.id === "view-" + name);
    if (verso && v.id === "view-" + name) { void v.offsetWidth; v.classList.add(verso === "sx" ? "entra-sx" : "entra-dx"); }
  });
  updateNavMe();
  testata();
  window.scrollTo({ top: 0 });
  if (name === "bacheca") segnaBachecaVista();
  if (name === "personale" && state.account && !state.fan && !state.accesso && !state.accessoStato) caricaAccesso();
  if (name === "personale" && state.account && !state.fan) caricaRiepilogoPush();
}
document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => showTab(t.dataset.tab)));
// ritorno dalla pagina di consenso di Spotify (?spotify=ok|annullato|errore)
(function ritornoDaSpotify() {
  const q = new URLSearchParams(location.search);
  const esito = q.get("spotify");
  if (!esito) return;
  history.replaceState(null, "", location.pathname);
  state.tab = "personale";
  const msg = esito === "ok" ? "Spotify collegato: le playlist sono pronte."
    : esito === "annullato" ? "Collegamento a Spotify annullato."
    : `Spotify non collegato: ${q.get("motivo") || "errore"}`;
  setTimeout(() => toast(msg), 700);
})();
(function daNotifica() {
  const q = new URLSearchParams(location.search);
  const vai = q.get("vai");
  if (!vai) return;
  history.replaceState(null, "", location.pathname);
  if (vai === "canzone") { state.tab = "scaletta"; state.vaiCanzone = q.get("id"); }
  else if (vai === "registrazione") { state.tab = "audio"; state.vaiReg = q.get("id"); }
  else if (vai === "proposte" || vai === "audio" || vai === "bacheca") state.tab = vai;
})();
showTab(state.tab);

// ---------- aggiornamenti: se online c'è una versione nuova, barra con "Aggiorna" ----------
async function controllaVersione() {
  try {
    const r = await fetch("version.json", { cache: "no-store" });
    if (!r.ok) return;
    const { version } = await r.json();
    if (version && String(version) !== APP_VERSION) $("#update-banner")?.classList.remove("hidden");
  } catch (e) { /* offline: si riprova più tardi */ }
}
$("#update-btn")?.addEventListener("click", async () => {
  const btn = $("#update-btn");
  btn.disabled = true; btn.textContent = "Aggiorno…";
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
  } catch (e) { /* si ricarica comunque */ }
  location.reload();
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") controllaVersione(); });
setInterval(() => { if (document.visibilityState === "visible") controllaVersione(); }, 15 * 60 * 1000);
setTimeout(controllaVersione, 3000);

// ---------- render (conserva campi in compilazione e riproduzione) ----------
function captureInputs() {
  const vals = {};
  document.querySelectorAll("main [data-keep]").forEach(el => { vals[el.dataset.keep] = el.type === "checkbox" ? (el.checked ? "✓" : "✗") : el.value; });
  const a = document.activeElement;
  let focus = null;
  if (a && a.dataset && a.dataset.keep && a.closest("main")) {
    focus = { key: a.dataset.keep };
    try { focus.s = a.selectionStart; focus.e = a.selectionEnd; } catch {}
  }
  return { vals, focus };
}
function restoreInputs({ vals, focus }) {
  Object.entries(vals).forEach(([k, v]) => {
    const el = document.querySelector(`main [data-keep="${CSS.escape(k)}"]`);
    if (el && el.type === "checkbox") el.checked = v === "✓";
    else if (el && v != null && v !== "") el.value = v;
  });
  if (focus) {
    const el = document.querySelector(`main [data-keep="${CSS.escape(focus.key)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      try { if (focus.s != null) el.setSelectionRange(focus.s, focus.e); } catch {}
    }
  }
}
function render() {
  if (!state.account) return;
  if (!(state.ready.membri && state.ready.canzoni && state.ready.tasks)) return;
  if (state.vaiCanzone) {
    const id = state.vaiCanzone;
    state.vaiCanzone = null;
    if (state.canzoni.some(c => c.id === id)) { if (state.tab !== "scaletta") showTab("scaletta"); apriCanzone(id); return; }
  }
  // dalla notifica di un commento: Audio con i commenti di quella registrazione aperti
  let regDaMostrare = null;
  if (state.vaiReg && state.ready.registrazioni) {
    regDaMostrare = state.vaiReg; state.vaiReg = null;
    if (state.registrazioni.some(r => r.id === regDaMostrare)) state.commentiReg = `${regDaMostrare}:audio`; else regDaMostrare = null;
  }
  const kept = captureInputs();
  renderScaletta();
  renderProposte();
  renderAudio();
  renderBacheca();
  if (!state.fan) { renderCassa(); renderPersonale(); }
  if (state.cerca) aggiornaRisultati();   // ✓ sui pezzi appena aggiunti
  restoreInputs(kept);
  renderFan();
  updateNavMe();
  testata();
  if (state.calAperto) renderCalendario();
  syncPlayer();
  if (state.accordi) renderAccordi();
  controllaNovitaTab();
  controllaNovitaFan();
  controllaInvito();
  if (regDaMostrare) setTimeout(() => vaiARegistrazione(regDaMostrare), 0);
}

// ---------- scaletta ----------
function renderScaletta() {
  const aperta = state.songPage && state.canzoni.find(c => c.id === state.songPage);
  if (state.songPage && !aperta) lasciaCanzone();   // eliminata da qualcun altro
  if (aperta) { $("#view-scaletta").innerHTML = songPage(aperta); return; }
  // v73: la Scaletta è il lettore delle nostre registrazioni. Solo i pezzi, in ordine; la playlist
  // di Spotify in fondo, l'accordatore sopra il «+». La scheda Generale non c'è più.
  const lista = scaletta();
  let html = odgStriscia() + lista.map((c, i) => songCard(c, i + 1)).join("");
  if (!lista.length) html += `<p class="empty big">Nessuna canzone in scaletta.${state.fan ? "" : " Aggiungine una con il +."}</p>`;
  html += plStrip("scaletta") + donaStrip();
  if (!state.fan) html += (state.addOpen.scaletta ? "" : acFab()) + addSongBlock("scaletta", "Aggiungi canzone", "Aggiungi");
  $("#view-scaletta").innerHTML = html;
}
function statoTask(c) {
  const ts = tasksOf(c.id);
  const done = ts.filter(taskFatta).length;
  const pronta = !isGenerale(c) && ts.length > 0 && done === ts.length;
  return { ts, done, pronta, p: pct(done, ts.length) };
}
// Riga della scaletta (v73): numero, titolo, artista e i tre puntini. Toccando la riga parte la nostra
// registrazione del pezzo e poi quelle dei pezzi che seguono; i tre puntini aprono la pagina del pezzo
// (registrazioni, task, tablatura, accordi, setup). Un pezzo senza registrazioni apre la sua pagina.
function songCard(c, n) {
  const reg = regDelPezzo(c);
  const inAscolto = !!reg && state.playId === reg.id;
  const sotto = [esc(c.artista || ""), reg ? "" : `<span class="senza-reg">senza registrazione</span>`].filter(Boolean).join(" · ");
  return `
  <article class="brano${inAscolto ? " in-ascolto" : ""}${reg ? "" : " muto"}" data-action="${reg ? "play-pezzo" : "open-song"}" data-id="${c.id}"${reg ? ` data-reg="${reg.id}"` : ""} role="button" tabindex="0" aria-label="${reg ? "Ascolta" : "Apri"} ${esc(c.titolo)}">
    <span class="num" aria-hidden="true"><span class="num-n">${n}</span>${IC("audio", "num-onda")}</span>
    <div class="brano-testo">
      <h2 class="song-title">${esc(c.titolo)}</h2>
      <div class="song-artist">${sotto}</div>
    </div>
    <button type="button" class="brano-altro" data-action="open-song" data-id="${c.id}" aria-label="Pagina di ${esc(c.titolo)}" title="Pagina del pezzo">${IC("altro")}</button>
  </article>`;
}
function apriCanzone(id) {
  const c = state.canzoni.find(x => x.id === id);
  if (!c) return;
  state.listScroll = window.scrollY;
  state.songPage = id;
  state.addTaskOpen = null; state.partePicker = null; state.parteAltro = false;
  state.editSetup = null; state.linkEdit = null; state.editAppunti = null;
  history.pushState({ canzone: id }, "");
  enrichSong(c);
  render();
  window.scrollTo({ top: 0 });
}
function lasciaCanzone() {
  state.songPage = null;
  state.addTaskOpen = null; state.partePicker = null; state.parteAltro = false;
  state.editSetup = null; state.linkEdit = null; state.editAppunti = null;
}
function chiudiCanzone() {
  lasciaCanzone();
  render();
  window.scrollTo({ top: state.listScroll });
}
// tasto indietro del telefono (o freccia nella pagina): si chiude il lettore a schermo intero se è aperto,
// altrimenti si torna dalla pagina della canzone alla lista
window.addEventListener("popstate", () => {
  if (state.chiedi) { chiudiChiedi(); return; }
  if (state.spartito) {
    // dentro lo Spartito l'indietro torna prima alle sue pagine (Impostazioni, Canta); dallo Spartito chiude
    let gestito = false;
    try { gestito = !!(spFrame.contentWindow.__indietro && spFrame.contentWindow.__indietro()); } catch (e) { /* pagina non pronta */ }
    if (gestito) history.pushState({ spartito: true }, ""); else chiudiSpartito(true);
    return;
  }
  if (state.lettore) { chiudiLettore(true); return; }
  if (state.accorda) { chiudiAccordatore(true); return; }
  if (state.accFoglio) { chiudiAccordiFoglio(true); return; }
  if (state.accordi) { chiudiAccordi(true); return; }
  if (state.cerca) { chiudiCerca(true); return; }
  if (state.odgFoglio) { state.odgFoglio = null; renderCalendario(); return; }
  if (state.calAperto && state.calProva && !state.provaDiretta) { state.calProva = null; state.odgAperto = null; renderCalendario(); window.scrollTo({ top: 0 }); return; }
  if (state.calAperto) { chiudiCalendario(true); return; }
  if (state.songPage) chiudiCanzone();
});

// "Nuovo task" di un pezzo: nella sua pagina (dove = "pg") e nel lettore a schermo intero (dove = "lt").
// Le sigle scelte (state.drafts) sono le stesse nei due posti.
function formNuovoTask(c, dove) {
  if (state.fan) return "";
  const lt = dove === "lt";
  const aperto = lt ? state.ltTaskOpen === c.id : state.addTaskOpen === c.id;
  if (!aperto) return `<button class="addline" data-action="${lt ? "lt-task-open" : "addtask-open"}" data-id="${c.id}"><span class="plus">${IC("piu")}</span>Nuovo task</button>`;
  const sel = state.drafts[c.id] || new Set();
  const picks = state.membri.map(m => {
    const on = sel.has(m.nome), col = colorOf(m.nome);
    return `<button type="button" class="ini${on ? " on" : ""}${on && LIGHT_BG.has(col) ? " light" : ""}" data-action="pick" data-song="${c.id}" data-nome="${esc(m.nome)}" title="${esc(m.nome)}" aria-pressed="${on}" style="${on ? `background:${col}` : ""}">${esc(siglaOf(m.nome))}</button>`;
  }).join("");
  return `
      <form class="newtask" data-form="add-task" data-song="${c.id}">
        <div class="inrow">
          <input class="field" name="titolo" data-keep="task-${lt ? "lt-" : ""}${c.id}" placeholder="Nuovo task" maxlength="120" autocomplete="off" required>
          <button class="btn fill" type="submit">Aggiungi</button>
        </div>
        <div class="picks">${picks}</div>
      </form>`;
}
function songPage(c) {
  const gen = isGenerale(c);
  const { ts, done, pronta, p } = statoTask(c);
  const lista = scaletta();
  const idx = lista.findIndex(x => x.id === c.id);
  const nuovoTask = formNuovoTask(c, "pg");
  return `
  <div class="pagina">
    <div class="pg-top">
      <button class="pg-back" data-action="close-song" aria-label="Torna alla scaletta">${IC("indietro")}Scaletta</button>
      ${!gen && idx >= 0 ? `<span class="pg-pos">${idx + 1} di ${lista.length}</span>` : ""}
    </div>
    <header class="pg-head${gen ? " generale" : ""}${pronta ? " pronta" : ""}">
      <h2 class="pg-title">${gen ? "Generale" : esc(c.titolo)}</h2>
      <div class="song-artist">${gen ? "Cose da fare non legate a un pezzo" : esc(c.artista || "")}</div>
      ${gen ? "" : rigaPezzo(c)}
      ${linkBlock(c)}
    </header>
    ${gen ? "" : recsCard(c)}
    <section class="sez">
      <h3 class="fascia">Task <small${pronta ? ` class="ok"` : ""}>${pronta ? "pronta" : `${done} di ${ts.length}`}</small></h3>
      <div class="bar pg-bar"><i class="${pronta ? "ok" : ""}" style="width:${p}%"></i></div>
      ${ts.length ? ts.map(taskRow).join("") : `<p class="empty">Nessun task per ${gen ? "ora" : "questo pezzo"}.</p>`}
      ${nuovoTask}
    </section>
    ${gen ? "" : appuntiCard(c) + setupCard(c) + (state.fan ? "" : `
    <div class="pg-actions">
      <button class="btn quiet" data-action="up" data-id="${c.id}" ${idx <= 0 ? "disabled" : ""} aria-label="Sposta su nella scaletta" title="Sposta su">${IC("sopra")}</button>
      <button class="btn quiet" data-action="down" data-id="${c.id}" ${idx < 0 || idx === lista.length - 1 ? "disabled" : ""} aria-label="Sposta giù nella scaletta" title="Sposta giù">${IC("sotto")}</button>
      <button class="btn quiet" data-action="link-edit" data-id="${c.id}" aria-expanded="${state.linkEdit === c.id}">${IC("matita")}Modifica</button>
      <button class="btn quiet" data-action="demote" data-id="${c.id}" aria-label="Rimetti fra le proposte">${IC("ritorno")}Proposte</button>
      <span class="sp"></span>
      <button class="x" data-action="del-song" data-id="${c.id}" aria-label="Elimina canzone" title="Elimina">${IC("cestino")}</button>
    </div>`)}
  </div>`;
}
function taskRow(t) {
  const ro = state.fan;   // fan: si vede lo stato, non si tocca
  const del = ro ? "" : `<button class="del-mini" data-action="del-task" data-id="${t.id}" aria-label="Elimina task">${IC("x")}</button>`;
  if (!multipla(t)) return `
    <div class="task${t.fatto ? " fatto" : ""}">
      <button class="chk" data-action="check" data-id="${t.id}" ${ro ? `disabled aria-label="${t.fatto ? "Fatto" : "Da fare"}"` : `aria-label="${t.fatto ? "Segna da fare" : "Segna fatto"}"`}>${t.fatto ? IC("check") : ""}</button>
      <span><span class="tt">${esc(t.titolo)}</span>${t.fatto && t.fattoDa ? `<span class="by">fatto da ${esc(t.fattoDa)}</span>` : ""}</span>
      <span class="task-side">${whoTags(t.assegnatari)}${del}</span>
    </div>`;
  // più persone: ogni sigla è la parte di una persona e si tocca per segnarla;
  // colorata = da fare, grigia e barrata = fatto. A sinistra solo lo stato (non si tocca).
  const fatti = fattiDi(t), tutta = taskFatta(t);
  const parti = assegnati(t).map(n => {
    const on = fatti.includes(n), col = colorOf(n);
    return `<button class="ini parte${on ? " on" : ""}${LIGHT_BG.has(col) ? " light" : ""}" style="--c:${col}" data-action="parte" data-id="${t.id}" data-nome="${esc(n)}"${ro ? " disabled" : ""} aria-pressed="${on}" title="${esc(n)}: ${on ? "fatto" : "da fare"}" aria-label="${esc(n)}: ${on ? "fatto, tocca per segnare da fare" : "da fare, tocca per segnare fatto"}">${esc(siglaOf(n))}</button>`;
  }).join("");
  const stato = tutta
    ? `<span class="chk stato" aria-label="Fatto da tutti">${IC("check")}</span>`
    : `<span class="pbox" aria-label="Fatto da ${fatti.length} su ${assegnati(t).length}">${fatti.length}/${assegnati(t).length}</span>`;
  return `
    <div class="task multi${tutta ? " fatto" : ""}">
      ${stato}
      <span><span class="tt">${esc(t.titolo)}</span><span class="parti">${parti}</span></span>
      <span class="task-side">${del}</span>
    </div>`;
}
// salva voto e commento di chi usa l'app (voto null = toglie il voto e il commento)
async function salvaVoto(c, voto, commento) {
  const reazioni = { ...(c.reazioni || {}) }, commenti = { ...(c.commenti || {}) };
  if (voto) reazioni[state.user] = voto; else delete reazioni[state.user];
  const t = String(commento || "").trim().slice(0, 100);
  if (voto && t) commenti[state.user] = t; else delete commenti[state.user];
  await updateDoc(doc(db, "canzoni", c.id), { reazioni, commenti }).catch(erroreScrittura);
  playlistDaAggiornare();
}
// segna la parte di una persona; la task diventa fatta quando l'hanno fatta tutti
async function segnaParte(t, nome) {
  const prima = fattiDi(t);
  const fatto = !prima.includes(nome);
  const dopo = fatto ? [...prima, nome] : prima.filter(n => n !== nome);
  const tutta = assegnati(t).every(n => dopo.includes(n));
  await updateDoc(doc(db, "tasks", t.id), {
    // la prima volta (task vecchie) si scrive l'elenco intero, poi un nome alla volta: due spunte insieme non si perdono
    fattiDa: Array.isArray(t.fattiDa) ? (fatto ? arrayUnion(nome) : arrayRemove(nome)) : dopo,
    fatto: tutta, fattoDa: tutta ? (state.user || "") : "", fattoIl: tutta ? serverTimestamp() : null
  }).catch(erroreScrittura);
  if (tutta) maybeCelebrate(t.canzoneId, t.id);
}
// «I miei appunti» (v68): note di chi usa l'app sul pezzo (entrate, respiri, parole da ricordare);
// l'app le mostra solo a chi le ha scritte. Documento appunti/<id persona>_<id canzone>.
const idAppunti = (songId) => `${state.userId}_${songId}`;
const mieiAppunti = (songId) => (state.appunti.find(a => a.id === idAppunti(songId)) || {}).testo || "";
function appuntiCard(c) {
  if (state.fan || !state.userId) return "";
  const testo = mieiAppunti(c.id).trim();
  let corpo;
  if (state.appuntiNegati) corpo = `<p class="empty">Gli appunti non sono ancora attivi nel database.</p>`;
  else if (state.editAppunti === c.id) corpo = `
    <form class="setup-edit appunti-edit" data-form="appunti" data-song="${c.id}">
      <textarea name="testo" data-keep="appunti-${c.id}" rows="${Math.max(5, testo.split("\n").length + 2)}" maxlength="2000" placeholder="Entrate, respiri, parole da ricordare, cosa cambiare la prossima volta…">${esc(testo)}</textarea>
      <div class="ed"><button type="button" class="btn quiet" data-action="appunti-annulla">Annulla</button><button class="btn fill" type="submit">Salva</button></div>
    </form>`;
  else corpo = `<div class="appunti-txt" data-action="appunti-modifica" data-id="${c.id}" role="button" tabindex="0">${testo ? esc(testo) : `<span class="empty">Tocca per scrivere: entrate, respiri, parole da ricordare…</span>`}</div>`;
  return `
    <section class="sez appunti">
      <h3 class="fascia">I miei appunti <small>solo tu li vedi</small></h3>
      ${corpo}
    </section>`;
}
function setupEditor(songId, key, testo) {
  return `
    <form class="setup-edit" data-form="setup" data-song="${songId}" data-key="${key}">
      <textarea name="testo" data-keep="setup-${songId}-${esc(key)}" maxlength="400" placeholder="Effetti, preset, suoni, accorgimenti…">${esc(testo || "")}</textarea>
      <div class="ed"><button type="button" class="btn quiet" data-action="setup-cancel">Annulla</button><button class="btn fill" type="submit">Salva</button></div>
    </form>`;
}
function setupCard(c) {
  const setup = c.setup || {};
  const inModifica = (k) => state.editSetup && state.editSetup.song === c.id && state.editSetup.key === k;
  const parti = partiDi(c);
  if (state.editSetup && state.editSetup.song === c.id && !parti.includes(state.editSetup.key)) parti.push(state.editSetup.key);
  const scritte = parti.filter(k => (setup[k] || "").trim()).length;
  const rows = parti.map(k => {
    const testo = (setup[k] || "").trim();
    const nome = esc(nomeParte(k));
    if (inModifica(k) && !state.fan) return `
      <div class="setup-row editing"><span class="setup-parte">${nome}</span>${setupEditor(c.id, k, testo)}</div>`;
    if (state.fan) return `
      <div class="setup-row sola"><span class="setup-parte">${nome}</span><span class="setup-txt">${testo ? esc(testo) : `<span class="empty">—</span>`}</span></div>`;
    return `
      <div class="setup-row">
        <span class="setup-parte">${nome}</span>
        <span class="setup-txt" data-action="setup-edit" data-id="${c.id}" data-key="${esc(k)}" role="button" tabindex="0">${testo ? esc(testo) : `<span class="empty">Tocca per scrivere</span>`}</span>
        <button class="del-mini" data-action="parte-del" data-id="${c.id}" data-key="${esc(k)}" aria-label="Togli ${nome}">${IC("x")}</button>
      </div>`;
  }).join("");
  let add;
  if (state.fan) {
    add = "";
  } else if (state.partePicker !== c.id) {
    add = `<button class="addline" data-action="parte-picker" data-id="${c.id}"><span class="plus">${IC("piu")}</span>Aggiungi parte</button>`;
  } else {
    const libere = STRUMENTI.map(s => s.key).concat(partiLibere()).filter(k => !parti.includes(k));
    add = `
      <div class="parte-picker">
        <div class="setup-add">${libere.map(k => `<button class="parte-add" data-action="parte-add" data-id="${c.id}" data-key="${esc(k)}">${esc(nomeParte(k))}</button>`).join("")}${state.parteAltro ? "" : `<button class="parte-add altro" data-action="parte-altro" data-id="${c.id}">Altro…</button>`}</div>
        ${state.parteAltro ? `
        <form class="inrow parte-nuova" data-form="parte-nuova" data-song="${c.id}">
          <input class="field" name="nome" data-keep="parte-nuova-${c.id}" placeholder="Nome della parte (es. Banjo, Cori)" maxlength="24" autocomplete="off" required>
          <button class="btn fill" type="submit">Aggiungi</button>
        </form>` : ""}
        <div class="ed"><button type="button" class="btn quiet" data-action="parte-picker-chiudi">Chiudi</button></div>
      </div>`;
  }
  return `
    <section class="sez">
      <h3 class="fascia">Setup <small>${parti.length ? `${parti.length} ${parti.length === 1 ? "parte" : "parti"}${scritte < parti.length ? `, ${scritte} con appunti` : ""}` : ""}</small></h3>
      ${rows || `<p class="empty">${state.fan ? "Nessun appunto di setup per questo pezzo." : "Nessuna parte ancora: aggiungi gli strumenti che suonano in questo pezzo."}</p>`}
      ${add}
    </section>`;
}
function recsCard(c) {
  const recs = recsOf(c.id).slice().sort(perData);   // dalla più recente
  if (!recs.length) return `
    <section class="sez">
      <h3 class="fascia">Registrazioni</h3>
      <p class="empty">Nessuna registrazione di questo pezzo${state.fan ? "" : ": si caricano da Audio"}.</p>
    </section>`;
  return `
    <section class="sez">
      <h3 class="fascia">Registrazioni <small>${recs.length}</small></h3>
      ${recs.map(r => recRow(r, "song")).join("")}
    </section>`;
}
// Spartito e Canta: la tab (da Songsterr, convertita dalla funzione "tab", o un file Guitar Pro caricato)
// aperta in spartito.html (tablatura a schermo con la base, e la modalità Canta con il microfono).
// Pagina del pezzo (v51): una riga sola. Senza tab: Spotify e «+ Aggiungi la tablatura», che apre il foglio
// «Tablatura» (ricerca su Songsterr già fatta con titolo e artista, link incollato, file caricato); con la tab
// (v52) solo icone: Spotify, chiave (Spartito), microfono (Canta) e lente, che apre lo stesso foglio per cambiarla.
const scaricabile = (c) => !!c && TAB_PAGINA_RE.test(normalizzaSongsterr(c.songsterrUrl || ""));
const tabPronta = (c) => !!(c && c.tab && c.tab.revisionId);
const CLEF = `<svg class="ico" aria-hidden="true"><use href="#ico-clef"/></svg>`;
function rigaPezzo(c) {
  const nostro = isNostro(c);
  const gira = state.tabInCorso.has(c.id);
  // con il link Songsterr ma senza file (pezzi di prima della v44): Spartito e Canta scaricano e aprono
  const conTab = !gira && (tabPronta(c) || (!state.fan && scaricabile(c)));
  let sp = `<span class="nostro-tag">pezzo nostro</span>`;
  if (!nostro) {
    const ls = linkSpotify(c);
    const url = ls ? ls.url : `https://open.spotify.com/search/${encodeURIComponent(songQuery(c))}`;
    const tit = ls && ls.kind ? `Ascolta nella playlist ${ls.kind === "scaletta" ? "della scaletta" : "delle proposte"}` : "Ascolta su Spotify";
    sp = `<a ${appLink(url, "com.spotify.music")} data-link${conTab ? ' class="sola-icona"' : ""} title="${tit}" aria-label="${tit}">${SP_ICO}${conTab ? "" : "<span>Spotify</span>"}</a>`;
  }
  let tab = "";
  if (gira) tab = `<span class="tab-scarica" role="status">${IC("aggiorna")}Scarico la tab…</span>`;
  else if (conTab) {
    tab = `<button class="sola-icona" data-action="apri-spartito" data-id="${c.id}" data-modo="spartito" title="Spartito" aria-label="Spartito">${CLEF}</button>`
      + `<button class="sola-icona" data-action="apri-spartito" data-id="${c.id}" data-modo="canta" title="Canta" aria-label="Canta">${IC("mic")}</button>`;
    if (!state.fan) tab += `<button class="sola-icona" data-action="tab-foglio" data-id="${c.id}" title="Cambia la tablatura" aria-label="Cambia la tablatura">${IC("cerca")}</button>`;
  } else if (!state.fan) tab = `<button class="tab-aggiungi" data-action="tab-foglio" data-id="${c.id}">${IC("piu")}Aggiungi la tablatura</button>`;
  else if (!nostro) tab = `<a ${appLink(c.songsterrUrl ? normalizzaSongsterr(c.songsterrUrl) : `https://www.songsterr.com/?pattern=${encodeURIComponent(songQuery(c))}`, "com.songsterr")} data-link title="Tablatura su Songsterr">${CLEF}<span>Tablatura</span></a>`;
  // accordi (v60): la griglia apre la pagina degli accordi; per la band, senza accordi, «+ Accordi»
  let acc = "";
  if (haAccordi(c)) acc = `<button class="sola-icona" data-action="apri-accordi" data-id="${c.id}" title="Accordi" aria-label="Accordi">${IC("accordi")}</button>`;
  else if (!state.fan) acc = `<button class="tab-aggiungi acc-aggiungi" data-action="accordi-foglio" data-id="${c.id}">${IC("piu")}Accordi</button>`;
  // con la tab la lente (cambia la tablatura) resta in fondo alla riga
  const lente = conTab && !state.fan ? tab.lastIndexOf("<button") : -1;
  if (lente > 0) tab = tab.slice(0, lente) + acc + tab.slice(lente); else tab += acc;
  return `<div class="pg-link pg-riga">${sp}${tab}</div>`;
}

// ---------- Accordi (v60): testo con gli accordi sopra le parole, incollato dalla band ----------
// Campo `accordi` sulla canzone: { testo, da, il }. Nessuna regola da cambiare. Band scrive, fan legge.
// Pagina a schermo intero (#accordi-ov) con trasposizione (nomi anglosassoni, ricordata per pezzo sul telefono),
// dimensione del testo e scorrimento automatico; foglio «Accordi» per incollare o cambiare il testo.
const ACC_MAX = 20000;
const haAccordi = (c) => !!(c && c.accordi && typeof c.accordi.testo === "string" && c.accordi.testo.trim());
const NOTE_DIESIS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NOTE_BEMOLLE = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const ACC_RE = /^([A-G])([#b]?)((?:maj|min|dim|aug|sus|add|mi|m|M|°|ø|\+|-|[0-9]|b|#|\(|\))*)(?:\/([A-G])([#b]?))?$/;
const ACC_RIEMPI = /^(\||-|–|x\d+|\(|\)|N\.C\.|NC|%|\/|\.|,|:)+$/i;
const ACC_SEZ_RE = /^\s*\[([^\]]{1,40})\]\s*$|^\s*((?:intro|strofa|verse|ritornello|chorus|pre-?chorus|pre-?ritornello|bridge|ponte|solo|assolo|outro|coda|finale|interludio|inciso|riff)(?:\s+\d+|\s+[a-z])?)\s*:?\s*$/i;
const indiceNota = (n) => { const i = NOTE_DIESIS.indexOf(n); return i >= 0 ? i : NOTE_BEMOLLE.indexOf(n); };
// una riga è di accordi se ha almeno un accordo e nient'altro che accordi e segni di riempimento
function eRigaAccordi(riga) {
  const tok = riga.trim().split(/\s+/).filter(Boolean);
  if (!tok.length) return false;
  let n = 0;
  for (const t of tok) { if (ACC_RE.test(t)) n++; else if (!ACC_RIEMPI.test(t)) return false; }
  return n > 0;
}
function traspAccordo(t, n, bemolli) {
  const m = t.match(ACC_RE); if (!m || !n) return t;
  const scala = bemolli ? NOTE_BEMOLLE : NOTE_DIESIS;
  const sposta = (nota) => scala[(((indiceNota(nota) + n) % 12) + 12) % 12];
  return sposta(m[1] + m[2]) + (m[3] || "") + (m[4] ? "/" + sposta(m[4] + m[5]) : "");
}
// trasposizione di una riga di accordi tenendo le colonne: se il nome si accorcia si aggiungono spazi,
// se si allunga si tolgono dagli spazi che seguono (almeno uno resta)
function traspRiga(riga, n, bemolli) {
  const parti = riga.split(/(\s+)/);   // token e spazi alternati
  let out = "", debito = 0;
  for (let i = 0; i < parti.length; i++) {
    let p = parti[i];
    if (!p) continue;
    if (/^\s+$/.test(p)) {
      if (debito > 0) { const tolgo = Math.min(debito, p.length - 1); p = p.slice(tolgo); debito -= tolgo; }
      out += p; continue;
    }
    const nuovo = ACC_RE.test(p) ? traspAccordo(p, n, bemolli) : p;
    const diff = nuovo.length - p.length;
    out += `<span class="ch">${esc(nuovo)}</span>`;
    if (diff < 0) out += " ".repeat(-diff); else debito += diff;
  }
  return out;
}
// bemolli se il testo originale ne usa più dei diesis (o la tonalità scende e non ci sono diesis)
function preferisciBemolli(testo, n) {
  const acc = testo.split(/\s+/).filter(t => ACC_RE.test(t));
  const b = acc.filter(t => /^[A-G]b/.test(t) || /\/[A-G]b/.test(t)).length;
  const d = acc.filter(t => /^[A-G]#/.test(t) || /\/[A-G]#/.test(t)).length;
  if (b !== d) return b > d;
  return n < 0;
}
function accordiHtml(testo, n) {
  const bemolli = preferisciBemolli(testo, n);
  return testo.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n").map(r => {
    const sez = r.match(ACC_SEZ_RE);
    if (sez) return `<span class="acc-sez">${esc((sez[1] || sez[2]).trim())}</span>`;
    if (eRigaAccordi(r)) return traspRiga(r, n, bemolli);
    return esc(r);
  }).join("\n");
}
const accOv = document.getElementById("accordi-ov");
const ACC_SIZES = [12, 13.5, 15, 17, 19.5];
const accTraspSalvate = () => { try { return JSON.parse(store.get("prove_acc_trasp") || "{}") || {}; } catch { return {}; } };
function apriAccordi(id, alPostoDelFoglio = false) {
  const c = trovaPezzo(id); if (!c || !accOv || !haAccordi(c)) return;
  const t = accTraspSalvate()[id];
  state.accordi = { id, trasp: Number.isInteger(t) ? t : 0, scorri: false, vel: Number(store.get("prove_acc_vel")) || 20, size: Number(store.get("prove_acc_size")) };
  if (!ACC_SIZES.includes(state.accordi.size)) state.accordi.size = 13.5;
  accOv.classList.remove("hidden", "via");
  accOv.classList.add("entra");
  document.documentElement.classList.add("con-lettore");
  // dopo il primo salvataggio la pagina prende il posto del foglio nella cronologia (un history.back() in volo
  // seguito da pushState toglieva la voce della pagina: l'indietro successivo usciva dall'app)
  if (alPostoDelFoglio) history.replaceState({ accordi: true }, ""); else history.pushState({ accordi: true }, "");
  accOv.dataset.chiave = "";
  renderAccordi();
  const corpo = accOv.querySelector(".acc-corpo"); if (corpo) corpo.scrollTop = 0;
}
function chiudiAccordi(daStoria = false) {
  if (!state.accordi) return;
  if (!daStoria && history.state && history.state.accordi) { history.back(); return; }
  fermaScorrimento();
  state.accordi = null;
  accOv.classList.remove("entra"); accOv.classList.add("via");
  if (!state.lettore && !state.spartito) document.documentElement.classList.remove("con-lettore");
  setTimeout(() => { if (!state.accordi) { accOv.classList.add("hidden"); accOv.classList.remove("via"); } }, 280);
}
function renderAccordi() {
  const a = state.accordi; if (!a || !accOv) return;
  const c = trovaPezzo(a.id);
  if (!c || !haAccordi(c)) { chiudiAccordi(); return; }
  const chiave = [a.id, a.trasp, a.scorri ? 1 : 0, a.vel, a.size, c.accordi.testo.length, c.accordi.da || "", c.titolo, state.fan ? 1 : 0].join("|");
  if (accOv.dataset.chiave === chiave) return;
  accOv.dataset.chiave = chiave;
  const corpo = accOv.querySelector(".acc-corpo");
  const scroll = corpo ? corpo.scrollTop : 0;
  const sotto = [isNostro(c) ? "pezzo nostro" : c.artista, c.accordi.da ? `accordi di ${c.accordi.da}` : ""].filter(Boolean).join(" · ");
  const ton = a.trasp === 0 ? "orig." : (a.trasp > 0 ? "+" : "−") + Math.abs(a.trasp);
  accOv.innerHTML = `
    <div class="acc-top">
      <button class="x" data-action="acc-chiudi" aria-label="Chiudi">${IC("chiudi-giu")}</button>
      <div class="acc-tit"><h2>${esc(c.titolo || "")}</h2>${sotto ? `<p>${esc(sotto)}</p>` : ""}</div>
      <div class="acc-ton" role="group" aria-label="Tonalità">
        <button type="button" data-action="acc-trasp" data-d="-1" aria-label="Un semitono sotto">−</button>
        <button type="button" class="ton${a.trasp ? "" : " zero"}" data-action="acc-trasp" data-d="0" title="${a.trasp ? "Torna alla tonalità originale" : "Tonalità originale"}" aria-label="${a.trasp ? `Tonalità ${ton}, torna all'originale` : "Tonalità originale"}">${ton}</button>
        <button type="button" data-action="acc-trasp" data-d="1" aria-label="Un semitono sopra">+</button>
      </div>
    </div>
    <div class="acc-corpo"><pre class="acc-sheet" style="--acc-size:${a.size}px">${accordiHtml(c.accordi.testo, a.trasp)}</pre></div>
    <div class="acc-piede">
      <button type="button" class="btn quiet acc-aa" data-action="acc-size" data-d="-1" aria-label="Testo più piccolo" ${a.size <= ACC_SIZES[0] ? "disabled" : ""}>A</button>
      <button type="button" class="btn quiet acc-aa" data-action="acc-size" data-d="1" aria-label="Testo più grande" ${a.size >= ACC_SIZES[ACC_SIZES.length - 1] ? "disabled" : ""}><b>A</b></button>
      <button type="button" class="btn quiet${a.scorri ? " on" : ""}" data-action="acc-scorri" aria-pressed="${a.scorri}">${a.scorri ? "Fermo" : "Scorri"}</button>
      ${a.scorri ? `<span class="acc-vel"><button type="button" class="btn quiet" data-action="acc-vel" data-d="-1" aria-label="Più lento" ${a.vel <= 6 ? "disabled" : ""}>${IC("sotto")}</button><button type="button" class="btn quiet" data-action="acc-vel" data-d="1" aria-label="Più veloce" ${a.vel >= 90 ? "disabled" : ""}>${IC("sopra")}</button></span>` : ""}
      <span class="sp"></span>
      ${state.fan ? "" : `<button type="button" class="btn quiet" data-action="accordi-foglio" data-id="${c.id}">${IC("matita")}Modifica</button>`}
    </div>`;
  const corpo2 = accOv.querySelector(".acc-corpo"); if (corpo2) corpo2.scrollTop = scroll;
}
let accScorriRaf = 0, accScorriT = 0, accScorriResto = 0;
function avviaScorrimento() {
  fermaScorrimento();
  accScorriT = 0; accScorriResto = 0;
  const passo = (ts) => {
    const a = state.accordi; if (!a || !a.scorri) return;
    const corpo = accOv.querySelector(".acc-corpo");
    if (corpo && accScorriT) {
      accScorriResto += (ts - accScorriT) / 1000 * a.vel;
      const px = Math.floor(accScorriResto); accScorriResto -= px;
      if (px) corpo.scrollTop += px;
      if (corpo.scrollTop + corpo.clientHeight >= corpo.scrollHeight - 1) { a.scorri = false; renderAccordi(); return; }
    }
    accScorriT = ts;
    accScorriRaf = requestAnimationFrame(passo);
  };
  accScorriRaf = requestAnimationFrame(passo);
}
function fermaScorrimento() { if (accScorriRaf) cancelAnimationFrame(accScorriRaf); accScorriRaf = 0; }
function salvaTraspAccordi(id, n) {
  const t = accTraspSalvate();
  if (n) t[id] = n; else delete t[id];
  store.set("prove_acc_trasp", JSON.stringify(t));
}
if (accOv) accOv.addEventListener("click", e => {
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
// ---------- Accordatore (v72): microfono del telefono, a schermo intero (#accorda-ov) ----------
// Si apre dalla riga «Accordatore» in cima alla Scaletta (solo band). Chitarra, basso (4 e 5 corde) o cromatico; accordature comuni;
// La di riferimento regolabile. Riconosce la corda più vicina; toccando una corda si resta su quella.
// Niente dati nel database: strumento, accordatura e La restano sul telefono (prove_accorda).
const NOTE_IT = ["Do", "Do♯", "Re", "Re♯", "Mi", "Fa", "Fa♯", "Sol", "Sol♯", "La", "La♯", "Si"];
const NOTE_IT_B = ["Do", "Re♭", "Re", "Mi♭", "Mi", "Fa", "Sol♭", "Sol", "La♭", "La", "Si♭", "Si"];
const NOTE_EN = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const NOTE_EN_B = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];
// corde dalla più grave (MIDI); `b` = nomi con i bemolle (accordature abbassate)
const ACCORDATURE = {
  chitarra: [
    { k: "std", nome: "Standard", corde: [40, 45, 50, 55, 59, 64] },
    { k: "dropd", nome: "Drop D", corde: [38, 45, 50, 55, 59, 64] },
    { k: "mezzo", nome: "½ tono sotto", corde: [39, 44, 49, 54, 58, 63], b: true },
    { k: "tono", nome: "1 tono sotto", corde: [38, 43, 48, 53, 57, 62] },
    { k: "dropc", nome: "Drop C", corde: [36, 43, 48, 53, 57, 62] },
  ],
  basso: [
    { k: "std", nome: "Standard", corde: [28, 33, 38, 43] },
    { k: "dropd", nome: "Drop D", corde: [26, 33, 38, 43] },
    { k: "mezzo", nome: "½ tono sotto", corde: [27, 32, 37, 42], b: true },
    { k: "cinque", nome: "5 corde", corde: [23, 28, 33, 38, 43] },
  ],
  cromatico: [],
};
const STRUMENTI_ACC = [["chitarra", "Chitarra"], ["basso", "Basso"], ["cromatico", "Cromatico"]];
const ACC_IN = 5;          // entro ±5 cent è accordata
const accordaOv = document.getElementById("accorda-ov");
const accorda = { mic: null, raf: 0, t: 0, storia: [], ultimo: null, visto: 0, fermaDa: 0, ago: 0, giusta: {} };
function prefAccorda() {
  let p = {}; try { p = JSON.parse(store.get("prove_accorda") || "{}") || {}; } catch { p = {}; }
  if (!ACCORDATURE[p.str]) p.str = "chitarra";
  if (p.str !== "cromatico" && !ACCORDATURE[p.str].some(a => a.k === p.acc)) p.acc = "std";
  if (!(p.la >= 430 && p.la <= 450)) p.la = 440;
  return p;
}
const salvaPrefAccorda = (p) => store.set("prove_accorda", JSON.stringify({ str: p.str, acc: p.acc, la: p.la }));
const accordaturaOra = () => { const a = state.accorda; return a.str === "cromatico" ? null : ACCORDATURE[a.str].find(x => x.k === a.acc); };
const nomeNota = (m, bem) => (bem ? NOTE_IT_B : NOTE_IT)[((m % 12) + 12) % 12];
const nomeNotaEn = (m, bem) => (bem ? NOTE_EN_B : NOTE_EN)[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

function apriAccordatore() {
  if (!accordaOv || state.fan) return;
  state.accorda = { ...prefAccorda(), corda: null, stato: "avvio", errore: "" };
  Object.assign(accorda, { storia: [], ultimo: null, visto: 0, fermaDa: 0, giusta: {} });
  accordaOv.classList.remove("hidden", "via");
  accordaOv.classList.add("entra");
  document.documentElement.classList.add("con-lettore");
  history.pushState({ accorda: true }, "");
  accordaOv.dataset.chiave = "";
  renderAccordatore();
  avviaMicAccorda();   // dentro il tocco: su iPhone l'audio parte solo così
}
function chiudiAccordatore(daStoria = false) {
  if (!state.accorda) return;
  if (!daStoria && history.state && history.state.accorda) { history.back(); return; }
  fermaMicAccorda();
  state.accorda = null;
  accordaOv.classList.remove("entra"); accordaOv.classList.add("via");
  if (!state.lettore && !state.spartito && !state.accordi) document.documentElement.classList.remove("con-lettore");
  setTimeout(() => { if (!state.accorda) { accordaOv.classList.add("hidden"); accordaOv.classList.remove("via"); } }, 280);
}
async function avviaMicAccorda() {
  const a = state.accorda; if (!a) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { a.stato = "errore"; a.errore = "Questo browser non dà il microfono all'app."; accordaOv.dataset.chiave = ""; renderAccordatore(); return; }
  const m = accorda.mic || (accorda.mic = { ctx: null, stream: null, src: null, an: null, buf: null });
  try {
    m.ctx = m.ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (m.ctx.state !== "running") m.ctx.resume().catch(() => {});
    m.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
  } catch (e) {
    if (!state.accorda) return;
    a.stato = "errore";
    a.errore = e && e.name === "NotAllowedError" ? "Il permesso del microfono è negato. Si riattiva dalle impostazioni del sito (il lucchetto accanto all'indirizzo)." : "Microfono non disponibile: " + (e && (e.message || e.name) || e);
    accordaOv.dataset.chiave = ""; renderAccordatore(); return;
  }
  if (!state.accorda) { fermaMicAccorda(); return; }   // chiuso mentre chiedeva il permesso
  if (m.ctx.state !== "running") await m.ctx.resume().catch(() => {});
  m.src = m.ctx.createMediaStreamSource(m.stream);
  m.an = m.ctx.createAnalyser(); m.an.fftSize = 4096; m.an.smoothingTimeConstant = 0;
  m.src.connect(m.an);
  m.buf = new Float32Array(m.an.fftSize);
  a.stato = "ascolto"; accordaOv.dataset.chiave = ""; renderAccordatore();
  cancelAnimationFrame(accorda.raf); accorda.t = 0;
  accorda.raf = requestAnimationFrame(cicloAccorda);
}
function fermaMicAccorda() {
  cancelAnimationFrame(accorda.raf); accorda.raf = 0;
  const m = accorda.mic; if (!m) return;
  try { if (m.stream) m.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
  try { if (m.src) m.src.disconnect(); } catch (e) {}
  m.stream = null; m.src = null; m.an = null;
}
// telefono spento o altra app: il microfono si chiude (altrimenti resta segnato come in uso) e si riapre al ritorno
document.addEventListener("visibilitychange", () => {
  if (!state.accorda || state.accorda.stato === "errore") return;
  if (document.hidden) { fermaMicAccorda(); state.accorda.stato = "pausa"; }
  else if (state.accorda.stato === "pausa") avviaMicAccorda();
});

// McLeod Pitch Method (come in Canta), su un segnale dimezzato (24 kHz basta fino a 1000 Hz e costa un quarto).
// Restituisce [hz, chiarezza].
function altezzaAccorda(buf, sr) {
  const n = buf.length >> 1, x = new Float32Array(n);
  let rms = 0;
  for (let i = 0; i < n; i++) { const v = (buf[2 * i] + buf[2 * i + 1]) * 0.5; x[i] = v; rms += v * v; }
  rms = Math.sqrt(rms / n); sr /= 2;
  if (rms < 0.006) return [0, 0];
  const minLag = Math.floor(sr / 1100), maxLag = Math.min(Math.floor(sr / 27), n - 2);
  const nsdf = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let acf = 0, e = 0; const len = n - lag;
    for (let i = 0; i < len; i++) { const a = x[i], b = x[i + lag]; acf += a * b; e += a * a + b * b; }
    nsdf[lag] = e > 0 ? 2 * acf / e : 0;
  }
  const picchi = []; let i = minLag;
  while (i < maxLag && nsdf[i] > 0) i++;
  while (i < maxLag) {
    while (i < maxLag && nsdf[i] <= 0) i++;
    let best = -1, bv = 0;
    while (i < maxLag && nsdf[i] > 0) { if (nsdf[i] > bv) { bv = nsdf[i]; best = i; } i++; }
    if (best > 0) picchi.push(best);
  }
  if (!picchi.length) return [0, 0];
  let max = 0; for (const p of picchi) if (nsdf[p] > max) max = nsdf[p];
  const p = picchi.find(q => nsdf[q] >= 0.88 * max);
  const a = nsdf[p - 1], b = nsdf[p], c = nsdf[p + 1], d = a - 2 * b + c;
  const lag = p + (d !== 0 ? 0.5 * (a - c) / d : 0);
  return [sr / lag, b];
}
function cicloAccorda(ts) {
  const a = state.accorda, m = accorda.mic;
  if (!a || !m || !m.an) return;
  accorda.raf = requestAnimationFrame(cicloAccorda);
  if (ts - accorda.t < 45) { muoviAgo(ts); return; }   // circa 20 misure al secondo
  accorda.t = ts;
  m.an.getFloatTimeDomainData(m.buf);
  const [hz, chiaro] = altezzaAccorda(m.buf, m.ctx.sampleRate);
  if (hz > 0 && chiaro > 0.8) {
    const midi = 69 + 12 * Math.log2(hz / a.la);
    accorda.storia.push(midi); if (accorda.storia.length > 5) accorda.storia.shift();
    const s = [...accorda.storia].sort((p, q) => p - q), med = s[s.length >> 1];
    // salti d'ottava o di nota: si riparte da capo, per non mescolare due note nella mediana
    if (accorda.ultimo && Math.abs(midi - med) > 0.7) accorda.storia = [midi];
    leggiNota(accorda.storia.length >= 3 ? med : midi, hz, ts);
  } else if (accorda.ultimo && ts - accorda.visto > 1400) {
    accorda.ultimo.spento = true; accorda.storia = [];
    disegnaLettura();
  }
  muoviAgo(ts);
}
function leggiNota(midi, hz, ts) {
  const a = state.accorda, acc = accordaturaOra();
  let target, corda = null;
  if (!acc) target = Math.round(midi);
  else if (a.corda != null && acc.corde[a.corda] != null) { corda = a.corda; target = acc.corde[corda]; }
  else {
    // la corda più vicina; più di 4 semitoni lontano da tutte: si mostra la nota com'è
    let best = 0; acc.corde.forEach((c, i) => { if (Math.abs(midi - c) < Math.abs(midi - acc.corde[best])) best = i; });
    if (Math.abs(midi - acc.corde[best]) <= 4) { corda = best; target = acc.corde[best]; } else target = Math.round(midi);
  }
  const cent = (midi - target) * 100;
  const prima = accorda.ultimo;
  const giusta = Math.abs(cent) <= ACC_IN;
  // accordata se resta dentro per più di mezzo secondo
  let da = prima && !prima.spento && prima.target === target && prima.giusta && giusta ? prima.da : (giusta ? ts : 0);
  accorda.ultimo = { midi, hz, target, corda, cent, giusta, da, spento: false, bem: !!(acc && acc.b) };
  accorda.visto = ts;
  if (giusta && corda != null && ts - da > 500 && !accorda.giusta[corda]) { accorda.giusta[corda] = true; accordaOv.dataset.chiave = ""; renderAccordatore(); return; }
  disegnaLettura();
}
// la lancetta va verso il valore con un po' di inerzia (le misure arrivano a scatti)
function muoviAgo(ts) {
  const u = accorda.ultimo, ago = accordaOv.querySelector(".ac-ago"); if (!ago) return;
  const meta = u && !u.spento ? Math.max(-50, Math.min(50, u.cent)) : (u ? accorda.ago : 0);
  accorda.ago += (meta - accorda.ago) * 0.35;
  if (Math.abs(meta - accorda.ago) < 0.05) accorda.ago = meta;
  ago.style.left = (50 + accorda.ago) + "%";
}
function disegnaLettura() {
  const u = accorda.ultimo, box = accordaOv.querySelector(".ac-lettura"); if (!box) return;
  const nota = box.querySelector(".ac-nota"), sotto = box.querySelector(".ac-sotto"), cent = box.querySelector(".ac-cent");
  const giusta = !!(u && !u.spento && u.giusta);
  box.classList.toggle("vuota", !u); box.classList.toggle("spenta", !!(u && u.spento)); box.classList.toggle("giusta", giusta);
  box.classList.toggle("basso", !!(u && !u.spento && !giusta && u.cent < 0)); box.classList.toggle("alto", !!(u && !u.spento && !giusta && u.cent > 0));
  if (!u) { nota.textContent = "—"; sotto.textContent = "Suona una corda"; cent.textContent = ""; return; }
  nota.textContent = nomeNota(u.target, u.bem);
  const acc = accordaturaOra();
  sotto.textContent = [u.corda != null && acc ? `${acc.corde.length - u.corda}ª corda` : "", nomeNotaEn(u.target, u.bem), `${u.hz.toFixed(1).replace(".", ",")} Hz`].filter(Boolean).join(" · ");
  const c = Math.round(u.cent);
  cent.textContent = u.spento ? "" : giusta ? "Accordata" : `${c > 0 ? "+" : "−"}${Math.abs(c)} cent · ${c < 0 ? "tira su" : "allenta"}`;
  accordaOv.querySelectorAll(".ac-corda").forEach(b => b.classList.toggle("ora", u.corda != null && !u.spento && +b.dataset.i === u.corda));
}
function renderAccordatore() {
  const a = state.accorda; if (!a || !accordaOv) return;
  const acc = accordaturaOra();
  const chiave = [a.str, a.acc, a.la, a.corda, a.stato, a.errore, Object.keys(accorda.giusta).join(",")].join("|");
  if (accordaOv.dataset.chiave === chiave) return;
  accordaOv.dataset.chiave = chiave;
  const nomeStr = STRUMENTI_ACC.find(s => s[0] === a.str)[1];
  const sub = acc ? `${nomeStr} · ${acc.nome}` : "Cromatico · qualsiasi nota";
  const corde = acc ? acc.corde.map((m, i) => {
    const ok = accorda.giusta[i], scelta = a.corda === i;
    return `<button type="button" class="ac-corda${ok ? " ok" : ""}${scelta ? " scelta" : ""}" data-action="ac-corda" data-i="${i}" aria-pressed="${scelta}" aria-label="${acc.corde.length - i}ª corda, ${nomeNota(m, acc.b)}${ok ? ", accordata" : ""}">
      <b>${nomeNota(m, acc.b)}</b><small>${ok ? IC("check") : nomeNotaEn(m, acc.b)}</small></button>`;
  }).join("") : "";
  const scale = [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50].map(v => `<i style="left:${50 + v}%" class="${v === 0 ? "zero" : v % 50 === 0 ? "fine" : ""}"></i>`).join("");
  const corpo = a.stato === "errore"
    ? `<div class="ac-errore"><p>${esc(a.errore)}</p><button type="button" class="btn quiet" data-action="ac-riprova">Riprova</button></div>`
    : `<div class="ac-lettura vuota">
        <div class="ac-nota">—</div>
        <div class="ac-sotto">${a.stato === "avvio" ? "Accendo il microfono…" : "Suona una corda"}</div>
        <div class="ac-scala" aria-hidden="true">
          <div class="ac-zona" style="left:${50 - ACC_IN}%;width:${2 * ACC_IN}%"></div>${scale}
          <div class="ac-ago" style="left:${50 + accorda.ago}%"></div>
        </div>
        <div class="ac-scala-num" aria-hidden="true"><span>−50</span><span>0</span><span>+50</span></div>
        <div class="ac-cent" aria-live="polite"></div>
      </div>`;
  accordaOv.innerHTML = `
    <div class="acc-top">
      <button class="x" data-action="ac-chiudi" aria-label="Chiudi">${IC("chiudi-giu")}</button>
      <div class="acc-tit"><h2>Accordatore</h2><p>${esc(sub)}</p></div>
      <div class="acc-ton ac-la" role="group" aria-label="La di riferimento">
        <button type="button" data-action="ac-la" data-d="-1" aria-label="La più basso" ${a.la <= 430 ? "disabled" : ""}>−</button>
        <span class="ton${a.la === 440 ? " zero" : ""}">La ${a.la}</span>
        <button type="button" data-action="ac-la" data-d="1" aria-label="La più alto" ${a.la >= 450 ? "disabled" : ""}>+</button>
      </div>
    </div>
    <div class="ac-corpo">${corpo}
      ${acc ? `<div class="ac-corde-wrap"><div class="ac-corde" style="--n:${acc.corde.length}">${corde}</div>
        <p class="ac-aiuto">${a.corda != null ? "Resta sulla corda scelta: toccala di nuovo per tornare al riconoscimento automatico." : "Riconosce da sé la corda. Toccane una per restare su quella."}</p></div>` : ""}
    </div>
    <div class="ac-piede">
      ${acc ? `<div class="ac-acc" role="group" aria-label="Accordatura">${ACCORDATURE[a.str].map(x => `<button type="button" class="${x.k === a.acc ? "on" : ""}" data-action="ac-acc" data-v="${x.k}" aria-pressed="${x.k === a.acc}">${esc(x.nome)}</button>`).join("")}</div>` : ""}
      <div class="ac-str" role="group" aria-label="Strumento">${STRUMENTI_ACC.map(([k, n]) => `<button type="button" class="${k === a.str ? "on" : ""}" data-action="ac-str" data-v="${k}" aria-pressed="${k === a.str}">${n}</button>`).join("")}</div>
    </div>`;
  if (accorda.ultimo) disegnaLettura();
}
function cambiaAccorda(cosa, v) {
  const a = state.accorda; if (!a) return;
  if (cosa === "str") { if (a.str === v) return; a.str = v; a.acc = "std"; }
  else if (cosa === "acc") { if (a.acc === v) return; a.acc = v; }
  else if (cosa === "la") a.la = Math.max(430, Math.min(450, a.la + v));
  if (cosa !== "la") { a.corda = null; accorda.giusta = {}; }
  accorda.ultimo = null; accorda.storia = []; accorda.ago = 0;
  salvaPrefAccorda(a);
  renderAccordatore();
}
if (accordaOv) accordaOv.addEventListener("click", e => {
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
// foglio «Accordi» (band): il testo si incolla com'è; Salva in basso a destra, Elimina a sinistra se c'è già
function accordiBox() {
  let b = document.getElementById("accordi-box");
  if (!b) { b = document.createElement("div"); b.id = "accordi-box"; document.querySelector("main").appendChild(b); }
  return b;
}
function apriAccordiFoglio(id) {
  const c = trovaPezzo(id); if (!c || state.fan) return;
  state.accFoglio = id;
  const testo = haAccordi(c) ? c.accordi.testo : "";
  const sotto = [c.titolo, isNostro(c) ? "pezzo nostro" : c.artista].filter(Boolean).join(" · ");
  accordiBox().innerHTML = `
    <form class="foglio acc-foglio" data-form="accordi" data-song="${c.id}">
      <div class="foglio-testa"><div class="foglio-tit"><h2>Accordi</h2><div class="foglio-sub">${esc(sotto)}</div></div><button type="button" class="x" data-action="accordi-chiudi" aria-label="Chiudi">${IC("x")}</button></div>
      <div class="foglio-corpo"><div>
        <p class="cerca-aiuto">Incolla il testo con gli accordi sopra le parole (come su Ultimate Guitar). Una riga fra parentesi quadre, tipo [Ritornello], diventa un titolo.</p>
        <textarea class="field" name="testo" maxlength="${ACC_MAX}" placeholder="[Intro]&#10;Am   F   C   G&#10;&#10;Am              F&#10;La prima riga del testo…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Testo con gli accordi">${esc(testo)}</textarea>
      </div></div>
      <div class="foglio-barra">
        ${testo ? `<button type="button" class="btn quiet" data-action="accordi-elimina" data-id="${c.id}">Elimina</button>` : ""}
        <span class="sp" style="flex:1"></span>
        <button type="submit" class="btn fill">Salva</button>
      </div>
    </form>`;
  history.pushState({ accFoglio: true }, "");
  const ta = accordiBox().querySelector("textarea");
  if (ta && !testo) setTimeout(() => ta.focus(), 50);
}
function chiudiAccordiFoglio(daStoria = false) {
  if (!state.accFoglio) return;
  if (!daStoria && history.state && history.state.accFoglio) { history.back(); return; }
  state.accFoglio = null;
  accordiBox().innerHTML = "";
}
async function salvaAccordi(form) {
  const id = form.dataset.song;
  const testo = form.testo.value.replace(/\r\n?/g, "\n").replace(/\s+$/, "").slice(0, ACC_MAX);
  const c = trovaPezzo(id); if (!c) return;
  if (!testo.trim()) {
    if (haAccordi(c)) await eliminaAccordi(id, false);
    else chiudiAccordiFoglio();
    return;
  }
  const btn = form.querySelector("button[type=submit]"); if (btn) btn.disabled = true;
  const ok = await scrivi(updateDoc(doc(db, raccoltaDi(id), id), { accordi: { testo, da: state.user || "", il: serverTimestamp() } }).then(() => true));
  if (btn) btn.disabled = false;
  if (!ok) return;
  c.accordi = { testo, da: state.user || "" };   // intanto, prima che arrivi dal database
  if (!state.accordi && history.state && history.state.accFoglio) {
    state.accFoglio = null; accordiBox().innerHTML = "";
    render(); apriAccordi(id, true); return;
  }
  chiudiAccordiFoglio();
  render();
  if (state.accordi && state.accordi.id === id) { accOv.dataset.chiave = ""; renderAccordi(); }
  else apriAccordi(id);
}
async function eliminaAccordi(id, chiedi = true) {
  const c = trovaPezzo(id); if (!c) return;
  if (chiedi && !await chiedi(`Togliere gli accordi di «${c.titolo || "questo pezzo"}»?`)) return;
  const ok = await scrivi(updateDoc(doc(db, raccoltaDi(id), id), { accordi: deleteField() }).then(() => true));
  if (!ok) return;
  delete c.accordi;
  chiudiAccordiFoglio();
  if (state.accordi && state.accordi.id === id) chiudiAccordi();
  render();
}
// un pezzo della scaletta o delle proposte, o uno «Da cantare»
const trovaPezzo = (id) => state.canzoni.find(x => x.id === id) || state.studio.find(x => x.id === id) || null;
const raccoltaDi = (id) => (state.studio.some(x => x.id === id) ? "studio" : "canzoni");
async function chiamaTabFn(op, extra = {}) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch(TAB_FN, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ op, ...extra }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `errore ${r.status}`);
  return j;
}
// apriPoi: "spartito" | "canta" per aprire il pezzo appena la tab è pronta (tocco su Spartito o Canta senza tab)
async function preparaTab(id, rc = raccoltaDi(id), apriPoi = null) {
  if (state.tabInCorso.has(id)) { toast("Sto già scaricando la tab…"); return; }
  const nome = () => { const c = trovaPezzo(id); return c && c.titolo ? `«${c.titolo}»` : "del pezzo"; };
  state.tabInCorso.add(id);
  render();
  try {
    const j = await chiamaTabFn("prepara", { canzoneId: id, raccolta: rc });
    state.tabInCorso.delete(id);
    // la tab nuova arriva anche dal database; intanto va sul pezzo, così si può aprire subito
    const c = trovaPezzo(id);
    if (c) { c.tab = j.tab; if (j.titolo && !c.titolo) c.titolo = j.titolo; if (j.artista && !c.artista) c.artista = j.artista; }
    render();
    if (apriPoi && !state.spartito) apriSpartito(id, apriPoi);
    else toast(`Tab di ${nome()} pronta.`);
  } catch (e) {
    state.tabInCorso.delete(id);
    render();
    toast(`Tab di ${nome()} non scaricata: ${e.message || e}`);
  }
}
// Spartito e Canta in sovrimpressione: spartito.html in un iframe sopra l'app, che resta viva sotto
// (chiudere è immediato e la pagina da cui si è partiti resta com'era). L'iframe resta caricato fra
// un'apertura e l'altra: riaprire lo stesso pezzo è istantaneo, un altro pezzo passa da __apri.
const spOv = document.getElementById("spartito-ov");
let spFrame = null;
function apriSpartito(id, modo) {
  const c = trovaPezzo(id); if (!c || !spOv) return;
  modo = modo === "canta" ? "canta" : "spartito";
  if (!tabPronta(c)) {
    if (state.fan || !scaricabile(c)) { toast("La tab di questo pezzo non è ancora pronta."); return; }
    preparaTab(id, raccoltaDi(id), modo);
    return;
  }
  if (state.playId && riproduzione.vuole) { riproduzione.vuole = false; player.pause(); zitto(); }
  // rc: da quale raccolta viene il pezzo (la pagina la passa alla funzione per scaricare il file)
  const p = { id, modo, t: c.titolo || "", a: c.artista || "", r: c.tab.revisionId, rc: raccoltaDi(id) };
  state.spartito = true;
  spOv.classList.remove("hidden", "via");
  spOv.classList.add("entra");
  document.documentElement.classList.add("con-lettore");
  history.pushState({ spartito: true }, "");
  let pronto = false;
  try { pronto = !!(spFrame && spFrame.contentWindow && spFrame.contentWindow.__apri); } catch (e) { /* in caricamento */ }
  if (pronto) spFrame.contentWindow.__apri(p);
  else {
    if (!spFrame) {
      spFrame = document.createElement("iframe");
      spFrame.setAttribute("allow", "microphone; autoplay");
      spFrame.title = "Spartito";
      spOv.appendChild(spFrame);
    }
    spFrame.src = "spartito.html?" + new URLSearchParams(p);
  }
}
// daStoria: la chiusura arriva dal tasto indietro (la voce nella cronologia è già stata tolta)
function chiudiSpartito(daStoria = false) {
  if (!state.spartito) return;
  if (!daStoria && history.state && history.state.spartito) { history.back(); return; }
  state.spartito = false;
  schermoIntero(false);
  try { spFrame.contentWindow.__chiudi && spFrame.contentWindow.__chiudi(); } catch (e) { /* niente da fermare */ }
  spOv.classList.remove("entra");
  spOv.classList.add("via");
  if (!state.lettore) document.documentElement.classList.remove("con-lettore");
  setTimeout(() => { if (!state.spartito) { spOv.classList.add("hidden"); spOv.classList.remove("via"); } }, 280);
}
// quello che la pagina dello Spartito chiede all'app
window.__spartitoPonte = {
  chiudi: () => chiudiSpartito(),
  canzone: (id) => trovaPezzo(id),
  token: () => auth.currentUser.getIdToken(),
  ruolo: () => (state.fan ? "fan" : "band"),
  // v77: storico delle prove di canto, un documento per persona e pezzo (collezione "canto"); solo band
  storicoLeggi: async (chiave) => {
    if (state.fan || !state.userId) return null;
    const s = await getDoc(doc(db, "canto", `${state.userId}_${chiave}`));
    return s.exists() ? s.data() : {};
  },
  storicoScrivi: async (chiave, dati) => {
    if (state.fan || !state.userId) return false;
    const d = { membroId: state.userId, membro: state.user || "", pezzo: chiave, titolo: dati.titolo || "", aggiornato: Date.now() };
    if (dati.prove && dati.prove.length) d.prove = arrayUnion(...dati.prove);
    if (dati.prima) d.prima = dati.prima;
    await setDoc(doc(db, "canto", `${state.userId}_${chiave}`), d, { merge: true });
    return true;
  },
  // v71: con il telefono in orizzontale lo Spartito chiede lo schermo intero al primo tocco (e lo lascia girandolo)
  schermoIntero: (si) => schermoIntero(si)
};
function schermoIntero(si) {
  try {
    if (si && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    else if (!si && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch (e) { /* browser senza schermo intero */ }
}
function linkBlock(c) {
  if (state.linkEdit !== c.id) return "";
  // si correggono titolo e artista: il brano su Spotify si cerca di nuovo da solo (niente link da incollare)
  return `
    <form class="link-form" data-form="links" data-song="${c.id}">
      <label><span>Titolo</span>
        <input class="field" name="titolo" data-keep="ed-tit-${c.id}" value="${esc(c.titolo || "")}" maxlength="80" autocomplete="off" required></label>
      <label><span>Artista</span>
        <input class="field" name="artista" data-keep="ed-art-${c.id}" value="${esc(c.artista || "")}" maxlength="60" autocomplete="off"></label>
      <label class="chk-row"><input type="checkbox" name="nostro" data-keep="ed-nostro-${c.id}" ${isNostro(c) ? "checked" : ""}><span class="nt-box"></span>Pezzo nostro (non è su Spotify)</label>
      <div class="solo-cover">
      <p class="hint">Se correggi titolo o artista, il brano su Spotify si cerca di nuovo. Se il brano è sbagliato ma il testo è giusto, tocca «Cerca di nuovo».</p>
      </div>
      <div class="ed"><button type="submit" class="btn quiet solo-cover" name="cerca" value="1" title="Cerca di nuovo il brano su Spotify">Cerca di nuovo</button><span class="sp"></span><button type="button" class="btn quiet" data-action="link-cancel">Annulla</button><button class="btn fill" type="submit">Salva</button></div>
    </form>`;
}
// + in basso a destra; toccandolo il modulo si apre in un foglio a tutta altezza, con il pulsante sotto il pollice
function addSongBlock(where, label, cta) {
  if (!state.addOpen[where]) {
    return `<button class="fab" data-action="add-open" data-where="${where}" aria-label="${label}" title="${label}">${IC("piu")}</button>`;
  }
  return `
    <form class="foglio addform" data-form="add-song" data-stato="${where === "proposte" ? "proposta" : "scaletta"}">
      <div class="foglio-testa"><h2>${label}</h2><button type="button" class="x" data-action="add-chiudi" data-where="${where}" aria-label="Chiudi">${IC("x")}</button></div>
      <div class="foglio-corpo">
        <label class="campo"><span>Titolo</span><input class="field" name="titolo" data-keep="add-${where}-titolo" maxlength="80" autocomplete="off" autocapitalize="sentences" enterkeyhint="next" required></label>
        <label class="campo"><span>Artista</span><input class="field" name="artista" data-keep="add-${where}-artista" maxlength="60" autocomplete="off" autocapitalize="words" enterkeyhint="done"></label>
        ${state.fan ? "" : `<label class="chk-row"><input type="checkbox" name="nostro" data-keep="add-${where}-nostro"><span class="nt-box"></span>Pezzo nostro (non è su Spotify)</label>`}
      </div>
      <div class="foglio-barra"><span class="sp"></span><button class="btn fill" type="submit">${cta}</button></div>
    </form>`;
}

// ---------- proposte ----------
// commenti ai voti: una riga, obbligatoria per 👎 e facoltativa per 👍 (campo commenti: nome → testo)
const commentiDi = (c) => {
  const r = c.reazioni || {}, m = c.commenti || {};
  return Object.keys(m).filter(n => r[n] && String(m[n] || "").trim()).map(n => [n, String(m[n]).trim()]);
};
function commentoForm(c) {
  const cv = state.commentoVoto;
  if (!cv || cv.id !== c.id) return "";
  const giu = cv.voto === "down";
  const att = ((c.commenti || {})[state.user] || "");
  return `
    <form class="vcomm${giu ? " giu" : ""}" data-form="commento" data-id="${c.id}" data-voto="${cv.voto}">
      <input class="field" name="testo" data-keep="vc-${c.id}" value="${esc(att)}" maxlength="100" autocomplete="off" placeholder="${giu ? "Perché no? (obbligatorio)" : "Un commento? (facoltativo)"}"${giu ? " required" : ""}>
      <button type="button" class="x" data-action="commento-chiudi" data-id="${c.id}" aria-label="${giu ? "Annulla il voto" : "Chiudi"}">${IC("x")}</button>
      <button class="btn ${giu ? "fill" : ""}" type="submit">${giu ? `${IC("giu")}Vota` : "Salva"}</button>
    </form>`;
}
function renderProposte() {
  // in alto, evidenziate, quelle che chi usa l'app non ha ancora votato (dalla più recente);
  // sotto la classifica. Dopo un 👍 la proposta resta in alto finché è aperto il campo del commento.
  const tieni = (c) => state.commentoVoto && state.commentoVoto.tieni && state.commentoVoto.id === c.id;
  const daVotare = (c) => (state.user || state.fan) && (!mioVoto(c) || tieni(c));
  const tutte = proposte();
  const nuove = tutte.filter(daVotare).sort((a, b) => (b.ordine || 0) - (a.ordine || 0));
  const classifica = tutte.filter(c => !daVotare(c)).sort(perClassifica);
  const lista = nuove.concat(classifica);
  const card = (c, rango) => {
    const r = c.reazioni || {};
    const su = Object.keys(r).filter(n => r[n] === "up");
    const giu = Object.keys(r).filter(n => r[n] === "down");
    const fanSu = votiFanDi(c, "up").map(x => x.nome || "Fan"), fanGiu = votiFanDi(c, "down").map(x => x.nome || "Fan");
    const nSu = su.length + fanSu.length, nGiu = giu.length + fanGiu.length;
    const mia = mioVoto(c);
    const open = state.votersOpen.has(c.id);
    const com = commentiDi(c);
    // chi ha commentato compare con il suo commento, gli altri solo con la sigla
    const conCom = new Set(com.map(([n]) => n));
    const suSolo = su.filter(n => !conCom.has(n)), giuSolo = giu.filter(n => !conCom.has(n));
    const pollice = (v) => `<span class="vl ${v === "down" ? "giu" : "su"}" aria-label="${v === "down" ? "Non mi piace" : "Mi piace"}">${IC(v === "down" ? "giu" : "su")}</span>`;
    // sulla riga solo titolo e i due voti (si votano da lì); toccando la riga si aprono
    // ascolto, chi ha votato, commenti e le azioni (Modifica, Elimina, In scaletta)
    // i voti dei fan: una riga a parte con i nomi (i fan non hanno sigla)
    const nomiFan = (l) => `<span class="vf">${l.map(esc).join(", ")}</span>`;
    const voters = `
      <div class="voters">
        ${c.daFan ? `<span class="vda">Proposta da ${esc(c.propostaDa || "un fan")} <span class="etic-fan">fan</span></span>` : ""}
        ${suSolo.length ? `<span class="vg">${pollice("up")}${suSolo.map(iniTag).join("")}</span>` : ""}
        ${giuSolo.length ? `<span class="vg">${pollice("down")}${giuSolo.map(iniTag).join("")}</span>` : ""}
        ${fanSu.length || fanGiu.length ? `<span class="vg vg-fan"><span class="etic-fan">fan</span>${fanSu.length ? `${pollice("up")}${nomiFan(fanSu)}` : ""}${fanGiu.length ? `${pollice("down")}${nomiFan(fanGiu)}` : ""}</span>` : ""}
        ${!nSu && !nGiu ? `<span class="none">Nessun voto ancora.</span>` : ""}
        ${com.length ? `<div class="vcom-list">${com.map(([n, t]) => `<div class="vcom">${pollice(r[n])}${iniTag(n)}<span class="vcom-t">${esc(t)}</span></div>`).join("")}</div>` : ""}
      </div>`;
    // band e fan votano dalla riga; il voto dei fan passa dalla funzione (azione fan-voto)
    const azione = state.fan ? "fan-voto" : "react";
    const voti = `
        <button class="voto${mia === "up" ? " on up" : ""}" data-action="${azione}-up" data-id="${c.id}" aria-pressed="${mia === "up"}" aria-label="Mi piace, ${nSu}">${IC("su")}${nSu}</button>
        <button class="voto${mia === "down" ? " on down" : ""}" data-action="${azione}-down" data-id="${c.id}" aria-pressed="${mia === "down"}" aria-label="Non mi piace, ${nGiu}">${IC("giu")}${nGiu}</button>`;
    const dettagli = !(open || state.linkEdit === c.id) ? "" : `
      <div class="prop-dett">
        ${rigaPezzo(c)}
        ${voters}
        ${state.linkEdit === c.id ? linkBlock(c) : ""}
        ${state.fan ? "" : `
        <div class="prop-az">
          <button class="btn quiet" data-action="link-edit" data-id="${c.id}" aria-expanded="${state.linkEdit === c.id}">${IC("matita")}Modifica</button>
          <button class="btn quiet" data-action="del-song" data-id="${c.id}">${IC("cestino")}Elimina</button>
          <span class="sp"></span>
          <button class="btn" data-action="promote" data-id="${c.id}">${IC("sopra")}In scaletta</button>
        </div>`}
      </div>`;
    return `
    <article class="prop${daVotare(c) ? " da-votare" : ""}${dettagli ? " aperta" : ""}">
      <div class="prop-riga" data-action="voters" data-id="${c.id}" role="button" tabindex="0" aria-expanded="${!!dettagli}">
        <span class="num" aria-hidden="true">${rango || ""}</span>
        <div class="brano-testo">
          <h2 class="song-title">${esc(c.titolo)}${c.daFan ? ` <span class="etic-fan">fan</span>` : ""}</h2>
          <div class="song-artist">${esc(c.artista || "")}${com.length ? `<span class="ncom"> · ${com.length} ${com.length === 1 ? "commento" : "commenti"}</span>` : ""}</div>
        </div>
        <div class="prop-voti">${voti}</div>
      </div>
      ${commentoForm(c)}
      ${dettagli}
    </article>`;
  };
  const cards = (nuove.length ? `<h3 class="prop-sez amb">Da votare <small>${nuove.length}</small></h3>${nuove.map(c => card(c)).join("")}` : "") +
    (classifica.length ? `<h3 class="prop-sez">Classifica</h3>${classifica.map((c, i) => card(c, i + 1)).join("")}` : "");
  $("#view-proposte").innerHTML = plStrip("proposte") +
    (lista.length ? cards : `<p class="empty big">Nessuna proposta. Butta lì un pezzo da provare.</p>`) +
    addSongBlock("proposte", state.fan ? "Proponi una canzone" : "Proponi un pezzo", "Proponi");
}

// ---------- registrazioni ----------
function recRow(r, mode) {
  const song = state.canzoni.find(c => c.id === r.canzoneId);
  // sulla riga solo titolo, etichetta, data e durata; file, chi l'ha caricata e Elimina si aprono toccando il titolo
  const senza = song ? r.etichetta : "senza canzone";
  let titolo, sotto;
  if (mode === "song") { titolo = fmtGiorno(r.data); sotto = [r.etichetta]; }
  else if (mode === "pref") { titolo = song ? song.titolo : (r.etichetta || "Registrazione"); sotto = [fmtGiorno(r.data), senza]; }
  else { titolo = song ? song.titolo : (r.etichetta || "Registrazione"); sotto = [senza]; }
  sotto = sotto.filter(Boolean).map(esc);
  // la stessa registrazione può stare sia fra le preferite sia nel suo giorno: si apre solo dove la si tocca
  const aperta = !state.fan && state.recInfo === `${r.id}:${mode}`;
  // stellina a destra, grande: la band la accende e la spegne; i fan la vedono solo accesa
  const stella = state.fan
    ? (r.preferita ? `<span class="stella on" aria-label="Preferita">${IC("stella")}</span>` : "")
    : `<button class="stella${r.preferita ? " on" : ""}" data-action="pref" data-id="${r.id}" aria-label="${r.preferita ? "Togli dalle preferite" : "Segna come preferita"}" aria-pressed="${r.preferita ? "true" : "false"}">${IC("stella")}</button>`;
  const nome = state.fan
    ? `<span class="rec-name">${esc(titolo)}</span>`
    : `<span class="rec-name" data-action="rec-info" data-id="${r.id}" data-modo="${mode}" role="button" tabindex="0" aria-expanded="${aperta}">${esc(titolo)}</span>`;
  // commenti: «N commenti» sulla riga; toccandolo si aprono sotto (anche per i fan)
  const nCom = commentiReg(r.id).length;
  const comAperti = state.commentiReg === `${r.id}:${mode}`;
  const ncom = nCom ? `<button class="rec-ncmt" data-action="rec-commenti" data-id="${r.id}" data-modo="${mode}" aria-expanded="${comAperti}">${nCom} ${nCom === 1 ? "commento" : "commenti"}</button>` : "";
  const blocCom = comAperti ? `<div class="rec-cmts">${commentiRegHtml(r, mode)}</div>` : "";
  const dettagli = !aperta ? "" : `
      <div class="rec-det">
        <span class="rec-det-t"><span class="rec-file">${esc(r.nomeFile || "nome del file non salvato")}</span>${[r.caricatoDa ? `caricata da ${esc(r.caricatoDa)}` : "", esc(fmtMB(r.size))].filter(Boolean).join(" · ")}</span>
        <button class="btn quiet" data-action="del-rec" data-id="${r.id}">${IC("cestino")}Elimina</button>
      </div>`;
  return `
    <div class="rec${r.preferita ? " pref" : ""}${aperta ? " aperta" : ""}" data-rec="${r.id}">
      ${nome}
      <span class="rec-meta">${sotto.map(t => `<span>${t}</span>`).join("")}<span class="time" data-time="${r.id}">${fmtTime(r.durata)}</span>${ncom ? `<span>${ncom}</span>` : ""}</span>
      ${stella}
      <div class="player">
        <button class="play" data-action="play" data-id="${r.id}" aria-label="Riproduci">${IC("play")}</button>
        <div class="line" data-action="seek" data-id="${r.id}"><span><i data-prog="${r.id}"></i></span></div>
      </div>${dettagli}${blocCom}
    </div>`;
}
function renderAudio() {
  const gruppi = [];
  state.registrazioni.forEach(r => {
    const g = gruppi.find(x => x.data === r.data);
    g ? g.items.push(r) : gruppi.push({ data: r.data, items: [r] });
  });
  const pref = preferite();
  const blocco = pref.length ? `
    <section class="rec-group pref-group">
      <h2 class="rec-date"><span class="stella on" aria-hidden="true">${IC("stella")}</span>Preferite <small>${pref.length}</small>${pref.length > 1 ? `<button class="tutte" data-action="play-preferite" aria-label="Ascolta tutte le preferite di fila">${IC("play")}Tutte</button>` : ""}</h2>
      ${pref.map(r => recRow(r, "pref")).join("")}
    </section>` : "";
  const lista = blocco + gruppi.map(g => `
    <section class="rec-group">
      <h2 class="rec-date">${esc(fmtDataLunga(g.data))} <small>${g.items.length}</small>${g.items.length > 1 ? `<button class="tutte" data-action="play-giorno" data-data="${esc(g.data || "")}" aria-label="Ascolta tutte le registrazioni di questo giorno, di fila">${IC("play")}Tutte</button>` : ""}</h2>
      ${[...g.items].sort(perOrdineDiProva).map(r => recRow(r, "audio")).join("")}
    </section>`).join("");
  const righe = state.righeUpload || [];
  const n = righe.length;
  const daCaricare = righe.filter(r => !r.salta).length;
  const up = state.upload;
  // una riga per file: nome breve dal file, canzone (indovinata), etichetta; la casella esclude il file
  const righeHtml = righe.map((r, i) => `
    <div class="up-row${r.salta ? " salta" : ""}">
      <label class="chk-row up-chk" aria-label="Carica questo file"><input type="checkbox" data-row="${i}" data-campo="carica" ${r.salta ? "" : "checked"}><span class="nt-box"></span></label>
      <span class="up-file"><b>${esc(r.breve)}</b>${r.ora != null ? ` <small>${String(Math.floor(r.ora / 60)).padStart(2, "0")}:${String(r.ora % 60).padStart(2, "0")}</small>` : ""}</span>
      <select class="field up-song" data-row="${i}" data-campo="canzoneId" data-keep="up-song-${i}" aria-label="Canzone" ${r.salta ? "disabled" : ""}>
        <option value="">senza canzone</option>${[...scaletta(), ...proposte()].map(c =>
          `<option value="${c.id}" ${c.id === r.canzoneId ? "selected" : ""}>${esc(c.titolo)}${c.artista ? " – " + esc(c.artista) : ""}</option>`).join("")}
      </select>
      <input class="field up-label" data-row="${i}" data-campo="etichetta" data-keep="up-label-${i}" value="${esc(r.etichetta)}" placeholder="Etichetta" maxlength="60" autocomplete="off" aria-label="Etichetta" ${r.salta ? "disabled" : ""}>
    </div>`).join("");
  const ACCETTA = `accept="audio/*,.m4a,.mp3,.wav,.ogg,.aac" multiple`;
  // + in basso a destra: sceglie i file; con i file scelti (o durante il caricamento) le righe stanno in un foglio.
  // Sul computer resta anche una zona dove trascinare i file di una prova intera.
  const caricamento = state.fan ? "" : (n || up.active) ? `
    <form class="foglio upload con-righe" data-form="upload">
      <div class="foglio-testa"><h2>Carica registrazioni</h2>${up.active ? "" : `<button type="button" class="x" data-action="up-annulla" aria-label="Annulla">${IC("x")}</button>`}</div>
      <div class="foglio-corpo">
        ${n ? `
        <div class="up-testa">
          <label class="campo" style="margin:0"><span>Data della prova</span><input class="field" type="date" name="data" data-keep="up-date" value="${esc(dataDalleRighe(righe))}"></label>
          <label class="file-btn">${IC("piu")}<input type="file" ${ACCETTA}><span>Altri file</span></label>
        </div>
        <p class="up-hint">Pezzo e data sono ricavati dal nome dei file: controlla e correggi. Le righe senza pezzo si caricano con la loro etichetta.</p>
        <div class="up-rows">${righeHtml}</div>` : `<p class="up-hint">Non chiudere l'app finché il caricamento non è finito.</p>`}
      </div>
      <div class="foglio-barra">
        <div class="upload-progress${up.active ? "" : " hidden"}" id="up-prog">
          <div class="bar"><i style="width:${up.pct}%"></i></div><span class="upload-txt">${esc(up.txt)}</span>
        </div>
        ${up.active ? "" : `<span class="sp"></span>`}
        <button class="btn fill" type="submit" ${up.active || !daCaricare ? "disabled" : ""}>${up.active ? "Caricamento…" : daCaricare === 1 ? "Carica 1 file" : `Carica ${daCaricare} file`}</button>
      </div>
    </form>` : `
    <form class="upload upload-zona" data-form="upload">${IC("carica")}<span>Trascina qui i file di una prova, oppure tocca il +.</span></form>
    <label class="fab" title="Carica registrazioni" aria-label="Carica registrazioni"><input type="file" ${ACCETTA}>${IC("carica")}</label>`;
  $("#view-audio").innerHTML = `
    <div id="diretta-box"></div>
    ${state.registrazioni.length ? lista : `<p class="empty big">Nessuna registrazione${state.fan ? " per ora." : ". Carica l'audio delle prove con il pulsante in basso."}</p>`}
    ${caricamento}`;
  diretta.render();
}

// Riproduzione con due lettori che si danno il cambio: quello in uso suona, l'altro carica in anticipo
// la registrazione successiva della coda. Così il passaggio è quasi immediato e non dipende dalla rete
// (in macchina: gallerie, poca copertura). Con l'autoradio in Bluetooth un buco tra un brano e l'altro
// viene preso per una fermata e l'autoradio manda "pausa": per questo il passaggio deve essere rapido
// e una pausa arrivata dai comandi esterni subito dopo un cambio automatico non si esegue.
const lettori = [$("#player"), $("#player2")];
let player = lettori[0];
const altroLettore = () => (player === lettori[0] ? lettori[1] : lettori[0]);
const riproduzione = {
  vuole: false,        // chi ascolta vuole che suoni (play) o no (pausa, stop)
  cambio: 0,           // quando è avvenuto l'ultimo passaggio automatico al brano successivo
  pronto: null,        // id della registrazione caricata in anticipo nell'altro lettore
  prontoErrore: 0,     // quando è fallito l'ultimo caricamento in anticipo (si riprova dopo un po')
  srcCambiato: 0,      // quando l'app ha cambiato file al lettore (il cambio produce una "pausa" che non è di chi ascolta)
  riprendiDa: null,    // { url, pos }: dopo un errore di rete, il punto da cui ripartire
  errori: 0, timer: null,
  pos: 0, posUrl: null, // ultima posizione vista mentre suonava, e di quale file è (solo quello può ripartire da lì)
  ultimoT: -1, fermoDa: 0, // per il controllo periodico: ultima posizione vista e da quando non si muove
  ripartenze: 0,       // ripartenze automatiche dopo l'ultimo cambio di brano (al massimo poche)
  uscente: null,       // il lettore del brano precedente, tenuto finché il nuovo non suona (vedi metti)
  senzaPausa: false,   // passaggio anticipato: il brano precedente suona fino a quando parte il nuovo
  anticipoTimer: null
};
// ---------- diagnostica ----------
// Gli ultimi eventi della riproduzione (avvii, fine brano, pause e da dove vengono, errori, riprese)
// restano sul telefono: «Copia diagnostica» in fondo a Personale li mette negli appunti, da incollare
// a chi segue l'app quando la riproduzione di fila si ferma o salta un brano.
const DIAG_MAX = 120;
let diagVoci = [];
try { diagVoci = JSON.parse(localStorage.getItem("prove_diag") || "[]"); if (!Array.isArray(diagVoci)) diagVoci = []; } catch (e) { diagVoci = []; }
function diag(evento, dettagli) {
  const d = new Date();
  const ora = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
  const r = state.playId && state.registrazioni.find(x => x.id === state.playId);
  const t = isFinite(player.currentTime) ? Math.round(player.currentTime) : "-";
  const dove = r ? ` [${infoRegistrazione(r).titolo.slice(0, 22)} ${t}s${player === lettori[1] ? " L2" : " L1"}]` : "";
  diagVoci.push(`${ora} ${evento}${dove}${dettagli ? " · " + dettagli : ""}`);
  if (diagVoci.length > DIAG_MAX) diagVoci.splice(0, diagVoci.length - DIAG_MAX);
  try { localStorage.setItem("prove_diag", JSON.stringify(diagVoci)); } catch (e) { /* niente */ }
}
function testoDiagnostica() {
  const testa = `Il ritmo della sala prove · versione ${APP_VERSION} · ${IS_IOS ? "iPhone/iPad" : IS_ANDROID ? "Android" : "computer"} · ${navigator.onLine ? "online" : "offline"} · schermo ${document.hidden ? "spento/altra app" : "acceso"}`;
  return [testa, ...diagVoci].join("\n");
}
function caricaIn(el, url) {
  if (el === player) riproduzione.srcCambiato = Date.now();
  el.src = url;
}
function svuotaLettore(el) {
  el.pause();
  el.volume = 1;
  el.removeAttribute("src");
  try { el.load(); } catch (e) { /* niente */ }
}
// Sostegno in secondo piano. Con l'app non in primo piano (schermo spento, navigatore davanti, autoradio)
// Android lascia la rete a Chrome solo finché la pagina sta suonando: se al cambio di brano c'è un momento
// in cui non suona niente, il file nuovo non si scarica (errore immediato, "rete ok") e resta fermo finché
// non si riapre l'app. Per questo, mentre un brano si carica o si riprova, suona in loop un file di
// silenzio già in memoria (lo stesso trucco della diretta): la pagina resta "in riproduzione" e la rete c'è.
const sostegno = new Audio();
sostegno.loop = true;
sostegno.preload = "auto";
let sostegnoAttivo = false;
let sostegnoChiesto = false;
// il file va tenuto in memoria (blob): al momento di usarlo la rete potrebbe già non esserci
function preparaSostegno() {
  if (sostegnoChiesto) return;
  sostegnoChiesto = true;
  fetch("silenzio.wav").then(r => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
    .then(b => { sostegno.src = URL.createObjectURL(b); })
    .catch(() => { sostegno.src = "silenzio.wav"; });
}
function tieniSveglio() {
  if (!document.hidden || sostegnoAttivo) return;
  preparaSostegno();
  if (!sostegno.getAttribute("src")) return;
  sostegnoAttivo = true;
  diag("sostegno in secondo piano");
  const p = sostegno.play();
  if (p) p.catch(e => { sostegnoAttivo = false; diag("sostegno rifiutato", e && e.name); });
}
function lasciaSveglio() {
  if (!sostegnoAttivo && sostegno.paused) return;
  sostegnoAttivo = false;
  sostegno.pause();
}
// pausa voluta (tocco, autoradio, telefono): tace anche il brano precedente rimasto a volume basso
function zitto() {
  lasciaSveglio();
  const el = riproduzione.uscente;
  if (el && el !== player && !el.paused) el.pause();
}
function suona() {
  riproduzione.vuole = true;
  // finché il brano non suona davvero (vedi "playing") la pagina non deve restare in silenzio
  if (player.paused || player.readyState < 3 || player.error) tieniSveglio();
  statoSessione();
  return player.play().catch(e => {
    diag("avvio rifiutato", e && e.name);
    // in secondo piano il telefono può rifiutare: ci riprova il controllo periodico e il ritorno sull'app
    if (e && e.name === "NotAllowedError") return;
    if (e && e.name === "AbortError") return;
    // file non caricato (rete, o telefono che la nega in secondo piano): l'errore del lettore fa riprovare
    // da solo. Il messaggio arriva solo se i tentativi non bastano (vedi programmaRipresa).
    if (!state.playId) toast("Impossibile riprodurre questo file.");
  });
}
// play dopo un errore di rete: si ricarica dal punto in cui era, altrimenti si riprende normalmente
function riparti() {
  if (player.error || riproduzione.timer) { riproduzione.vuole = true; riprendi(); } else suona();
}
// Il cambio di brano non lascia mai il telefono senza un lettore attivo: per Android (schermo bloccato,
// notifiche, autoradio) un momento senza lettori è la fine della sessione, e il riquadro con i comandi
// sparisce per ricomparire un secondo dopo; toccato in quel momento chiede di sbloccare il telefono.
// Per questo la nuova registrazione va sempre nell'altro lettore, e quello del brano precedente resta
// (in pausa, o ancora in riproduzione nel passaggio anticipato) finché il nuovo non suona davvero.
function congedaUscente() {
  const el = riproduzione.uscente;
  riproduzione.uscente = null;
  if (el && el !== player) svuotaLettore(el);
}
function metti(r) {
  clearTimeout(riproduzione.anticipoTimer);
  riproduzione.anticipoTimer = null;
  const prima = player;
  const el = altroLettore();
  // l'altro lettore era ancora quello di un cambio precedente non finito: si riusa
  if (riproduzione.uscente === el) riproduzione.uscente = null;
  if (riproduzione.uscente) congedaUscente();
  if (riproduzione.pronto === r.id && el.getAttribute("src") === r.url && !el.error) {
    // la registrazione è già caricata nell'altro lettore: si scambiano
    player = el;
    try { player.currentTime = 0; } catch (e) { /* niente */ }
    diag("scambio lettori", "pronta in anticipo");
  } else {
    // non caricata in anticipo (scelta a mano, o precarico non riuscito): si carica nell'altro lettore
    el.preload = "auto";
    player = el;
    caricaIn(el, r.url);
    diag("carico", riproduzione.pronto === r.id ? "precarico non utilizzabile" : "non precaricata");
  }
  riproduzione.srcCambiato = Date.now();
  player.volume = 1;
  // il lettore di prima resta finché il nuovo non suona (evento "playing"); se il passaggio è a mano si
  // mette in pausa (la sua pausa non conta: non è più il lettore in uso). In secondo piano no: una pausa
  // toglierebbe la rete proprio mentre serve per il brano nuovo (vedi tieniSveglio). Lì il precedente
  // continua a volume basso, così si sente che il comando è arrivato, e si chiude quando il nuovo suona.
  if (prima.getAttribute("src")) {
    riproduzione.uscente = prima;
    if (document.hidden) {
      tieniSveglio();
      if (!riproduzione.senzaPausa && !prima.paused) prima.volume = 0.25;
    } else if (!riproduzione.senzaPausa && !prima.paused) prima.pause();
  }
  riproduzione.pronto = null;
  riproduzione.riprendiDa = null;
  // la posizione vista finora era del brano precedente: non deve diventare il punto di ripresa di questo
  riproduzione.pos = 0;
  riproduzione.posUrl = r.url;
  riproduzione.ultimoT = -1;
  riproduzione.fermoDa = Date.now();
  riproduzione.ripartenze = 0;
}
function playToggle(id, coda) {
  const r = state.registrazioni.find(x => x.id === id);
  if (!r) return;
  if (state.playId === id) {
    if (player.paused) { diag("play (tocco)"); riparti(); } else { diag("pausa (tocco)"); riproduzione.vuole = false; player.pause(); zitto(); }
    return;
  }
  if (coda) state.coda = coda;
  if (!state.coda || !state.coda.includes(id)) state.coda = [id];
  state.playId = id;
  preparaSostegno();
  annullaRipresa();
  metti(r);
  diag("avvio", `${posizioneInCoda() || "sola"}`);
  suona();
  comandiRegistrazioni();
  infoSchermoBloccato(r);
  syncPlayer();
}
// stop: si ferma, si torna all'inizio e la barra in basso si chiude
function fermaRiproduzione() {
  if (state.playId) diag("stop");
  riproduzione.vuole = false;
  annullaRipresa();
  clearTimeout(riproduzione.anticipoTimer);
  riproduzione.anticipoTimer = null;
  riproduzione.uscente = null;
  lasciaSveglio();
  player.pause();
  player.volume = 1;
  try { player.currentTime = 0; } catch (e) { /* file non ancora caricato */ }
  svuotaLettore(altroLettore());
  riproduzione.pronto = null;
  riproduzione.riprendiDa = null;
  riproduzione.pos = 0;
  riproduzione.posUrl = null;
  state.playId = null;
  state.coda = null;
  if (state.lettore) chiudiLettore();
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = null;
    try { navigator.mediaSession.playbackState = "none"; } catch (e) { /* niente */ }
  }
  syncPlayer();
}
// passa alla registrazione successiva (passo 1) o precedente (−1) della coda; false se non c'è
function vaiInCoda(passo, automatico = false) {
  const c = (state.coda || []).filter(id => state.registrazioni.some(r => r.id === id));
  const i = c.indexOf(state.playId);
  const j = i + passo;
  if (i < 0 || j < 0 || j >= c.length) return false;
  state.coda = c;
  if (automatico) riproduzione.cambio = Date.now();
  playToggle(c[j]);
  return true;
}
// la successiva della coda, da caricare in anticipo
function prossimaInCoda() {
  const c = (state.coda || []).filter(id => state.registrazioni.some(r => r.id === id));
  const i = c.indexOf(state.playId);
  return i >= 0 && i < c.length - 1 ? state.registrazioni.find(r => r.id === c[i + 1]) : null;
}
// si carica la successiva quando mancano due minuti alla fine (subito, per i brani brevi)
function preparaProssima() {
  const r = prossimaInCoda();
  // finché il lettore del brano precedente non è stato chiuso l'altro lettore è ancora occupato
  if (riproduzione.uscente) return;
  if (!r || riproduzione.pronto === r.id || Date.now() - riproduzione.prontoErrore < 20000) return;
  const dur = player.duration;
  if (!isFinite(dur) || dur - player.currentTime > 120) return;
  const el = altroLettore();
  el.preload = "auto";
  el.src = r.url;
  try { el.load(); } catch (e) { /* niente */ }
  riproduzione.pronto = r.id;
  diag("precarico", `prossima: ${infoRegistrazione(r).titolo.slice(0, 22)}`);
}
// Passaggio anticipato: se la successiva è già caricata, parte quando a questo brano mancano 0,3 s.
// Il brano che finisce suona finché il nuovo non è partito (poi si chiude): il telefono non vede mai
// una registrazione "finita" senza un'altra in corso, e il riquadro dello schermo bloccato non sparisce.
// Se qualcosa non torna (successiva non pronta, tempi sbagliati) resta il passaggio a fine brano.
const ANTICIPO = 0.3;
function controllaAnticipo() {
  clearTimeout(riproduzione.anticipoTimer);
  riproduzione.anticipoTimer = null;
  if (!state.playId || !riproduzione.vuole || player.paused || player.ended || riproduzione.uscente || riproduzione.timer) return;
  const r = prossimaInCoda();
  const el = altroLettore();
  if (!r || riproduzione.pronto !== r.id || el.getAttribute("src") !== r.url || el.error) return;
  const dur = player.duration;
  if (!isFinite(dur) || dur <= 0) return;
  const resta = (dur - player.currentTime) / (player.playbackRate || 1);
  if (resta > 3) return;
  if (resta > ANTICIPO) {
    // gli aggiornamenti della posizione arrivano ogni quarto di secondo circa: per il momento giusto un timer
    riproduzione.anticipoTimer = setTimeout(controllaAnticipo, Math.max(20, (resta - ANTICIPO) * 1000));
    return;
  }
  diag("passaggio anticipato", `${resta.toFixed(2)} s dalla fine`);
  riproduzione.senzaPausa = true;
  try { vaiInCoda(1, true); } finally { riproduzione.senzaPausa = false; }
}
// posizione nella coda, es. "2 di 7" (vuoto se si ascolta una registrazione sola)
function posizioneInCoda() {
  const c = (state.coda || []).filter(id => state.registrazioni.some(r => r.id === id));
  const i = c.indexOf(state.playId);
  return c.length > 1 && i >= 0 ? `${i + 1} di ${c.length}` : "";
}
function salta(sec) {
  if (!state.playId || !isFinite(player.duration)) return;
  player.currentTime = Math.max(0, Math.min(player.duration - 0.1, player.currentTime + sec));
  diag(`salto di ${sec > 0 ? "+" : ""}${sec} s`);
}
// ---------- ripresa dopo un errore di rete (galleria, campo che va e viene) ----------
// si ricarica la stessa registrazione dal punto in cui era, con attese crescenti (fino a circa 5 minuti)
const ATTESE_RIPRESA = [2, 4, 8, 15, 30, 30, 60, 60, 90];
function annullaRipresa() {
  clearTimeout(riproduzione.timer);
  riproduzione.timer = null;
  riproduzione.errori = 0;
}
function programmaRipresa(motivo) {
  if (!state.playId || !riproduzione.vuole || riproduzione.timer) return;
  if (riproduzione.errori >= ATTESE_RIPRESA.length) { diag("ripresa abbandonata", motivo); toast("Registrazione interrotta: niente rete."); return; }
  const attesa = ATTESE_RIPRESA[riproduzione.errori++] * 1000;
  diag("ripresa fra " + attesa / 1000 + " s", motivo);
  if (riproduzione.errori === 3) toast("La registrazione non si carica: riprovo…");
  riproduzione.timer = setTimeout(riprendi, attesa);
}
function riprendi() {
  clearTimeout(riproduzione.timer);
  riproduzione.timer = null;
  const r = state.registrazioni.find(x => x.id === state.playId);
  if (!r || !riproduzione.vuole) return;
  // il punto si applica quando il file è di nuovo caricato (vedi loadedmetadata), solo se è ancora lui:
  // la posizione vale solo se è stata vista su questo stesso file, mai quella del brano precedente
  const pos = riproduzione.posUrl === r.url ? riproduzione.pos : 0;
  if (!riproduzione.riprendiDa || riproduzione.riprendiDa.url !== r.url) riproduzione.riprendiDa = { url: r.url, pos };
  diag("ripresa", `da ${Math.round(riproduzione.riprendiDa.pos)} s`);
  tieniSveglio();
  caricaIn(player, r.url);
  suona();
}
window.addEventListener("online", () => { diag("rete tornata"); if (riproduzione.timer) riprendi(); });
// tornando sull'app: se doveva suonare e il telefono l'aveva bloccata, riparte
document.addEventListener("visibilitychange", () => {
  diag(document.visibilityState === "visible" ? "app in primo piano" : "app in secondo piano");
  if (document.visibilityState !== "visible") return;
  if (state.playId && riproduzione.vuole && riproduzione.timer) riprendi();
  else if (state.playId && riproduzione.vuole && player.paused && !player.error) suona();
  syncPlayer();
});
// Controllo periodico: copre quello che gli eventi non segnalano. Se dovrebbe suonare ma il lettore è in
// pausa (avvio rifiutato a schermo spento, pausa del sistema arrivata subito dopo un cambio di brano)
// riparte, poche volte per brano. Se il tempo non avanza da un po' senza errori (rete sparita negli ultimi
// secondi, fine brano mai segnalata) ricarica dal punto in cui era, o passa al brano dopo se era alla fine.
const FERMO_MS = 12000, MAX_RIPARTENZE = 3;
function controlloRiproduzione() {
  if (!state.playId || !riproduzione.vuole) zitto();
  if (!state.playId || !riproduzione.vuole || riproduzione.timer) return;
  const t = player.currentTime || 0;
  if (player.paused && !player.ended && !player.error) {
    if (riproduzione.ripartenze >= MAX_RIPARTENZE) return;
    riproduzione.ripartenze++;
    diag("ripartenza automatica", `${riproduzione.ripartenze} di ${MAX_RIPARTENZE}`);
    suona();
    return;
  }
  if (t !== riproduzione.ultimoT) { riproduzione.ultimoT = t; riproduzione.fermoDa = Date.now(); return; }
  // un file che sta ancora arrivando (nessun dato, posizione 0) ha più tempo: ricaricarlo lo farebbe ripartire da capo
  const limite = t === 0 && player.readyState < 2 ? FERMO_MS * 2.5 : FERMO_MS;
  if (player.paused || Date.now() - riproduzione.fermoDa < limite) return;
  riproduzione.fermoDa = Date.now();
  const dur = player.duration;
  if (isFinite(dur) && dur > 0 && dur - t < 1.5) {
    diag("fine brano non segnalata");
    if (!vaiInCoda(1, true)) fermaRiproduzione();
    return;
  }
  diag("fermo da " + Math.round(limite / 1000) + " s", `rete ${navigator.onLine ? "ok" : "assente"}, stato ${player.readyState}`);
  programmaRipresa("fermo");
}
setInterval(controlloRiproduzione, 4000);
// stato e posizione per lo schermo bloccato, le cuffie e l'autoradio (Bluetooth, Android Auto)
function statoSessione() {
  // senza una registrazione in corso la sessione non è delle registrazioni (può essere della diretta)
  if (!("mediaSession" in navigator) || !state.playId) return;
  const ms = navigator.mediaSession;
  // Lo stato mostrato sullo schermo bloccato deve essere quello vero. Prima l'app dichiarava "playing"
  // finché chi ascolta voleva sentire: se la riproduzione si fermava senza che l'app potesse intervenire
  // (telefono che sospende la pagina a schermo spento) restava il pulsante di pausa ma non suonava niente.
  // Quando un lettore suona davvero non si dichiara niente ("none"): Chrome guarda i lettori della
  // pagina e mostra "in riproduzione" finché ce n'è uno che suona, anche se la pagina è sospesa.
  try { ms.playbackState = player.paused ? "paused" : "none"; } catch (e) { /* niente */ }
  const dur = player.duration;
  if (state.playId && ms.setPositionState && isFinite(dur) && dur > 0) {
    try { ms.setPositionState({ duration: dur, playbackRate: player.playbackRate || 1, position: Math.min(player.currentTime || 0, dur) }); } catch (e) { /* niente */ }
  }
}
// titolo della registrazione: la canzone (o l'etichetta), sotto etichetta e data
function infoRegistrazione(r) {
  const song = state.canzoni.find(c => c.id === r.canzoneId);
  const titolo = song ? song.titolo : (r.etichetta || "Registrazione");
  const sotto = [song && r.etichetta ? r.etichetta : "", fmtGiorno(r.data)].filter(Boolean).join(" · ");
  return { titolo, sotto };
}
// comandi sullo schermo bloccato e nelle notifiche del telefono
function infoSchermoBloccato(r) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  const { titolo, sotto } = infoRegistrazione(r);
  const pos = posizioneInCoda();
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: titolo, artist: [sotto, pos].filter(Boolean).join(" · "), album: "Il ritmo della sala prove",
      artwork: [{ src: "icons/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" }]
    });
  } catch (e) { /* browser senza supporto */ }
}
// comandi delle registrazioni (la diretta mette i suoi mentre si ascolta, poi li rimette questi)
function comandiRegistrazioni() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const prova = (azione, fn) => { try { ms.setActionHandler(azione, fn); } catch (e) { /* azione non supportata */ } };
  prova("play", () => { diag("play (comando esterno)"); riparti(); });
  // una pausa che arriva dall'autoradio subito dopo un cambio automatico di brano non è di chi ascolta
  const appenaCambiato = () => Date.now() - riproduzione.cambio < 2500;
  prova("pause", () => { if (appenaCambiato()) { diag("pausa (comando esterno) ignorata", "subito dopo il cambio"); return; } diag("pausa (comando esterno)"); riproduzione.vuole = false; player.pause(); zitto(); statoSessione(); });
  prova("stop", () => { if (appenaCambiato()) { diag("stop (comando esterno) ignorato", "subito dopo il cambio"); return; } diag("stop (comando esterno)"); fermaRiproduzione(); });
  // niente −10/+10 s sullo schermo bloccato (restano nell'app): come su Spotify, precedente, play/pausa,
  // successivo e stop. Il pulsante "preferita" di Spotify non si può avere: le pagine web hanno solo le
  // azioni fisse della Media Session, niente pulsanti personalizzati.
  prova("seekbackward", null);
  prova("seekforward", null);
  prova("seekto", (d) => { if (isFinite(player.duration)) player.currentTime = d.seekTime; });
  // tasti avanti/indietro di brano (schermo bloccato, cuffie, volante dell'auto)
  const c = state.coda || [], i = c.indexOf(state.playId);
  prova("nexttrack", i >= 0 && i < c.length - 1 ? () => { diag("brano successivo (comando esterno)"); vaiInCoda(1); } : null);
  prova("previoustrack", () => {
    diag("brano precedente (comando esterno)");
    if (player.currentTime > 3 || !vaiInCoda(-1)) { try { player.currentTime = 0; } catch (e) { /* niente */ } }
  });
}
comandiRegistrazioni();
// barra "in riproduzione" sopra la barra delle sezioni: c'è finché una registrazione è caricata
// (anche in pausa); si chiude con lo stop o a fine brano
const ICO_INDIETRO = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.5 6v12L3 12zM21 6v12l-8.5-6z"/></svg>`;
const ICO_AVANTI = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.5 6v12L21 12zM3 6v12l8.5-6z"/></svg>`;
function renderMini() {
  const el = $("#mini");
  if (!el) return;
  const r = state.playId && state.registrazioni.find(x => x.id === state.playId);
  document.body.classList.toggle("con-mini", !!r);
  if (!r) { el.classList.add("hidden"); el.innerHTML = ""; el.dataset.id = ""; return; }
  const info = infoRegistrazione(r);
  const titolo = info.titolo;
  const sotto = [info.sotto, posizioneInCoda()].filter(Boolean).join(" · ");
  const chiave = `${r.id}|${titolo}|${sotto}`;
  if (el.dataset.id === chiave) return;
  el.dataset.id = chiave;
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="line mini-line" data-action="seek" data-id="${r.id}"><span><i data-prog="${r.id}"></i></span></div>
    <button class="mini-salta" data-action="mini-salta" data-sec="-10" aria-label="Indietro di 10 secondi">${ICO_INDIETRO}</button>
    <button class="play on mini-play" data-action="play" data-id="${r.id}" aria-label="Pausa">${IC("pausa")}</button>
    <button class="mini-salta" data-action="mini-salta" data-sec="10" aria-label="Avanti di 10 secondi">${ICO_AVANTI}</button>
    <button class="mini-txt" data-action="lt-apri" data-id="${r.id}" aria-label="Apri il lettore">
      <b>${esc(titolo)}</b><span class="mini-sub"><span class="mini-quando">${esc(sotto)}</span><span class="mini-time" data-time="${r.id}"></span></span>
    </button>
    <button class="mini-stop" data-action="mini-stop" aria-label="Ferma e chiudi">${IC("stop")}</button>`;
}
// ---------- lettore a schermo intero ----------
// Si apre toccando la barra in basso o facendo partire una registrazione dalla sua riga (o con «Tutte»).
// Si chiude con la freccia in alto a sinistra, con il gesto o il tasto indietro del telefono (una voce
// nella cronologia, come la pagina della canzone) o trascinandolo verso il basso.
// Copertina: l'illustrazione dell'icona dell'app (il piccione con le cuffie), con data e titolo.
const lettoreEl = $("#lettore");
// da dove parte la coda, per la riga in alto del lettore
function fonteDi(btn, id) {
  const r = state.registrazioni.find(x => x.id === id);
  if (btn && btn.closest(".pref-group")) return "Preferite";
  if (btn && btn.closest(".pagina") && r && r.canzoneId) {
    const c = state.canzoni.find(x => x.id === r.canzoneId);
    if (c) return c.titolo;
  }
  return r && r.data ? `Prova del ${fmtGiorno(r.data)}` : "Registrazioni";
}
// le registrazioni che vengono dopo quella in ascolto
function codaDopo() {
  const c = (state.coda || []).filter(id => state.registrazioni.some(r => r.id === id));
  const i = c.indexOf(state.playId);
  return i < 0 ? [] : c.slice(i + 1).map(id => state.registrazioni.find(r => r.id === id));
}
// task del pezzo in ascolto, dentro il lettore: si spuntano e se ne aggiungono senza lasciare l'ascolto
const firmaTask = (c) => c ? tasksOf(c.id).map(t => [t.id, t.titolo, t.fatto ? 1 : 0, fattiDi(t).join("+"), assegnati(t).join("+")].join(":")).join(",") + "|" + state.membri.map(m => m.nome).join(",") : "";
function ltTask(c) {
  const { ts, done, pronta } = statoTask(c);
  return `<section class="lt-task">
      <h3 class="fascia">Task${ts.length ? ` <small${pronta ? ` class="ok"` : ""}>${pronta ? "pronta" : `${done} di ${ts.length}`}</small>` : ""}</h3>
      ${ts.map(taskRow).join("")}
      ${formNuovoTask(c, "lt")}
    </section>`;
}
function renderLettore() {
  if (!lettoreEl || !state.lettore) return;
  const r = state.playId && state.registrazioni.find(x => x.id === state.playId);
  if (!r) return;
  const song = state.canzoni.find(c => c.id === r.canzoneId);
  const info = infoRegistrazione(r);
  const pos = posizioneInCoda();
  const dopo = codaDopo();
  const chiave = [r.id, info.titolo, info.sotto, pos, r.preferita ? 1 : 0, state.codaFonte, state.fan ? 1 : 0,
    dopo.map(x => x.id + ":" + (x.durata || 0)).join(","), firmaCommenti(r.id), firmaTask(song), state.ltTaskOpen].join("|");
  if (lettoreEl.dataset.chiave === chiave) return;
  lettoreEl.dataset.chiave = chiave;
  // il commento o il task che si sta scrivendo sopravvive al ridisegno (arriva un commento di un altro, un mi piace, un task spuntato)
  const scritti = [...lettoreEl.querySelectorAll("[data-keep]")].map(el => ({ k: el.dataset.keep, v: el.value, fuoco: document.activeElement === el }));
  const nCom = commentiReg(r.id).length;
  const sotto = [song && r.etichetta ? r.etichetta : (song ? "" : "senza canzone"), fmtGiorno(r.data)].filter(Boolean).join(" · ");
  const stella = state.fan
    ? (r.preferita ? `<span class="stella on lt-stella" aria-label="Preferita">${IC("stella")}</span>` : "")
    : `<button class="stella lt-stella${r.preferita ? " on" : ""}" data-action="pref" data-id="${r.id}" aria-label="${r.preferita ? "Togli dalle preferite" : "Segna come preferita"}" aria-pressed="${r.preferita ? "true" : "false"}">${IC("stella")}</button>`;
  const c = state.coda || [], i = c.indexOf(r.id);
  const paginaOk = song && !isGenerale(song) && song.stato !== "proposta";
  lettoreEl.innerHTML = `
    <div class="lt-testa">
      <button class="lt-icona" data-action="lt-chiudi" aria-label="Chiudi il lettore">${IC("chiudi-giu")}</button>
      <div class="lt-fonte"><small>In ascolto</small><b>${esc(state.codaFonte || "Registrazioni")}</b></div>
      <button class="lt-icona lt-ferma" data-action="mini-stop" aria-label="Ferma e chiudi">${IC("stop")}</button>
    </div>
    <div class="lt-corpo">
      <div class="lt-copertina">
        <span class="cop-img"><img src="icons/icon-512.png" alt=""></span>
        <span class="cop-testa"><span>${esc(fmtGiorno(r.data) || "")}</span><span>${esc(pos)}</span></span>
        <span class="cop-titolo">${esc(info.titolo)}</span>
      </div>
      <div class="lt-info">
        <div class="lt-nomi"><b>${esc(info.titolo)}</b><span>${esc(sotto)}</span></div>
        ${stella}
      </div>
      <div class="lt-barra" role="slider" aria-label="Posizione"><span><i data-prog="${r.id}"></i></span></div>
      <div class="lt-tempi"><span data-lt-ora>0:00</span><span data-lt-tot>${fmtTime(r.durata) || "–:––"}</span></div>
      <div class="lt-comandi">
        <button class="lt-btn lt-salta" data-action="mini-salta" data-sec="-10" aria-label="Indietro di 10 secondi">${IC("meno10")}</button>
        <button class="lt-btn" data-action="lt-prec" aria-label="Brano precedente">${IC("prec")}</button>
        <button class="play on lt-play" data-action="play" data-id="${r.id}" aria-label="Pausa">${IC(player.paused ? "play" : "pausa")}</button>
        <button class="lt-btn" data-action="lt-succ" aria-label="Brano successivo" ${i >= 0 && i < c.length - 1 ? "" : "disabled"}>${IC("succ")}</button>
        <button class="lt-btn lt-salta" data-action="mini-salta" data-sec="10" aria-label="Avanti di 10 secondi">${IC("piu10")}</button>
      </div>
      <div class="lt-vai">
        ${paginaOk ? `<button data-action="lt-canzone" data-id="${song.id}">Pagina del pezzo ${IC("freccia")}</button>` : ""}
        <button data-action="lt-audio" data-id="${r.id}">In Audio ${IC("freccia")}</button>
      </div>
    </div>
    ${paginaOk && !state.fan ? ltTask(song) : ""}
    <section class="lt-commenti">
      <h3 class="fascia">Commenti${nCom ? ` <small>${nCom}</small>` : ""}</h3>
      ${commentiRegHtml(r, "lt")}
    </section>
    ${dopo.length ? `<section class="lt-coda">
      <h3 class="fascia">Dopo <small>${dopo.length}</small></h3>
      ${dopo.map((x, k) => {
        const ix = infoRegistrazione(x);
        return `<button class="lt-riga" data-action="lt-coda" data-id="${x.id}">
          <span class="lt-riga-n">${i + k + 2}</span>
          <span class="lt-riga-t"><b>${esc(ix.titolo)}</b><small>${esc(ix.sotto)}</small></span>
          <span class="time">${fmtTime(x.durata)}</span>
        </button>`;
      }).join("")}
    </section>` : ""}`;
  scritti.forEach(scritto => {
    const nuovo = lettoreEl.querySelector(`[data-keep="${CSS.escape(scritto.k)}"]`);
    if (nuovo) { nuovo.value = scritto.v; if (scritto.fuoco) nuovo.focus(); }
  });
}
function apriLettore() {
  if (!lettoreEl || !state.playId || state.lettore) return;
  state.lettore = true;
  lettoreEl.dataset.chiave = "";
  lettoreEl.style.transform = "";
  lettoreEl.classList.remove("hidden", "via");
  lettoreEl.classList.add("entra");
  lettoreEl.scrollTop = 0;
  document.documentElement.classList.add("con-lettore");
  history.pushState({ lettore: true }, "");
  renderLettore();
  syncPlayer();
}
// daStoria: la chiusura arriva dal tasto indietro (la voce nella cronologia è già stata tolta)
function chiudiLettore(daStoria = false) {
  if (!state.lettore) return;
  if (!daStoria && history.state && history.state.lettore) { history.back(); return; }
  state.lettore = false;
  state.ltTrascina = false;
  state.ltTaskOpen = null;
  lettoreEl.classList.remove("entra");
  lettoreEl.style.transform = "";
  lettoreEl.classList.add("via");
  document.documentElement.classList.remove("con-lettore");
  setTimeout(() => {
    if (state.lettore) return;
    lettoreEl.classList.add("hidden");
    lettoreEl.classList.remove("via");
    lettoreEl.innerHTML = "";
    lettoreEl.dataset.chiave = "";
  }, 280);
  const dopo = state.dopoLettore;
  state.dopoLettore = null;
  if (dopo) dopo();
}
// si va alla registrazione nella sezione Audio
function vaiARegistrazione(id) {
  showTab("audio");
  const riga = document.querySelector(`#view-audio [data-rec="${CSS.escape(id)}"]`);
  if (riga) {
    riga.scrollIntoView({ block: "center" });
    riga.classList.add("evidenzia");
    setTimeout(() => riga.classList.remove("evidenzia"), 1600);
  }
}
if (lettoreEl) {
  // commenti alla registrazione in ascolto
  lettoreEl.addEventListener("submit", e => {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    if (form.dataset.form === "reg-commento") inviaCommentoReg(form);
    else if (form.dataset.form === "add-task") aggiungiTask(form);
  });
  lettoreEl.addEventListener("click", e => {
    window.__lastX = e.clientX;
    const btn = e.target.closest("[data-action]");
    if (btn && !btn.disabled) act(btn);
  });
  // la linea si tocca o si trascina per spostarsi nel brano
  lettoreEl.addEventListener("pointerdown", e => {
    const barra = e.target.closest(".lt-barra");
    const dur = player.duration;
    if (!barra || !isFinite(dur) || dur <= 0) return;
    e.preventDefault();
    try { barra.setPointerCapture(e.pointerId); } catch (err) { /* niente */ }
    state.ltTrascina = true;
    const fill = barra.querySelector("i"), ora = lettoreEl.querySelector("[data-lt-ora]");
    let f = 0;
    const muovi = (ev) => {
      const b = barra.getBoundingClientRect();
      f = Math.max(0, Math.min(1, (ev.clientX - b.left) / b.width));
      fill.style.width = `${f * 100}%`;
      if (ora) ora.textContent = fmtTime(f * dur) || "0:00";
    };
    const fine = (ev) => {
      barra.removeEventListener("pointermove", muovi);
      barra.removeEventListener("pointerup", fine);
      barra.removeEventListener("pointercancel", fine);
      state.ltTrascina = false;
      if (ev.type === "pointerup") {
        player.currentTime = Math.min(dur - 0.1, f * dur);
        diag("spostato con la linea (lettore)", `a ${Math.round(player.currentTime)} s su ${Math.round(dur)}`);
      }
      syncPlayer();
    };
    muovi(e);
    barra.addEventListener("pointermove", muovi);
    barra.addEventListener("pointerup", fine);
    barra.addEventListener("pointercancel", fine);
  });
  // trascinato verso il basso (dall'alto del lettore) si chiude, come su Spotify
  let y0 = null, dy = 0;
  lettoreEl.addEventListener("touchstart", e => {
    if (lettoreEl.scrollTop > 0 || e.touches.length !== 1 || e.target.closest(".lt-barra")) { y0 = null; return; }
    y0 = e.touches[0].clientY; dy = 0;
    lettoreEl.style.transition = "none";
  }, { passive: true });
  lettoreEl.addEventListener("touchmove", e => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (dy > 0 && lettoreEl.scrollTop <= 0) { e.preventDefault(); lettoreEl.style.transform = `translateY(${dy}px)`; }
    else if (dy < 0) { y0 = null; lettoreEl.style.transform = ""; lettoreEl.style.transition = ""; }
  }, { passive: false });
  const lascia = () => {
    if (y0 == null) return;
    y0 = null;
    lettoreEl.style.transition = "";
    if (dy > 110) chiudiLettore();
    else lettoreEl.style.transform = "";
  };
  lettoreEl.addEventListener("touchend", lascia);
  lettoreEl.addEventListener("touchcancel", lascia);
}
function syncPlayer() {
  // a schermo spento non serve ridisegnare: si aggiorna al ritorno
  if (document.hidden) return;
  renderMini();
  renderLettore();
  const cur = state.playId, playing = cur && !player.paused, dur = player.duration;
  document.querySelectorAll(".play").forEach(b => {
    const isCur = b.dataset.id === cur;
    b.classList.toggle("on", isCur);
    const p = isCur && playing;
    // l'icona si cambia solo quando cambia lo stato (timeupdate arriva più volte al secondo)
    if (b.dataset.stato !== (p ? "pausa" : "play")) { b.dataset.stato = p ? "pausa" : "play"; b.innerHTML = IC(p ? "pausa" : "play"); }
    b.setAttribute("aria-label", p ? "Pausa" : "Riproduci");
  });
  document.querySelectorAll(".brano[data-reg]").forEach(b => b.classList.toggle("in-ascolto", !!cur && b.dataset.reg === cur));
  document.querySelectorAll("[data-prog]").forEach(i => {
    if (state.ltTrascina && i.closest(".lt-barra")) return;
    i.style.width = (i.dataset.prog === cur && isFinite(dur) && dur > 0) ? `${player.currentTime / dur * 100}%` : "0%";
  });
  document.querySelectorAll("[data-time]").forEach(s => {
    const id = s.dataset.time;
    if (id === cur && isFinite(dur) && dur > 0) s.textContent = `${fmtTime(player.currentTime) || "0:00"} / ${fmtTime(dur)}`;
    else s.textContent = fmtTime(state.registrazioni.find(x => x.id === id)?.durata);
  });
  if (state.lettore && !state.ltTrascina) {
    const ora = lettoreEl.querySelector("[data-lt-ora]"), tot = lettoreEl.querySelector("[data-lt-tot]");
    if (ora) ora.textContent = fmtTime(player.currentTime) || "0:00";
    if (tot && isFinite(dur) && dur > 0) tot.textContent = fmtTime(dur);
  }
}
// gli eventi contano solo per il lettore in uso (l'altro sta solo caricando la successiva)
lettori.forEach(el => {
  const delPlayer = (fn) => (e) => { if (e.target === player) fn(e); };
  ["play", "pause", "timeupdate", "ended", "loadedmetadata"].forEach(ev => el.addEventListener(ev, delPlayer(syncPlayer)));
  el.addEventListener("timeupdate", delPlayer(() => {
    if (!player.paused) {
      riproduzione.pos = player.currentTime;
      riproduzione.posUrl = player.getAttribute("src");
      if (riproduzione.errori && player.currentTime > 0) riproduzione.errori = 0;
    }
    preparaProssima();
    controllaAnticipo();
  }));
  el.addEventListener("loadedmetadata", delPlayer(() => {
    const rd = riproduzione.riprendiDa;
    if (rd && player.getAttribute("src") === rd.url) {
      riproduzione.riprendiDa = null;
      // mai oltre la fine del file: un punto fuori dal brano lo farebbe finire subito (e saltare al successivo)
      const dur = player.duration;
      const ok = rd.pos > 0 && (!isFinite(dur) || rd.pos < dur - 1);
      try { if (ok) player.currentTime = rd.pos; } catch (e) { /* niente */ }
      if (rd.pos > 0 && !ok) diag("punto di ripresa scartato", `${Math.round(rd.pos)} s su ${Math.round(dur)} s`);
    }
    statoSessione(); preparaProssima();
  }));
  el.addEventListener("play", delPlayer(() => { riproduzione.vuole = true; statoSessione(); }));
  ["playing", "pause", "ended", "emptied"].forEach(ev => el.addEventListener(ev, delPlayer(statoSessione)));
  // il nuovo brano suona: ora si può chiudere il lettore del precedente
  el.addEventListener("playing", delPlayer(() => {
    const cambio = !!riproduzione.uscente;
    congedaUscente();
    lasciaSveglio();
    diag("suona", cambio ? "cambio senza buco" : "");
  }));
  el.addEventListener("waiting", delPlayer(() => diag("in attesa di dati", `stato ${player.readyState}`)));
  el.addEventListener("stalled", delPlayer(() => diag("rete ferma")));
  // pausa decisa dal telefono (cuffie staccate, telefonata): chi ascolta non vuole più che suoni.
  // A fine brano la pausa arriva insieme a "ended" e non conta.
  el.addEventListener("pause", delPlayer(() => {
    // non è di chi ascolta: fine brano, errore di rete, ripresa in corso, file appena cambiato dall'app
    if (!riproduzione.vuole || !player.paused || player.ended || player.error || riproduzione.timer) return;
    // nei 20 s dopo un cambio di file una pausa del sistema (perdita dell'audio, autoradio in Bluetooth)
    // non è di chi ascolta: resta la volontà di suonare e il controllo periodico fa ripartire
    if (Date.now() - riproduzione.srcCambiato < 20000) { diag("pausa (sistema) ignorata", "subito dopo il cambio"); return; }
    diag("pausa (sistema)");
    riproduzione.vuole = false;
    zitto();
    statoSessione();
  }));
  el.addEventListener("seeked", delPlayer(statoSessione));
  // a fine brano parte la successiva della coda; a fine coda la barra si chiude (come con lo stop)
  el.addEventListener("ended", delPlayer(() => { diag("fine brano"); if (!vaiInCoda(1, true)) fermaRiproduzione(); }));
  // errore di rete mentre si ascolta: si riprova dallo stesso punto
  el.addEventListener("error", (e) => {
    if (e.target === player) {
      diag("errore", `codice ${player.error && player.error.code}, rete ${navigator.onLine ? "ok" : "assente"}, ${document.hidden ? "secondo piano" : "primo piano"}${player.error && player.error.message ? ", " + String(player.error.message).slice(0, 60) : ""}`);
      if (state.playId && riproduzione.vuole) programmaRipresa("errore");
      return;
    }
    // fallito il caricamento in anticipo: al passaggio si caricherà normalmente
    if (riproduzione.pronto && el !== riproduzione.uscente && el.getAttribute("src")) { diag("precarico fallito"); riproduzione.pronto = null; riproduzione.prontoErrore = Date.now(); }
  });
  el.addEventListener("loadedmetadata", delPlayer(() => {
    const r = state.registrazioni.find(x => x.id === state.playId);
    if (r && !r.durata && isFinite(player.duration) && !state.fan) {
      updateDoc(doc(db, "registrazioni", r.id), { durata: Math.round(player.duration) }).catch(() => {});
    }
  }));
});

// ---------- caricamento di più file: cosa dice il nome del file ----------
// GarageBand esporta "<nome del progetto> - 27/10/26, 09.19.mp3": il nome del progetto è un nome breve
// della canzone (anche storpiato: "shut", "foxey") seguito a volte dal giorno della prova ("26ott26").
// Da qui si ricavano: il nome breve, il giorno della prova e l'ora dell'esportazione (per l'ordine).
const MESI_BREVI = { gen: 1, feb: 2, mar: 3, apr: 4, mag: 5, giu: 6, lug: 7, ago: 8, set: 9, ott: 10, nov: 11, dic: 12 };
function analizzaNomeFile(nome) {
  let s = String(nome || "").replace(/\.[a-z0-9]{2,5}$/i, "");
  let ora = null;
  const m = s.match(/\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s*(\d{1,2})[.:](\d{2})\s*$/);
  if (m) { ora = Number(m[4]) * 60 + Number(m[5]); s = s.slice(0, m.index); }
  let data = null;
  const d = s.match(/\b(\d{1,2})\s*(gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic)[a-z]*\.?\s*(\d{2}|\d{4})?\b/i);
  if (d) {
    const anno = d[3] ? (d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3])) : annoCorrente;
    data = `${anno}-${String(MESI_BREVI[d[2].toLowerCase()]).padStart(2, "0")}-${String(d[1]).padStart(2, "0")}`;
    s = s.slice(0, d.index) + s.slice(d.index + d[0].length);
  }
  const breve = s.replace(/[_\s]+/g, " ").replace(/\s*[-–,]+\s*$/, "").trim();
  return { breve: breve || String(nome || "").replace(/\.[a-z0-9]{2,5}$/i, ""), data, ora };
}
const senzaAccenti = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const parole = (s) => senzaAccenti(s).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
// Canzone per un nome breve: prima la memoria (una registrazione già caricata con lo stesso nome
// breve e una canzone: se Mattia l'ha abbinata una volta, le volte dopo è automatico), poi il testo
// (le parole del nome breve, senza numeri in coda, sono l'inizio delle parole del titolo, nell'ordine).
// Se più canzoni vanno bene allo stesso modo non si sceglie: meglio un menu vuoto che un abbinamento sbagliato.
function indovinaCanzone(breve) {
  const chiave = parole(breve).join(" ");
  if (!chiave) return "";
  const memoria = [...state.registrazioni]
    .sort((a, b) => msDi(b.creato) - msDi(a.creato))
    .find(r => r.canzoneId && r.nomeFile && parole(analizzaNomeFile(r.nomeFile).breve).join(" ") === chiave && state.canzoni.some(c => c.id === r.canzoneId));
  if (memoria) return memoria.canzoneId;
  const cerca = parole(breve.replace(/\d+$/, ""));
  if (!cerca.length) return "";
  let migliori = [], punteggio = 0;
  [...scaletta(), ...proposte()].forEach(c => {
    const tit = parole(c.titolo);
    let i = 0, p = 0;
    for (const w of cerca) {
      const j = tit.findIndex((t, k) => k >= i && t.startsWith(w));
      if (j < 0) { p = 0; break; }
      p += w.length === tit[j].length ? 2 : 1;
      i = j + 1;
    }
    if (!p) return;
    if (p > punteggio) { punteggio = p; migliori = [c]; }
    else if (p === punteggio) migliori.push(c);
  });
  return migliori.length === 1 ? migliori[0].id : "";
}
// Righe del modulo: una per file, nell'ordine di esportazione (l'ordine della prova)
function preparaRighe(files) {
  const righe = [...files].map((file, i) => ({ file, i, ...analizzaNomeFile(file.name), canzoneId: "", etichetta: "", salta: false }));
  righe.sort((a, b) => (a.ora ?? -1) - (b.ora ?? -1) || a.i - b.i);
  righe.forEach(r => { r.canzoneId = indovinaCanzone(r.breve); if (!r.canzoneId) r.etichetta = r.breve; });
  // lo stesso pezzo più volte nella stessa prova: "take 1", "take 2"…
  const perCanzone = {};
  righe.forEach(r => { if (r.canzoneId) (perCanzone[r.canzoneId] ||= []).push(r); });
  Object.values(perCanzone).forEach(l => { if (l.length > 1) l.forEach((r, n) => { r.etichetta = `take ${n + 1}`; }); });
  return righe;
}
// giorno della prova: quello scritto nel nome dei file (il più frequente), altrimenti oggi
function dataDalleRighe(righe) {
  const conta = {};
  righe.forEach(r => { if (r.data) conta[r.data] = (conta[r.data] || 0) + 1; });
  const [best] = Object.entries(conta).sort((a, b) => b[1] - a[1]);
  return best ? best[0] : oggi();
}
function impostaFile(files) {
  const audio = [...files].filter(f => /^audio\//.test(f.type) || /\.(m4a|mp3|wav|ogg|aac|aif|aiff|flac)$/i.test(f.name));
  state.pendingFiles = audio;
  state.righeUpload = preparaRighe(audio);
  render();
}

function durataFile(file) {
  return new Promise(resolve => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(isFinite(a.duration) ? Math.round(a.duration) : null);
    a.onerror = () => done(null);
    setTimeout(() => done(null), 5000);
    a.src = url;
  });
}
function uploadAudio(file, onProgress) {
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
  const path = `registrazioni/${Date.now()}-${safe}`;
  const r = storageRef(storage, path);
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(r, file, { contentType: file.type || "audio/mpeg" });
    task.on("state_changed",
      s => onProgress(Math.round(s.bytesTransferred / s.totalBytes * 100)),
      reject,
      async () => resolve({ url: await getDownloadURL(r), path }));
  });
}
function setUpload(patch) {
  Object.assign(state.upload, patch);
  const box = document.getElementById("up-prog");
  if (box) {
    box.classList.toggle("hidden", !state.upload.active);
    box.querySelector(".bar i").style.width = state.upload.pct + "%";
    box.querySelector(".upload-txt").textContent = state.upload.txt;
  }
}

// ---------- bacheca: post, commenti sotto ai post, mi piace ----------
// Documenti in "bacheca": post { nome, testo, band, creato, piace } e commenti con in più postId
// (quelli dei fan anche fanId, l'id del telefono, per le notifiche).
// I fan pubblicano passando dalla funzione "accesso" (che li gira anche nel gruppo Telegram);
// la band scrive direttamente e può togliere post e commenti. I "mi piace" (campo piace:
// chiave → true) li scrivono tutti direttamente: per i fan le regole permettono solo quel campo.
const msMsg = (m) => msDi(m.creato) || Date.now();
function quandoMsg(m) {
  const d = new Date(msMsg(m));
  const ora = d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
  if (new Date().toDateString() === d.toDateString()) return `oggi ${ora}`;
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "short", ...(d.getFullYear() !== annoCorrente ? { year: "numeric" } : {}) }) + ` ${ora}`;
}
const mioMsg = (m) => state.fan ? !m.band && m.nome === state.fanNome : m.band && m.nome === state.user;
// chi mette mi piace: la persona della band, o il telefono del fan (due fan con lo stesso nome restano distinti)
function chiavePiace() {
  if (!state.fan) return "b:" + (state.userId || state.user || "band");
  return "f:" + fanId();
}
const quantiPiace = (m) => Object.keys(m.piace || {}).length;
function segnaBachecaVista() {
  const ultimo = state.bacheca.reduce((t, m) => Math.max(t, msMsg(m)), 0);
  store.set("prove_bacheca_vista", String(Math.max(ultimo, Number(store.get("prove_bacheca_vista") || 0))));
  aggiornaPuntoBacheca();
}
// pallino sulla sezione: post o commenti di altri arrivati dopo l'ultima visita
function aggiornaPuntoBacheca() {
  const vista = Number(store.get("prove_bacheca_vista") || 0);
  const nuovi = state.tab !== "bacheca" && state.bacheca.some(m => msMsg(m) > vista && !mioMsg(m));
  document.querySelector('.tab[data-tab="bacheca"]')?.classList.toggle("nuovi", nuovi);
}
function chiMsg(m) {
  return m.band ? `${iniTag(m.nome)}<b>${esc(m.nome)}</b><span class="msg-band">band</span>` : `<b>${esc(m.nome || "Fan")}</b>`;
}
function bottonePiace(m, azione = "piace") {
  const n = quantiPiace(m), mio = !!(m.piace || {})[chiavePiace()];
  return `<button class="piace${mio ? " on" : ""}" data-action="${azione}" data-id="${m.id}" aria-pressed="${mio}" aria-label="Mi piace${n ? ", " + n : ""}">${IC("cuore")}${n ? n : ""}</button>`;
}

// ---------- commenti alle registrazioni (v43) ----------
// Collezione "commenti" { su: "registrazione", rifId, nome, band, fanId, testo, creato, piace }: generica,
// per poterla usare in futuro anche su proposte o pezzi. La band scrive e toglie direttamente;
// i fan scrivono passando dalla funzione "accesso"; i mi piace li scrivono tutti (per i fan le regole
// permettono solo quel campo). Si leggono e scrivono nel lettore a schermo intero e, toccando
// «N commenti» sulla riga, sotto la registrazione.
const commentiReg = (id) => state.commenti.filter(m => m.su === "registrazione" && m.rifId === id).sort((a, b) => msMsg(a) - msMsg(b));
function commentiRegHtml(r, dove) {
  const cs = commentiReg(r.id);
  const togli = (m) => state.fan ? "" : `<button class="del-mini" data-action="del-commento" data-id="${m.id}" aria-label="Togli il commento" title="Togli">${IC("x")}</button>`;
  const lista = cs.map(m => `
      <div class="cmt">
        <div class="cmt-riga"><span class="cmt-chi">${chiMsg(m)}</span><span class="msg-quando">${esc(quandoMsg(m))}</span>${togli(m)}</div>
        <div class="cmt-corpo"><span class="cmt-txt">${esc(m.testo)}</span>${bottonePiace(m, "piace-commento")}</div>
      </div>`).join("");
  const modulo = state.commentiNegati
    ? `<p class="rcmt-nota">${state.fan ? "I commenti non sono ancora pronti." : "I commenti si attivano quando le regole del database includono «commenti» (file firestore.rules del progetto, da incollare in Console Firebase → Firestore Database → Regole)."}</p>`
    : `<form class="cmt-form" data-form="reg-commento" data-rec="${r.id}">
        <input class="field" name="testo" data-keep="rcmt-${dove}-${r.id}" maxlength="300" placeholder="Scrivi un commento…" autocomplete="off" required>
        <button class="btn fill" type="submit">Invia</button>
      </form>`;
  return `<div class="rcmts${cs.length ? "" : " vuoti"}">${lista}${modulo}</div>`;
}
const firmaCommenti = (id) => commentiReg(id).map(m => `${m.id}:${quantiPiace(m)}:${(m.piace || {})[chiavePiace()] ? 1 : 0}`).join(",") + (state.commentiNegati ? "!" : "");
async function inviaCommentoReg(form) {
  const rid = form.dataset.rec;
  const campo = form.testo;
  const testo = String(campo.value || "").trim().slice(0, 300);
  if (!testo || !rid) return;
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    if (state.fan) await chiamaAccesso("commento", { rifId: rid, testo, fanId: fanId() });
    else {
      if (!state.user) { toast("Scegli prima il tuo nome."); return; }
      const ref = await addDoc(collection(db, "commenti"), { su: "registrazione", rifId: rid, nome: state.user, band: true, testo, piace: {}, creato: serverTimestamp() });
      notifica("commento", { id: ref.id });
    }
    campo.value = "";
    document.querySelectorAll(`[data-keep^="rcmt-"][data-keep$="-${CSS.escape(rid)}"]`).forEach(el => { el.value = ""; });
  } catch (ex) {
    toast(state.fan ? "Non pubblicato: " + ex.message : "Non pubblicato. Controlla la connessione e riprova.");
  } finally { btn.disabled = false; }
}
function renderBacheca() {
  const view = $("#view-bacheca");
  if (!view) return;
  if (state.bachecaNegata) {
    view.innerHTML = `<p class="empty big">${state.fan ? "La bacheca non è ancora pronta." : "La bacheca si attiva quando le regole del database includono «bacheca» (file firestore.rules del progetto, da incollare in Console Firebase → Firestore Database → Regole)."}</p>`;
    return;
  }
  if (state.tab === "bacheca" && state.ready.bacheca) segnaBachecaVista(); else aggiornaPuntoBacheca();
  const togli = (m, cosa) => state.fan ? "" : `<button class="del-mini" data-action="del-msg" data-id="${m.id}" aria-label="Togli ${cosa}" title="Togli">${IC("x")}</button>`;
  const posts = state.bacheca.filter(m => !m.postId);
  const commentiDi = (id) => state.bacheca.filter(m => m.postId === id).sort((a, b) => msMsg(a) - msMsg(b));
  const lista = posts.map(p => {
    const cs = commentiDi(p.id);
    const aperto = state.commentaPost === p.id;
    return `
      <article class="msg${p.band ? " band" : ""}" data-post="${p.id}">
        <div class="msg-head"><span class="msg-chi">${chiMsg(p)}</span><span class="msg-quando">${esc(quandoMsg(p))}</span>${togli(p, "il post e i suoi commenti")}</div>
        <p class="msg-txt">${esc(p.testo)}</p>
        <div class="msg-piede">${bottonePiace(p)}<button class="msg-commenta" data-action="commenta" data-id="${p.id}" aria-expanded="${aperto}">Commenta</button></div>
        ${cs.length || aperto ? `<div class="cmts">
          ${cs.map(c => `
            <div class="cmt">
              <div class="cmt-riga"><span class="cmt-chi">${chiMsg(c)}</span><span class="msg-quando">${esc(quandoMsg(c))}</span>${togli(c, "il commento")}</div>
              <div class="cmt-corpo"><span class="cmt-txt">${esc(c.testo)}</span>${bottonePiace(c)}</div>
            </div>`).join("")}
          ${aperto ? `
            <form class="cmt-form" data-form="bacheca-commento" data-post="${p.id}">
              <input class="field" name="testo" data-keep="cmt-${p.id}" maxlength="300" placeholder="Scrivi un commento…" autocomplete="off" required>
              <button class="btn fill" type="submit">Invia</button>
            </form>` : ""}
        </div>` : ""}
      </article>`;
  }).join("");
  view.innerHTML = `
    <form class="msg-form" data-form="bacheca">
      <textarea class="field" name="testo" data-keep="bacheca-testo" maxlength="500" rows="3" placeholder="${state.fan ? "Scrivi un post per la band: un commento, un pezzo da suonare, un'idea per l'app…" : "Scrivi un post…"}" required></textarea>
      <div class="msg-azioni"><span class="msg-come">${state.fan ? `come <b>${esc(state.fanNome || "Fan")}</b>` : state.user ? `come <b>${esc(state.user)}</b>` : ""}</span><button class="btn fill" type="submit">Pubblica</button></div>
    </form>
    ${lista || `<p class="empty big">Ancora nessun post.</p>`}`;
}

// ---------- cassa ----------
function parseImporto(s) {
  let t = String(s || "").replace(/[€\s]/g, "");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  const v = Number(t);
  return isFinite(v) ? Math.round(v * 100) : NaN;
}
function renderCassa() {
  const movs = [...state.movimenti].sort((a, b) =>
    (b.data || "").localeCompare(a.data || "") || ((b.creato?.seconds || 0) - (a.creato?.seconds || 0)));
  const versato = movs.filter(m => m.tipo === "versamento").reduce((s, m) => s + (m.importoCent || 0), 0);
  const speso = movs.filter(m => m.tipo !== "versamento").reduce((s, m) => s + (m.importoCent || 0), 0);
  const saldo = versato - speso;
  const rows = movs.map(m => {
    const entrata = m.tipo === "versamento";
    const open = state.movOpen === m.id;
    const quando = m.creato?.toDate ? m.creato.toDate().toLocaleDateString("it-IT", { day: "numeric", month: "short" }) : "";
    // data a colonna: giorno sopra, mese sotto (l'anno solo se non è quello in corso)
    const g = m.data ? parseIso(m.data) : null;
    const mese = g ? g.toLocaleDateString("it-IT", { month: "short" }).replace(".", "") + (g.getFullYear() !== annoCorrente ? ` ${String(g.getFullYear()).slice(2)}` : "") : "";
    return `
      <div class="mov" data-action="mov" data-id="${m.id}" role="button" tabindex="0" aria-expanded="${open}">
        <span class="d">${g ? `<b>${g.getDate()}</b>${esc(mese)}` : ""}</span>
        <span><span class="what">${esc(m.descrizione)}</span><span class="w">${esc(m.chi || "")}</span></span>
        <span class="amt${entrata ? " in" : ""}">${entrata ? "+" : "−"} ${NUM.format((m.importoCent || 0) / 100)}</span>
        ${open ? `<div class="mov-detail"><span>Registrato da ${esc(m.registratoDa || "—")}${quando ? ` il ${esc(quando)}` : ""}</span><span class="sp"></span>
          <button class="x" data-action="del-mov" data-id="${m.id}" aria-label="Elimina movimento" title="Elimina">${IC("cestino")}</button></div>` : ""}
      </div>`;
  }).join("");
  const spesa = state.tipoMov === "spesa";
  const chiOpts = state.membri.map(m =>
    `<option value="${esc(m.nome)}"${m.nome === state.user ? " selected" : ""}>${esc(m.nome)}</option>`).join("");
  // nuovo movimento: + in basso a destra, il modulo in un foglio con «Registra» sotto il pollice
  const modulo = !state.addOpen.cassa
    ? `<button class="fab" data-action="add-open" data-where="cassa" aria-label="Nuovo movimento" title="Nuovo movimento">${IC("piu")}</button>`
    : `
      <form class="foglio" data-form="mov">
        <div class="foglio-testa"><h2>Nuovo movimento</h2><button type="button" class="x" data-action="add-chiudi" data-where="cassa" aria-label="Chiudi">${IC("x")}</button></div>
        <div class="foglio-corpo">
          <div class="cassa-form">
            <div class="seg" role="group" aria-label="Tipo di movimento">
              <button type="button" class="${spesa ? "on" : ""}" data-action="tipo" data-tipo="spesa" aria-pressed="${spesa}">Spesa</button>
              <button type="button" class="${spesa ? "" : "on"}" data-action="tipo" data-tipo="versamento" aria-pressed="${!spesa}">Versamento</button>
            </div>
            <label class="campo wide"><span>Importo</span><input class="field importo" name="importo" data-keep="mov-imp" inputmode="decimal" placeholder="0,00 €" autocomplete="off" required></label>
            <label class="campo wide"><span>${spesa ? "Cosa è stato comprato" : "Per cosa"}</span><input class="field" name="descrizione" data-keep="mov-desc" placeholder="${spesa ? "es. corde, pelli, cavi" : "es. quota di ottobre"}" maxlength="80" autocomplete="off" required></label>
            <label class="campo"><span>${spesa ? "Chi ha comprato" : "Chi ha versato"}</span><select class="field" name="chi" data-keep="mov-chi">${chiOpts}</select></label>
            <label class="campo"><span>Data</span><input class="field" type="date" name="data" data-keep="mov-data" value="${oggi()}"></label>
          </div>
        </div>
        <div class="foglio-barra"><span class="sp"></span><button class="btn fill" type="submit">Registra ${spesa ? "spesa" : "versamento"}</button></div>
      </form>`;
  $("#view-cassa").innerHTML = `
      <div class="saldo">
        <span class="lbl">In cassa</span>
        <span class="tot">versato <b>${euro(versato)}</b><br>speso <b>${euro(speso)}</b></span>
        <span class="big${saldo < 0 ? " neg" : ""}">${euro(saldo)}</span>
      </div>
      ${movs.length ? rows : `<div class="mov-empty">Nessun movimento. Registra il primo con il +.</div>`}
      ${modulo}`;
}

// ---------- nomi nei dati: rinominare e unire ----------
// Voti, task, spese e registrazioni portano il nome della persona: rinominando,
// il nome va cambiato ovunque; un nome che non corrisponde più a nessuno è "orfano".
function nomiInUso() {
  const uso = new Map();
  const add = (n, k) => { if (!n) return; const o = uso.get(n) || { voti: 0, task: 0, altro: 0 }; o[k]++; uso.set(n, o); };
  state.tasks.forEach(t => { (t.assegnatari || []).forEach(n => add(n, "task")); add(t.fattoDa, "task"); (Array.isArray(t.fattiDa) ? t.fattiDa : []).forEach(n => add(n, "task")); });
  // le proposte dei fan portano il nome del fan, non di una persona della band
  state.canzoni.forEach(c => { Object.keys(c.reazioni || {}).forEach(n => add(n, "voti")); if (!c.daFan) add(c.propostaDa, "altro"); });
  state.registrazioni.forEach(r => add(r.caricatoDa, "altro"));
  state.movimenti.forEach(m => { add(m.chi, "altro"); add(m.registratoDa, "altro"); });
  return uso;
}
const ignorati = () => new Set(JSON.parse(store.get("prove_nomi_ignorati") || "[]"));
function nomiOrfani() {
  const noti = new Set(state.membri.map(m => m.nome)), ign = ignorati();
  return [...nomiInUso()].filter(([n]) => !noti.has(n) && !ign.has(n));
}
// prepara in un unico batch il passaggio di tutto ciò che è di "vecchio" a "nuovo"
function sostituisciNome(vecchio, nuovo) {
  const batch = writeBatch(db);
  let n = 0;
  state.tasks.forEach(t => {
    const ass = t.assegnatari || [], upd = {};
    if (ass.includes(vecchio)) upd.assegnatari = [...new Set(ass.map(x => x === vecchio ? nuovo : x))];
    if (t.fattoDa === vecchio) upd.fattoDa = nuovo;
    if (Array.isArray(t.fattiDa) && t.fattiDa.includes(vecchio)) upd.fattiDa = [...new Set(t.fattiDa.map(x => x === vecchio ? nuovo : x))];
    if (Object.keys(upd).length) { batch.update(doc(db, "tasks", t.id), upd); n++; }
  });
  state.canzoni.forEach(c => {
    const r = c.reazioni || {}, upd = {};
    if (Object.prototype.hasOwnProperty.call(r, vecchio)) {
      const nr = { ...r };
      const cm = { ...(c.commenti || {}) };
      if (Object.prototype.hasOwnProperty.call(cm, vecchio)) {
        if (!Object.prototype.hasOwnProperty.call(nr, nuovo)) cm[nuovo] = cm[vecchio];
        delete cm[vecchio];
        upd.commenti = cm;
      }
      if (!Object.prototype.hasOwnProperty.call(nr, nuovo)) nr[nuovo] = nr[vecchio]; // se ha votato con entrambi i nomi resta il voto dato col nome nuovo
      delete nr[vecchio];
      upd.reazioni = nr;
    }
    if (c.propostaDa === vecchio && !c.daFan) upd.propostaDa = nuovo;
    if (Object.keys(upd).length) { batch.update(doc(db, "canzoni", c.id), upd); n++; }
  });
  state.odg.forEach(o => {
    if (!(o.voci || []).some(v => v.da === vecchio)) return;
    batch.update(doc(db, "odg", o.id), { voci: o.voci.map(v => v.da === vecchio ? { ...v, da: nuovo } : v) }); n++;
  });
  state.registrazioni.forEach(r => { if (r.caricatoDa === vecchio) { batch.update(doc(db, "registrazioni", r.id), { caricatoDa: nuovo }); n++; } });
  state.movimenti.forEach(m => {
    const upd = {};
    if (m.chi === vecchio) upd.chi = nuovo;
    if (m.registratoDa === vecchio) upd.registratoDa = nuovo;
    if (Object.keys(upd).length) { batch.update(doc(db, "movimenti", m.id), upd); n++; }
  });
  return { batch, n };
}
function descriviUso(o) {
  const p = [];
  if (o.voti) p.push(`${o.voti} ${o.voti === 1 ? "voto" : "voti"}`);
  if (o.task) p.push(`${o.task} task`);
  if (o.altro) p.push(`${o.altro} ${o.altro === 1 ? "altro riferimento" : "altri riferimenti"}`);
  return p.join(", ");
}

// ---------- area personale ----------
function renderPersonale() {
  const view = $("#view-personale");
  if (!state.membri.length) { view.innerHTML = `<p class="empty big">Nessuno ancora.</p>`; return; }
  const meName = state.user;
  let nome = state.viewPerson && state.membri.some(m => m.nome === state.viewPerson) ? state.viewPerson : meName;
  if (!nome || !state.membri.some(m => m.nome === nome)) nome = state.membri[0].nome;
  const persona = state.membri.find(m => m.nome === nome);
  const mia = nome === meName;

  const whoBar = `<div class="who-bar"><span class="lbl">Pagina di</span>${state.membri.map(m => {
    const col = colorOf(m.nome);
    return `<button class="ini${LIGHT_BG.has(col) ? " light" : ""}${m.nome === nome ? " sel" : ""}" style="background:${col}" data-action="view-person" data-nome="${esc(m.nome)}" title="${esc(m.nome)}" aria-pressed="${m.nome === nome}">${esc(siglaOf(m.nome))}</button>`;
  }).join("")}</div>`;

  // i task di un pezzo tornato fra le proposte restano da parte e non si vedono finché non è di nuovo in scaletta
  const mine = state.tasks.filter(t => (t.assegnatari || []).includes(nome) && state.canzoni.some(c => c.id === t.canzoneId && c.stato !== "proposta"));
  const aperti = mine.filter(t => !parteFatta(t, nome));
  const daFare = aperti.map(t => {
    const song = state.canzoni.find(c => c.id === t.canzoneId);
    const gen = song && isGenerale(song);
    return `
      <div class="ptask">
        <button class="chk" data-action="check" data-id="${t.id}" data-nome="${esc(nome)}" aria-label="Segna fatto"></button>
        <span><span class="ptask-song${gen ? " gen" : ""}">${gen ? "Generale" : esc(song?.titolo || "—")}${multipla(t) ? (fattiDi(t).length ? ` · fatto da ${fattiDi(t).length} su ${assegnati(t).length}` : ` · con altri ${assegnati(t).length - 1}`) : ""}</span><span class="tt">${esc(t.titolo)}</span></span>
      </div>`;
  }).join("");

  const daVotare = mia ? proposte().filter(c => !(c.reazioni || {})[nome]) : [];
  const votiHtml = daVotare.map(c => `
    <div class="vrow">
      <span class="t"><b>${esc(c.titolo)}</b><span>${esc(c.artista || "")}</span></span>
      <button class="vote" data-action="react-up" data-id="${c.id}" aria-label="Mi piace">${IC("su")}</button>
      <button class="vote" data-action="react-down" data-id="${c.id}" aria-label="Non mi piace">${IC("giu")}</button>
    </div>${commentoForm(c)}`).join("");

  const stats = [`${aperti.length} ${aperti.length === 1 ? "task aperto" : "task aperti"}`]
    .concat(mia && daVotare.length ? [`${daVotare.length} da votare`] : []).join(" · ");
  state.ctxPersonale = stats;   // riga di contesto nella testata

  const orfani = mia ? nomiOrfani() : [];
  const opzioniPersone = state.membri.map(m => `<option value="${esc(m.nome)}">${esc(m.nome)}</option>`).join("");
  const orfaniHtml = !orfani.length ? "" : `
    <article class="card orfani">
      <h3 class="sec-title">Nomi da sistemare <small>${orfani.length}</small></h3>
      <p class="orfani-txt">Questi nomi compaiono nei dati ma non corrispondono più a nessuna persona: di solito è qualcuno che è stato rinominato. Scegli a chi appartengono.</p>
      ${orfani.map(([n, o]) => `
        <form class="orfano" data-form="unisci" data-vecchio="${esc(n)}">
          <div class="orfano-nome"><b>${esc(n)}</b><span>${descriviUso(o)}</span></div>
          <select class="field" name="nuovo" required aria-label="Persona a cui appartiene ${esc(n)}"><option value="">È…</option>${opzioniPersone}</select>
          <button class="btn fill" type="submit">Unisci</button>
          <button type="button" class="btn quiet" data-action="ignora-nome" data-nome="${esc(n)}">Lascia</button>
        </form>`).join("")}
    </article>`;

  const add = state.addOpen.personale
    ? `<form class="inline-form add-person" data-form="add-member" style="padding:6px 0"><input class="field" name="nome" data-keep="add-membro" placeholder="Nome" maxlength="30" autocomplete="off" required><button class="btn fill" type="submit">Aggiungi</button></form>`
    : `<button class="addline add-person" data-action="add-open" data-where="personale"><span class="plus">${IC("piu")}</span>Aggiungi una persona</button>`;

  // l'accesso dei fan si legge dalla funzione solo quando si apre Personale
  if (mia && state.tab === "personale" && !state.accesso && !state.accessoStato) setTimeout(caricaAccesso, 0);
  if (mia && state.tab === "personale" && !state.pushRiep && !state.pushRiepStato) setTimeout(caricaRiepilogoPush, 0);
  if (mia && state.tab === "personale" && !state.calConf && !state.calConfStato) setTimeout(caricaConfCalendario, 0);
  view.innerHTML = `
    ${whoBar}
    ${mia ? "" : `<p class="viewing">Stai guardando la pagina di ${esc(nome)}: spuntando qui segni la sua parte dei task.</p>`}
    ${orfaniHtml}
    ${state.renaming === persona.id ? `
    <form class="rename-form" data-form="rename" data-id="${persona.id}">
      <input class="field" name="nome" data-keep="rename-${persona.id}" value="${esc(nome)}" maxlength="30" autocomplete="off" required aria-label="Nuovo nome">
      <button type="button" class="btn quiet" data-action="rename-cancel">Annulla</button><button class="btn fill" type="submit">Salva</button>
    </form>
    <p class="rename-hint">Il nome cambia anche in voti, task, spese e registrazioni. La sigla si aggiorna da sola.</p>` : `
    <div class="me-head"><h2>${esc(nome)}</h2>
      <button class="btn quiet rename-btn" data-action="rename" data-id="${persona.id}">${IC("matita")}Rinomina</button></div>`}
    <article class="card">
      <h3 class="sec-title">Da fare <small>${aperti.length}</small></h3>
      ${aperti.length ? daFare : `<p class="empty">${mine.length ? "Tutto fatto ★" : "Nessun task assegnato."}</p>`}
    </article>
    ${generaleCard()}
    ${mia && daVotare.length ? `<article class="card"><h3 class="sec-title">Da votare <small>${daVotare.length}</small></h3>${votiHtml}</article>` : ""}
    ${mia ? daCantareCard() : ""}
    ${mia ? notificheCard() : ""}
    ${mia ? accessoCard() : ""}
    ${mia ? calendarioCard() : ""}
    ${mia ? spotifyCard() : ""}
    ${mia ? donaCard() : ""}
    ${add}
    <p class="app-ver">Versione ${APP_VERSION} · ${IS_IOS ? "iPhone/iPad" : IS_ANDROID ? "Android" : "computer"} · <button class="app-ver-btn" data-action="copia-diag">Copia diagnostica</button></p>`;
}

// ---------- Da cantare: pezzi fuori da scaletta e proposte, per lo Spartito e per Canta ----------
// Ognuno ha la sua lista (collezione "studio", con l'id della persona). Si aggiungono cercando su Songsterr
// (la ricerca passa dalla funzione "tab") o incollando il link di una tab; la tab si scarica da sola.
const mieiStudio = () => state.studio.filter(s => (s.membroId ? s.membroId === state.userId : s.membro === state.user));
function rigaStudio(s) {
  const titolo = s.titolo || "Pezzo da Songsterr";
  const gira = state.tabInCorso.has(s.id);
  const sotto = gira ? `<span class="prep">Scarico la tab…</span>`
    : `<span>${esc(s.artista || "")}${tabPronta(s) ? "" : `${s.artista ? " · " : ""}<em>tab da scaricare</em>`}</span>`;
  const destra = state.studioModifica
    ? `<button class="dc-togli" data-action="studio-togli" data-id="${s.id}" title="Togli dalla lista" aria-label="Togli ${esc(titolo)}">${IC("cestino")}</button>`
    : ["spartito", "canta"].map(m => `<button class="dc-btn" data-action="apri-spartito" data-id="${s.id}" data-modo="${m}" title="${m === "canta" ? "Canta" : "Spartito"}" aria-label="${m === "canta" ? "Canta" : "Spartito di"} ${esc(titolo)}"${gira ? " disabled" : ""}>${IC(m === "canta" ? "mic" : "nota")}</button>`).join("")
      // accordi (v65): la griglia apre la pagina degli accordi; senza, la stessa griglia tratteggiata con il + apre il foglio per incollarli
      + (haAccordi(s)
        ? `<button class="dc-btn" data-action="apri-accordi" data-id="${s.id}" title="Accordi" aria-label="Accordi di ${esc(titolo)}">${IC("accordi")}</button>`
        : `<button class="dc-btn dc-vuoto" data-action="accordi-foglio" data-id="${s.id}" title="Aggiungi gli accordi" aria-label="Aggiungi gli accordi di ${esc(titolo)}">${IC("accordi")}${IC("piu", "i dc-piu")}</button>`);
  return `<div class="dc-riga"><span class="t"><b>${esc(titolo)}</b>${sotto}</span>${destra}</div>`;
}
function daCantareCard() {
  const miei = mieiStudio();
  if (!miei.length) state.studioModifica = false;
  const corpo = state.studioNegato
    ? `<p class="empty">La lista non è ancora disponibile: riprova fra qualche minuto.</p>`
    : miei.length ? miei.map(rigaStudio).join("")
      : `<p class="empty">Pezzi fuori da scaletta e proposte, da provare con lo Spartito, con Canta o con gli accordi.</p>`;
  return `<article class="card da-cantare">
      <h3 class="sec-title">Da provare ${miei.length ? `<small>${miei.length}</small>` : ""}${miei.length ? `<button data-action="studio-modifica">${state.studioModifica ? "Fatto" : "Modifica"}</button>` : ""}</h3>
      ${corpo}
      ${state.studioNegato ? "" : `<button class="addline" data-action="cerca-apri"><span class="plus">${IC("piu")}</span>Aggiungi un pezzo</button>`}
    </article>`;
}
// il foglio di ricerca sta in un suo contenitore dentro main, fuori dalle pagine: render() non lo rifà,
// così mentre si scrive il campo non perde il fuoco e i risultati non tornano in cima
function cercaBox() {
  let b = document.getElementById("cerca-box");
  if (!b) { b = document.createElement("div"); b.id = "cerca-box"; document.querySelector("main").appendChild(b); }
  return b;
}
// modo "studio": «Aggiungi un pezzo» a Da cantare; modo "tab": «Tablatura» di un pezzo di scaletta o proposte (v51),
// con la tab in uso, la ricerca già fatta con titolo e artista (non per i pezzi nostri) e il caricamento di un file
function apriCerca(modo = "studio", id = null) {
  const c = modo === "tab" ? state.canzoni.find(x => x.id === id) : null;
  if (modo === "tab" && !c) return;
  const q0 = c && !isNostro(c) ? [c.titolo, c.artista].filter(Boolean).join(" ") : "";
  state.cerca = { modo, id, q: "", stato: "", errore: "", risultati: null };
  const campo = `<label class="cerca-campo">${IC("cerca")}<input class="field" name="q" data-keep="cerca-q" value="${esc(q0)}" placeholder="Titolo o artista" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Cerca su Songsterr"></label>
        <p class="cerca-aiuto">${modo === "tab" ? "Cerca su Songsterr, o incolla il link di una tab." : "Titolo, artista, o incolla il link di una tab di Songsterr."}</p>`;
  const carica = `<label class="tab-carica"><input type="file" accept=".gp,.gp3,.gp4,.gp5,.gpx,.gp7" data-file="tab-carica" hidden><span class="ic">${IC("carica")}</span><span class="tx"><b>Carica un file Guitar Pro</b><span>.gp, .gp5, .gpx… la tab di un pezzo nostro o una tua</span></span></label>`;
  const corpo = !c ? campo : tabInUso(c) + (isNostro(c) ? carica + campo : campo + carica);
  const sotto = c ? `<div class="foglio-sub">${esc(c.titolo)}${isNostro(c) ? " · pezzo nostro" : c.artista ? " · " + esc(c.artista) : ""}</div>` : "";
  cercaBox().innerHTML = `
    <form class="foglio cerca-foglio" data-form="cerca">
      <div class="foglio-testa"><div class="foglio-tit"><h2>${c ? "Tablatura" : "Aggiungi un pezzo"}</h2>${sotto}</div><button type="button" class="x" data-action="cerca-chiudi" aria-label="Chiudi">${IC("x")}</button></div>
      <div class="foglio-corpo"><div>
        ${corpo}
        <div id="cerca-ris" aria-live="polite"></div>
      </div></div>
    </form>`;
  history.pushState({ cerca: true }, "");   // il tasto indietro del telefono chiude il foglio
  // titolo e artista già scritti: si cerca subito (senza tastiera, così i risultati si vedono)
  if (q0) cercaPezzi(q0); else if (!c || !isNostro(c)) cercaBox().querySelector("input[name=q]").focus();
}
// la tab in uso, in cima al foglio «Tablatura»
function tabInUso(c) {
  if (!tabPronta(c)) return "";
  const t = c.tab, tr = Array.isArray(t.tracce) ? t.tracce : [];
  const n = `${tr.length} ${tr.length === 1 ? "traccia" : "tracce"}${tr.some(x => x.voce && x.testo) ? ", voce con il testo" : ""}`;
  const file = t.fonte === "file";
  const nome = file ? t.nome || "File Guitar Pro" : t.titolo || c.titolo;
  const sotto = file ? `File caricato${t.da ? ` da ${esc(t.da)}` : ""} · ${n}` : `${t.artista ? esc(t.artista) + " · " : ""}da Songsterr · ${n}`;
  const az = file ? "" : `<div class="az">${c.songsterrUrl ? `<a ${appLink(normalizzaSongsterr(c.songsterrUrl), "com.songsterr")} data-link>Apri su Songsterr</a>` : ""}<button type="button" data-action="tab-prepara" data-id="${c.id}">${IC("aggiorna")}Scarica di nuovo</button></div>`;
  return `<p class="foglio-et">In uso</p>
        <div class="tab-uso"><div class="t">${file ? IC("carica") : CLEF}<div><b>${esc(nome)}</b><span>${sotto}</span></div></div>${az}</div>
        <p class="foglio-et">Cambia</p>`;
}
// daStoria: la chiusura arriva dal tasto indietro (la voce nella cronologia è già stata tolta)
function chiudiCerca(daStoria = false) {
  if (!state.cerca) return;
  if (!daStoria && history.state && history.state.cerca) { history.back(); return; }
  state.cerca = null;
  clearTimeout(cercaTimer); cercaN++;
  cercaBox().innerHTML = "";
}
// dove sta già un risultato: fra i miei «Da cantare», in scaletta o fra le proposte ("" = da nessuna parte)
const chiaveTitolo = (t, a) => `${String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "")}|${String(a || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`;
function dovePezzo(r) {
  const id = r.songId;
  // foglio «Tablatura»: si segna solo la tab in uso (o quella del link salvato, se il file non c'è ancora)
  if (state.cerca && state.cerca.modo === "tab") {
    const c = state.canzoni.find(x => x.id === state.cerca.id);
    const uso = !c ? null : tabPronta(c) ? (c.tab.fonte === "file" ? null : c.tab.songId) : idSongsterr(c.songsterrUrl);
    return id && uso === id ? "uso" : "";
  }
  if (mieiStudio().some(s => (id && (s.songId === id || idSongsterr(s.songsterrUrl) === id)) || normalizzaSongsterr(s.songsterrUrl) === r.url)) return "studio";
  const k = r.titolo ? chiaveTitolo(r.titolo, r.artista) : null;
  const c = state.canzoni.find(c => !isGenerale(c) && ((id && ((c.tab && c.tab.songId === id) || idSongsterr(c.songsterrUrl) === id)) || (k && chiaveTitolo(c.titolo, c.artista) === k)));
  return c ? (c.stato === "proposta" ? "proposta" : "scaletta") : "";
}
function cercaRisultati() {
  const k = state.cerca;
  if (!k) return "";
  if (k.stato === "errore") return `<p class="cerca-stato">Ricerca non riuscita: ${esc(k.errore)}</p>`;
  if (!k.risultati || (!k.risultati.length && k.stato === "cerco")) return k.stato === "cerco" ? `<p class="cerca-stato">Cerco su Songsterr…</p>` : "";
  if (!k.risultati.length) return `<p class="cerca-stato">Nessun pezzo trovato su Songsterr.</p>`;
  const daLink = k.risultati.some(r => r.daLink);
  return k.risultati.map((r, i) => {
    const dove = dovePezzo(r);
    const fine = dove === "studio" ? `<span class="ris-agg fatto" title="Già fra i tuoi">${IC("check")}</span>`
      : dove === "uso" ? `<span class="ris-tag uso">in uso</span>`
        : dove ? `<span class="ris-tag">${dove === "proposta" ? "tra le proposte" : "in scaletta"}</span>`
          : `<span class="ris-agg">${IC("piu")}</span>`;
    return `<button type="button" class="ris" data-action="${k.modo === "tab" ? "tab-scegli" : "studio-aggiungi"}" data-i="${i}"${dove ? " disabled" : ""}>
        <span class="t"><b>${r.daLink ? "Tab da questo link" : esc(r.titolo)}</b><span>${r.daLink ? esc(r.url.replace(/^https:\/\/(www\.)?/, "")) : esc(r.artista)}</span></span>${fine}
      </button>`;
  }).join("") + (daLink ? "" : `<p class="cerca-fonte">Risultati da Songsterr</p>`);
}
function aggiornaRisultati() {
  const box = document.getElementById("cerca-ris");
  if (box) box.innerHTML = cercaRisultati();
}
let cercaTimer = null, cercaN = 0;
function programmaRicerca(q, subito = false) {
  clearTimeout(cercaTimer);
  cercaTimer = setTimeout(() => cercaPezzi(q), subito ? 0 : 450);
}
// ricerca su Songsterr direttamente dal telefono: stessi risultati e stesso formato della funzione `tab` (op cerca)
const slugTab = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/['’]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
function risultatiSongsterr(lista) {
  const visti = new Set();
  return lista.map(x => {
    const songId = Number(x.songId ?? x.id);
    const artista = typeof x.artist === "string" ? x.artist : (x.artist && (x.artist.name || x.artist.nameWithoutThePrefix)) || "";
    return { songId, titolo: String(x.title || "").trim(), artista: String(artista).trim(), player: x.hasPlayer !== false };
  }).filter(x => x.songId > 0 && x.titolo && x.player && !visti.has(x.songId) && visti.add(x.songId))
    .slice(0, 20).map(({ songId, titolo, artista }) => ({ songId, titolo, artista,
      url: `https://www.songsterr.com/a/wsa/${slugTab(`${artista} ${titolo}`) || "tab"}-tab-s${songId}` }));
}
async function cercaSongsterrDiretta(q) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`https://www.songsterr.com/api/songs?pattern=${encodeURIComponent(q.slice(0, 80))}&size=25`,
      { credentials: "omit", referrerPolicy: "no-referrer", signal: ctl.signal });
    if (!r.ok) throw new Error(`Songsterr ${r.status}`);
    const lista = await r.json();
    if (!Array.isArray(lista)) throw new Error("risposta di Songsterr non riconosciuta");
    return risultatiSongsterr(lista);
  } finally { clearTimeout(t); }
}
async function cercaPezzi(testo) {
  const k = state.cerca;
  if (!k) return;
  const q = String(testo || "").replace(/\s+/g, " ").trim();
  if (q === k.q && k.stato !== "errore" && k.risultati) return;
  k.q = q;
  const n = ++cercaN;
  // un link incollato: un solo risultato, si aggiunge così com'è (titolo e artista li mette la funzione)
  const link = normalizzaSongsterr(q);
  if (TAB_PAGINA_RE.test(link)) {
    k.stato = ""; k.risultati = [{ songId: idSongsterr(link), titolo: "", artista: "", url: link, daLink: true }];
    aggiornaRisultati(); return;
  }
  if (q.length < 2) { k.stato = ""; k.risultati = null; aggiornaRisultati(); return; }
  k.stato = "cerco"; aggiornaRisultati();
  try {
    // prima dal telefono (Songsterr rifiuta spesso le richieste del server dell'app), poi dalla funzione
    let ris = null;
    try { ris = await cercaSongsterrDiretta(q); }
    catch (e1) { console.warn("ricerca diretta su Songsterr", e1); }
    if (n !== cercaN || state.cerca !== k) return;
    if (!ris) {
      const j = await chiamaTabFn("cerca", { q });
      if (n !== cercaN || state.cerca !== k) return;
      ris = Array.isArray(j.risultati) ? j.risultati : [];
    }
    k.risultati = ris; k.stato = "";
  } catch (e) {
    if (n !== cercaN || state.cerca !== k) return;
    k.stato = "errore"; k.errore = e.message || String(e);
  }
  aggiornaRisultati();
}
async function aggiungiStudio(i) {
  const r = state.cerca && state.cerca.risultati && state.cerca.risultati[Number(i)];
  if (!r || dovePezzo(r)) return;
  if (!state.userId) { toast("Scegli prima il tuo nome."); return; }
  const ref = doc(collection(db, "studio"));
  // la riga compare subito con «Scarico la tab…»; la funzione legge il documento, quindi prima si scrive
  state.tabInCorso.add(ref.id);
  const ok = await scrivi(setDoc(ref, {
    titolo: r.titolo || "", artista: r.artista || "", songId: r.songId || null, songsterrUrl: r.url,
    membroId: state.userId, membro: state.user, creato: serverTimestamp()
  }).then(() => true));
  state.tabInCorso.delete(ref.id);
  aggiornaRisultati();
  if (ok) preparaTab(ref.id, "studio"); else render();
}
// foglio «Tablatura»: un risultato (o il link incollato) diventa il link della canzone e la tab si scarica
async function scegliTab(i) {
  const k = state.cerca;
  const r = k && k.modo === "tab" && k.risultati && k.risultati[Number(i)];
  if (!r) return;
  const id = k.id;
  chiudiCerca();
  const ok = await scrivi(updateDoc(doc(db, "canzoni", id), { songsterrUrl: r.url }).then(() => true));
  if (ok) preparaTab(id, "canzoni");
}
// un file Guitar Pro caricato a mano: lo legge e lo salva la funzione (op "carica")
const TAB_FILE_RE = /\.(gp|gp3|gp4|gp5|gpx|gp7)$/i;
async function caricaTab(id, f) {
  if (!f) return;
  if (!TAB_FILE_RE.test(f.name)) { toast("Serve un file Guitar Pro (.gp, .gp5, .gpx…)."); return; }
  if (f.size > 4 * 1024 * 1024) { toast("Il file è troppo grande (massimo 4 MB)."); return; }
  chiudiCerca();
  if (state.tabInCorso.has(id)) { toast("Sto già preparando la tab…"); return; }
  const nome = () => { const c = trovaPezzo(id); return c && c.titolo ? `«${c.titolo}»` : "del pezzo"; };
  state.tabInCorso.add(id);
  render();
  try {
    const dati = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(",")[1] || ""); fr.onerror = () => ko(fr.error); fr.readAsDataURL(f); });
    const j = await chiamaTabFn("carica", { canzoneId: id, raccolta: raccoltaDi(id), nome: f.name, dati, da: state.user || "" });
    state.tabInCorso.delete(id);
    const c = trovaPezzo(id); if (c) c.tab = j.tab;
    render();
    toast(`Tab di ${nome()} caricata.`);
  } catch (e) {
    state.tabInCorso.delete(id);
    render();
    toast(`Tab di ${nome()} non caricata: ${e.message || e}`);
  }
}
async function togliStudio(id) {
  const s = state.studio.find(x => x.id === id);
  if (!s || !await chiedi(`Togliere «${s.titolo || "questo pezzo"}» da Da provare?`)) return;
  const ok = await scrivi(deleteDoc(doc(db, "studio", id)).then(() => true));
  // il file della tab lo toglie la funzione (non serve aspettarla)
  if (ok) chiamaTabFn("togli", { canzoneId: id, raccolta: "studio" }).catch(e => console.warn("[studio] file non tolto", e));
}

// ---------- azioni ----------
// aggiunge una parte alla canzone (senza appunti) e apre subito il campo per scriverli
async function aggiungiParte(songId, key) {
  const c = state.canzoni.find(x => x.id === songId);
  if (!c || !key) return;
  state.partePicker = null; state.parteAltro = false;
  state.editSetup = { song: songId, key };
  if (typeof (c.setup || {})[key] !== "string") {
    await scrivi(updateDoc(doc(db, "canzoni", songId), new FieldPath("setup", key), ""));
  }
  render();
  document.querySelector(`[data-keep="${CSS.escape(`setup-${songId}-${key}`)}"]`)?.focus();
}
// azioni che scrivono nel database: ai fan non arrivano (e il database le rifiuterebbe comunque)
const SCRITTURE = new Set([
  "addtask-open", "parte-picker", "parte-altro", "parte-add", "parte-del", "pick", "check", "parte",
  "del-task", "del-song", "up", "down", "react-up", "react-down", "promote", "del-rec", "pref", "del-commento",
  "tipo", "setup-edit", "link-edit", "rename", "sp-collega", "sp-aggiorna", "del-mov", "dir-avvia", "dir-ferma",
  "accesso-apri", "accesso-disattiva", "accesso-invita", "accesso-vedi", "del-msg", "tab-prepara",
  "studio-modifica", "studio-togli", "studio-aggiungi", "cerca-apri", "tab-foglio", "tab-scegli",
  "accordi-foglio", "accordi-elimina", "cal-cambia", "cal-scollega",
  "prova-apri", "odg-togli", "odg-foglio", "odg-aggiungi"
]);
async function act(btn) {
  const { action, id } = btn.dataset;
  if (state.fan && SCRITTURE.has(action)) return;
  switch (action) {
    case "open-song":
      apriCanzone(id); break;
    case "close-song":
      if (history.state && history.state.canzone) history.back(); else chiudiCanzone();
      break;
    case "lt-task-open":
      state.ltTaskOpen = id;
      renderLettore();
      lettoreEl.querySelector(`[data-keep="task-lt-${CSS.escape(id)}"]`)?.focus();
      break;
    case "dona-togli":
      if (await chiedi("Togliere il link per le donazioni?")) await salvaDona("");
      break;
    case "addtask-open":
      state.addTaskOpen = id;
      render();
      document.querySelector(`[data-keep="task-${id}"]`)?.focus();
      break;
    case "parte-picker":
      state.partePicker = id; state.parteAltro = false; state.editSetup = null;
      render(); break;
    case "parte-picker-chiudi":
      state.partePicker = null; state.parteAltro = false;
      render(); break;
    case "parte-altro":
      state.parteAltro = true;
      render();
      document.querySelector(`[data-keep="parte-nuova-${id}"]`)?.focus();
      break;
    case "parte-add":
      await aggiungiParte(id, btn.dataset.key);
      break;
    case "parte-del": {
      const c = state.canzoni.find(x => x.id === id), k = btn.dataset.key;
      if (!c || !k) return;
      const testo = ((c.setup || {})[k] || "").trim();
      if (testo && !await chiedi(`Togliere ${nomeParte(k)} e i suoi appunti?`)) return;
      if (state.editSetup?.song === id && state.editSetup.key === k) state.editSetup = null;
      await scrivi(updateDoc(doc(db, "canzoni", id), new FieldPath("setup", k), deleteField()));
      render();
      break;
    }
    case "voters":
      state.votersOpen.has(id) ? state.votersOpen.delete(id) : state.votersOpen.add(id);
      render(); break;
    case "rec-info":
      state.recInfo = state.recInfo === `${id}:${btn.dataset.modo}` ? null : `${id}:${btn.dataset.modo}`;
      render(); break;
    case "pick": {
      const song = btn.dataset.song, nome = btn.dataset.nome;
      const set = state.drafts[song] || (state.drafts[song] = new Set());
      set.has(nome) ? set.delete(nome) : set.add(nome);
      const on = set.has(nome), col = colorOf(nome);
      btn.classList.toggle("on", on);
      btn.classList.toggle("light", on && LIGHT_BG.has(col));
      btn.style.background = on ? col : "";
      btn.setAttribute("aria-pressed", on);
      break;
    }
    case "check": {
      const t = state.tasks.find(x => x.id === id);
      if (!t) return;
      if (multipla(t)) {
        // dalla pagina personale: la parte di quella persona
        const chi = btn.dataset.nome || (assegnati(t).includes(state.user) ? state.user : null);
        if (chi) await segnaParte(t, chi);
        break;
      }
      const fatto = !t.fatto;
      await updateDoc(doc(db, "tasks", id), {
        fatto, fattoDa: fatto ? (state.user || "") : "", fattoIl: fatto ? serverTimestamp() : null
      }).catch(erroreScrittura);
      if (fatto) maybeCelebrate(t.canzoneId, t.id);
      break;
    }
    case "parte": {
      const t = state.tasks.find(x => x.id === id);
      if (t && btn.dataset.nome) await segnaParte(t, btn.dataset.nome);
      break;
    }
    case "del-task":
      if (await chiedi("Eliminare questo task?")) await deleteDoc(doc(db, "tasks", id)).catch(erroreScrittura);
      break;
    case "del-song": {
      const c = state.canzoni.find(x => x.id === id);
      if (!c || isGenerale(c)) return;
      const msg = c.stato === "proposta" ? `Eliminare la proposta "${c.titolo}"?` : `Eliminare "${c.titolo}" e i suoi task?`;
      if (!await chiedi(msg)) return;
      const batch = writeBatch(db);
      tasksOf(id).forEach(t => batch.delete(doc(db, "tasks", t.id)));
      recsOf(id).forEach(r => batch.update(doc(db, "registrazioni", r.id), { canzoneId: "" }));
      batch.delete(doc(db, "canzoni", id));
      const eraAperta = state.songPage === id;
      await batch.commit().catch(erroreScrittura);
      if (eraAperta) { if (history.state && history.state.canzone) history.back(); else chiudiCanzone(); }
      playlistDaAggiornare();
      break;
    }
    case "up": case "down": {
      const lista = scaletta();
      const i = lista.findIndex(c => c.id === id);
      const j = action === "up" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= lista.length) return;
      const a = lista[i], b = lista[j];
      const batch = writeBatch(db);
      batch.update(doc(db, "canzoni", a.id), { ordine: b.ordine });
      batch.update(doc(db, "canzoni", b.id), { ordine: a.ordine });
      await batch.commit().catch(erroreScrittura);
      playlistDaAggiornare();
      break;
    }
    case "react-up": case "react-down": {
      if (!state.user) { toast("Scegli prima il tuo nome."); return; }
      const c = state.canzoni.find(x => x.id === id);
      if (!c) return;
      const voto = action === "react-up" ? "up" : "down";
      const gia = (c.reazioni || {})[state.user] === voto;
      if (gia) {
        // stesso voto di nuovo: si toglie, insieme al commento
        state.commentoVoto = null;
        await salvaVoto(c, null, null);
      } else if (voto === "down") {
        // 👎: prima il perché, poi il voto
        state.commentoVoto = { id, voto: "down" };
        render();
        document.querySelector(`[data-keep="vc-${id}"]`)?.focus();
      } else {
        // 👍: il voto vale subito, il commento è facoltativo (dalla pagina personale niente commento).
        // Se non l'aveva ancora votata, resta in alto finché il campo del commento è aperto.
        const nuova = !(c.reazioni || {})[state.user];
        state.commentoVoto = btn.closest("#view-personale") ? null : { id, voto: "up", tieni: nuova };
        await salvaVoto(c, "up", null);
        document.querySelector(`[data-keep="vc-${id}"]`)?.focus();
      }
      break;
    }
    case "fan-voto-up": case "fan-voto-down": {
      // voto di un fan: lo scrive la funzione; intanto la riga mostra subito il voto nuovo
      const c = state.canzoni.find(x => x.id === id);
      if (!c || !state.fan) return;
      const voto = action === "fan-voto-up" ? "up" : "down";
      const nuovo = mioVoto(c) === voto ? null : voto;
      const eraNuova = !mioVoto(c);
      const dove = nuovo && eraNuova ? msgPosizione(id, nuovo) : "";
      const prima = c.votiFan;
      const k = fanId();
      c.votiFan = { ...(c.votiFan || {}) };
      if (nuovo) c.votiFan[k] = { voto: nuovo, nome: state.fanNome || "" }; else delete c.votiFan[k];
      render();
      try {
        await chiamaAccesso("voto", { canzoneId: id, voto: nuovo, fanId: k });
        if (nuovo) toast((nuovo === "up" ? "Voto 👍 salvato." : "Voto 👎 salvato.") + dove);
      } catch (e) {
        c.votiFan = prima; render();
        toast("Voto non salvato: " + e.message);
      }
      break;
    }
    case "commento-chiudi": {
      const cv = state.commentoVoto;
      state.commentoVoto = null;
      render();
      if (cv && cv.tieni) toast("Voto 👍 salvato." + msgPosizione(cv.id, "up"));
      break;
    }
    case "promote": {
      const c = state.canzoni.find(x => x.id === id);
      const maxOrd = scaletta().reduce((m, x) => Math.max(m, x.ordine || 0), 0);
      const fatto = await updateDoc(doc(db, "canzoni", id), { stato: "scaletta", ordine: maxOrd + 1 }).then(() => true, erroreScrittura);
      toast(`"${c?.titolo || "Pezzo"}" è in scaletta.`);
      playlistDaAggiornare();
      if (fatto) notifica("scaletta", { canzoneId: id });
      break;
    }
    case "demote": {
      // il contrario di "In scaletta": per i pezzi finiti in scaletta per sbaglio. Voti e commenti restano;
      // task e setup restano nel database e ricompaiono se il pezzo torna in scaletta. Nessuna notifica.
      const c = state.canzoni.find(x => x.id === id);
      if (!c || c.stato === "proposta") return;
      const nt = tasksOf(id).length;
      if (!await chiedi(`Rimettere "${c.titolo}" fra le proposte?${nt ? (nt === 1 ? " Il suo task resta da parte." : ` I suoi ${nt} task restano da parte.`) : ""}`)) return;
      const maxOrd = state.canzoni.reduce((m, x) => Math.max(m, x.ordine || 0), 0);
      const eraAperta = state.songPage === id;
      const fatto = await updateDoc(doc(db, "canzoni", id), { stato: "proposta", ordine: maxOrd + 1 }).then(() => true, erroreScrittura);
      if (!fatto) return;
      if (eraAperta) { if (history.state && history.state.canzone) history.back(); else chiudiCanzone(); }
      toast(`"${c.titolo}" è tornata fra le proposte.`);
      playlistDaAggiornare();
      break;
    }
    case "play": {
      if (state.playId === id || btn.closest("#mini") || btn.closest("#lettore")) { playToggle(id); break; }
      // una registrazione fatta partire dalla sua riga apre il lettore a schermo intero
      state.codaFonte = fonteDi(btn, id);
      playToggle(id, codaDi(btn, id));
      apriLettore();
      break;
    }
    case "play-pezzo": {
      // dalla riga della scaletta: la registrazione del pezzo e poi quelle dei pezzi che seguono
      const c = state.canzoni.find(x => x.id === id);
      const r = c && regDelPezzo(c);
      if (!r) break;
      // il pezzo già in ascolto apre il lettore a schermo intero; un altro parte e si resta nella lista
      if (state.playId === r.id) { apriLettore(); break; }
      if (state.playId) fermaRiproduzione();
      state.codaFonte = "Scaletta";
      playToggle(r.id, codaScaletta());
      break;
    }
    case "play-giorno": {
      const coda = codaGiorno(btn.dataset.data);
      if (coda.length) {
        if (state.playId) fermaRiproduzione();
        state.codaFonte = `Prova del ${fmtGiorno(btn.dataset.data)}`;
        playToggle(coda[0], coda);
        apriLettore();
      }
      break;
    }
    case "lt-apri": if (state.playId) apriLettore(); break;
    case "lt-chiudi": chiudiLettore(); break;
    case "lt-prec":
      if (player.currentTime > 3 || !vaiInCoda(-1)) { try { player.currentTime = 0; } catch (e) { /* niente */ } }
      break;
    case "lt-succ": vaiInCoda(1); break;
    case "lt-coda": if (id && id !== state.playId) playToggle(id); break;
    case "lt-canzone":
      state.dopoLettore = () => { if (state.tab !== "scaletta") showTab("scaletta"); apriCanzone(id); };
      chiudiLettore();
      break;
    case "lt-audio":
      state.dopoLettore = () => vaiARegistrazione(id);
      chiudiLettore();
      break;
    case "copia-diag": {
      // il registro della riproduzione, da incollare nel messaggio a chi segue l'app
      const testo = testoDiagnostica();
      try { await navigator.clipboard.writeText(testo); toast("Diagnostica copiata: incollala nel messaggio."); }
      catch (e) { prompt("Copia questo testo:", testo); }
      break;
    }
    case "play-preferite": {
      const coda = codaPreferite();
      if (coda.length) {
        if (state.playId) fermaRiproduzione();
        state.codaFonte = "Preferite";
        playToggle(coda[0], coda);
        apriLettore();
      }
      break;
    }
    case "pref": {
      // una sola preferita per pezzo: accendendone una, quella di prima dello stesso pezzo si spegne
      const r = state.registrazioni.find(x => x.id === id);
      if (!r) return;
      const on = !r.preferita;
      const spenta = { preferita: false, preferitaDa: deleteField(), preferitaIl: deleteField() };
      const batch = writeBatch(db);
      batch.update(doc(db, "registrazioni", id), on ? { preferita: true, preferitaDa: state.user || "", preferitaIl: serverTimestamp() } : spenta);
      const prima = on && r.canzoneId ? state.registrazioni.filter(x => x.id !== id && x.preferita && x.canzoneId === r.canzoneId) : [];
      prima.forEach(x => batch.update(doc(db, "registrazioni", x.id), spenta));
      const ok = await batch.commit().then(() => true, erroreScrittura);
      if (ok && prima.length) {
        const song = state.canzoni.find(c => c.id === r.canzoneId);
        toast(`Ora è la preferita di «${song ? song.titolo : "questo pezzo"}», al posto di quella del ${fmtGiorno(prima[0].data)}.`);
      }
      break;
    }
    case "mini-stop": fermaRiproduzione(); break;
    case "push-attiva": attivaNotifiche(); break;
    case "invito-chiudi": chiudiInvito(); break;
    case "novita-chiudi": chiudiNovitaFan(); break;
    case "nt-avanti": novitaTabPagina = 1; disegnaNovitaTab(); break;
    case "nt-indietro": novitaTabPagina = 0; disegnaNovitaTab(); break;
    case "nt-chiudi": chiudiNovitaTab(); break;
    case "novita-proposte": chiudiNovitaFan(); showTab("proposte"); break;
    case "invito-attiva": chiudiInvito(); attivaNotifiche(); break;
    case "push-disattiva": disattivaNotifiche(); break;
    case "push-evento": {
      const p = state.push;
      if (!p) return;
      const k = btn.dataset.key;
      const attuali = [...new Set([...p.eventi, ...nuoviDopo(p.eventiV)])];
      const eventi = attuali.includes(k) ? attuali.filter(x => x !== k) : [...attuali, k];
      salvaPush({ ...p, eventi, eventiV: EVENTI_PUSH_V });
      render();
      chiamaNotifiche("preferenze", { endpoint: p.endpoint, eventi })
        .catch(e => { if (/non trovata/.test(e.message)) riallineaNotifiche(); else toast("Scelta non salvata: controlla la connessione."); });
      break;
    }
    case "mini-salta": salta(Number(btn.dataset.sec) || 0); break;
    case "esci":
      // si esce e si ricarica: chi entra dopo (band o fan) riparte pulito
      if (state.playId) fermaRiproduzione();
      if (state.push) await disattivaNotifiche();
      store.del("prove_fan_nome");
      await signOut(auth).catch(() => {});
      location.reload();
      break;
    case "del-msg": {
      const m = state.bacheca.find(x => x.id === id);
      if (!m) return;
      const cs = m.postId ? [] : state.bacheca.filter(x => x.postId === id);
      const cosa = m.postId ? `il commento di ${m.nome || "un fan"}` : `il post di ${m.nome || "un fan"}${cs.length ? ` e ${cs.length === 1 ? "il suo commento" : `i suoi ${cs.length} commenti`}` : ""}`;
      if (!await chiedi(`Togliere ${cosa}?`)) return;
      const batch = writeBatch(db);
      cs.forEach(c => batch.delete(doc(db, "bacheca", c.id)));
      batch.delete(doc(db, "bacheca", id));
      await batch.commit().catch(erroreScrittura);
      break;
    }
    case "rec-commenti": {
      const k = `${id}:${btn.dataset.modo}`;
      state.commentiReg = state.commentiReg === k ? null : k;
      render();
      break;
    }
    case "piace-commento": {
      const m = state.commenti.find(x => x.id === id);
      if (!m) return;
      const k = chiavePiace();
      const gia = !!(m.piace || {})[k];
      await updateDoc(doc(db, "commenti", id), new FieldPath("piace", k), gia ? deleteField() : true).catch(erroreScrittura);
      break;
    }
    case "del-commento": {
      const m = state.commenti.find(x => x.id === id);
      if (!m || !await chiedi(`Togliere il commento di ${m.nome || "un fan"}?`)) return;
      await deleteDoc(doc(db, "commenti", id)).catch(erroreScrittura);
      break;
    }
    case "piace": {
      const m = state.bacheca.find(x => x.id === id);
      if (!m) return;
      const k = chiavePiace();
      const gia = !!(m.piace || {})[k];
      await updateDoc(doc(db, "bacheca", id), new FieldPath("piace", k), gia ? deleteField() : true).catch(erroreScrittura);
      break;
    }
    case "commenta":
      state.commentaPost = state.commentaPost === id ? null : id;
      render();
      if (state.commentaPost) document.querySelector(`[data-keep="cmt-${CSS.escape(id)}"]`)?.focus();
      break;
    case "fan-chiudi":
      state.fanMenu = false; state.fanCambia = false; renderFan(); break;
    case "fan-cambia":
      state.fanCambia = true; renderFan();
      $("#fan-box [data-keep='fan-nome']")?.select();
      break;
    case "fan-annulla":
      state.fanCambia = false; renderFan(); break;
    case "cal-chiudi":
      chiudiCalendario(); break;
    case "prova-apri":
      apriProva(id); break;
    case "prova-chiudi":
      if (history.state && history.state.prova) history.back(); else chiudiCalendario();
      break;
    case "odg-apri":
      state.odgAperto = state.odgAperto === id ? null : id;
      state.addTaskOpen = null; state.editAppunti = null;
      renderCalendario(); break;
    case "odg-togli": {
      const g = btn.dataset.giorno;
      salvaOdg(g, vociOdg(g).filter(x => x.id !== id));
      state.odgAperto = null;
      toast("Tolto dall'ODG.");
      break;
    }
    case "odg-foglio":
      state.odgFoglio = { giorno: btn.dataset.giorno, lista: "scaletta", scelti: new Set() };
      history.pushState({ calendario: true, prova: state.calProva, odgFoglio: true }, "");
      renderCalendario(); break;
    case "odg-foglio-chiudi":
      if (history.state && history.state.odgFoglio) history.back(); else { state.odgFoglio = null; renderCalendario(); }
      break;
    case "odg-lista":
      if (state.odgFoglio) { state.odgFoglio.lista = btn.dataset.lista; renderCalendario(); }
      break;
    case "odg-scegli": {
      const f = state.odgFoglio;
      if (!f) break;
      if (f.scelti.has(id)) f.scelti.delete(id); else f.scelti.add(id);
      renderCalendario(); break;
    }
    case "odg-aggiungi": {
      const f = state.odgFoglio;
      if (!f || !f.scelti.size) break;
      const ora = Date.now();
      // nell'ordine della scaletta (o della classifica delle proposte), in fondo all'ODG
      const ordine = [...scaletta(), ...proposte().sort(perClassifica)].map(c => c.id).filter(x => f.scelti.has(x));
      const nuove = ordine.map((cid, k) => ({ id: `${ora.toString(36)}${k}`, canzoneId: cid, da: state.user || "", daId: state.userId || "", quando: ora }));
      salvaOdg(f.giorno, [...vociOdg(f.giorno), ...nuove]);
      toast(nuove.length === 1 ? "Aggiunto all'ODG." : `${nuove.length} pezzi aggiunti all'ODG.`);
      if (history.state && history.state.odgFoglio) history.back(); else { state.odgFoglio = null; renderCalendario(); }
      break;
    }
    case "cal-cambia":
      state.calForm = true; render();
      document.querySelector('[data-keep="cal-url"]')?.focus();
      break;
    case "cal-annulla":
      state.calForm = false; render(); break;
    case "cal-riprova":
      state.calConfStato = ""; caricaConfCalendario(); break;
    case "cal-scollega": {
      if (!await chiedi("Scollegare il calendario? Le prove spariscono dall'app per tutti; il calendario Google resta com'è.")) return;
      try {
        await chiamaCalendario("togli");
        state.cal = { collegato: false, prove: [] }; salvaCacheCalendario();
        state.calConf = { collegato: false }; state.calForm = false;
        toast("Calendario scollegato.");
      } catch (e) { toast("Non scollegato: " + e.message); }
      render();
      break;
    }
    case "accesso-riprova":
      state.accessoStato = ""; caricaAccesso(); break;
    case "accesso-apri":
      state.accessoForm = true; render();
      document.querySelector('[data-keep="accesso-pw"]')?.focus();
      break;
    case "accesso-annulla":
      state.accessoForm = false; render(); break;
    case "accesso-vedi":
      state.accessoVedi = !state.accessoVedi; render(); break;
    case "accesso-invita": {
      const testo = invitoFan();
      try {
        if (navigator.share) { await navigator.share({ text: testo }); break; }
      } catch (e) { if (e && e.name === "AbortError") break; }
      try { await navigator.clipboard.writeText(testo); toast("Invito copiato: incollalo nel messaggio."); }
      catch (e) { state.accessoVedi = true; render(); toast("Non riesco a copiare: la password ora è visibile."); }
      break;
    }
    case "accesso-disattiva": {
      if (!await chiedi("Disattivare l'accesso dei fan? Chi è dentro esce entro un'ora e smette di ricevere notifiche.")) return;
      btn.disabled = true;
      try { state.accesso = await chiamaAccesso("disattiva"); state.accessoVedi = false; toast("Accesso dei fan disattivato."); }
      catch (e) { toast("Non disattivato: " + e.message); }
      render();
      break;
    }
    case "mini-vai": vaiARegistrazione(id); break;
    case "seek": {
      if (state.playId !== id) { state.codaFonte = fonteDi(btn, id); playToggle(id, codaDi(btn, id)); apriLettore(); break; }
      if (isFinite(player.duration)) {
        const r = btn.getBoundingClientRect();
        player.currentTime = Math.max(0, Math.min(1, (window.__lastX - r.left) / r.width)) * player.duration;
        diag("spostato con la linea (tocco)", `a ${Math.round(player.currentTime)} s su ${Math.round(player.duration)}`);
      }
      break;
    }
    case "up-annulla": state.pendingFiles = []; state.righeUpload = []; render(); break;
    case "del-rec": {
      const r = state.registrazioni.find(x => x.id === id);
      if (!r || !await chiedi(`Eliminare questa registrazione?${r.nomeFile ? "\n" + r.nomeFile : ""}`)) return;
      if (state.playId === id) fermaRiproduzione();
      try { if (r.path) await deleteObject(storageRef(storage, r.path)); } catch (e) { /* file già assente */ }
      // con la registrazione se ne vanno anche i suoi commenti
      const batch = writeBatch(db);
      commentiReg(id).forEach(m => batch.delete(doc(db, "commenti", m.id)));
      batch.delete(doc(db, "registrazioni", id));
      await batch.commit().catch(erroreScrittura);
      break;
    }
    case "add-open": {
      const w = btn.dataset.where;
      if (state.fan && w !== "proposte") return;   // i fan aggiungono solo proposte
      state.addOpen[w] = true;
      render();
      document.querySelector(w === "personale" ? '[data-keep="add-membro"]' : w === "cassa" ? '[data-keep="mov-imp"]' : `[data-keep="add-${w}-titolo"]`)?.focus();
      break;
    }
    case "add-chiudi":
      state.addOpen[btn.dataset.where] = false;
      render(); break;
    case "tipo":
      state.tipoMov = btn.dataset.tipo;
      render(); break;
    case "setup-edit":
      state.editSetup = { song: id, key: btn.dataset.key };
      state.partePicker = null; state.parteAltro = false;
      render();
      document.querySelector(`[data-keep="${CSS.escape(`setup-${id}-${btn.dataset.key}`)}"]`)?.focus();
      break;
    case "appunti-modifica":
      state.editAppunti = id;
      render();
      { const ta = document.querySelector(`[data-keep="appunti-${CSS.escape(id)}"]`); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
      break;
    case "appunti-annulla":
      state.editAppunti = null;
      render(); break;
    case "setup-cancel":
      state.editSetup = null;
      render(); break;
    case "link-edit":
      state.linkEdit = state.linkEdit === id ? null : id;
      render(); break;
    case "tab-prepara":
      if (state.cerca) chiudiCerca();
      preparaTab(id); break;
    case "tab-foglio":
      apriCerca("tab", id); break;
    case "apri-accordi":
      apriAccordi(id); break;
    case "acc-chiudi":
      chiudiAccordi(); break;
    case "ac-apri":
      apriAccordatore(); break;
    case "ac-chiudi":
      chiudiAccordatore(); break;
    case "ac-riprova":
      if (state.accorda) { state.accorda.stato = "avvio"; accordaOv.dataset.chiave = ""; renderAccordatore(); avviaMicAccorda(); }
      break;
    case "ac-corda": {
      const a = state.accorda; if (!a) break;
      const i = Number(btn.dataset.i);
      a.corda = a.corda === i ? null : i;
      accorda.storia = []; renderAccordatore(); break;
    }
    case "ac-la": cambiaAccorda("la", Number(btn.dataset.d)); break;
    case "ac-acc": cambiaAccorda("acc", btn.dataset.v); break;
    case "ac-str": cambiaAccorda("str", btn.dataset.v); break;
    case "acc-trasp": {
      const a = state.accordi; if (!a) break;
      const d = Number(btn.dataset.d);
      a.trasp = d === 0 ? 0 : Math.max(-11, Math.min(11, a.trasp + d));
      salvaTraspAccordi(a.id, a.trasp);
      renderAccordi(); break;
    }
    case "acc-size": {
      const a = state.accordi; if (!a) break;
      const i = Math.max(0, Math.min(ACC_SIZES.length - 1, ACC_SIZES.indexOf(a.size) + Number(btn.dataset.d)));
      a.size = ACC_SIZES[i]; store.set("prove_acc_size", String(a.size));
      renderAccordi(); break;
    }
    case "acc-scorri": {
      const a = state.accordi; if (!a) break;
      a.scorri = !a.scorri;
      if (a.scorri) avviaScorrimento(); else fermaScorrimento();
      renderAccordi(); break;
    }
    case "acc-vel": {
      const a = state.accordi; if (!a) break;
      a.vel = Math.max(6, Math.min(90, Math.round(a.vel * (Number(btn.dataset.d) > 0 ? 1.4 : 1 / 1.4))));
      store.set("prove_acc_vel", String(a.vel));
      renderAccordi(); break;
    }
    case "accordi-foglio":
      apriAccordiFoglio(id); break;
    case "accordi-chiudi":
      chiudiAccordiFoglio(); break;
    case "accordi-elimina":
      eliminaAccordi(id); break;
    case "tab-scegli":
      scegliTab(btn.dataset.i); break;
    case "studio-modifica":
      state.studioModifica = !state.studioModifica;
      render(); break;
    case "studio-togli":
      togliStudio(id); break;
    case "cerca-apri":
      apriCerca(); break;
    case "cerca-chiudi":
      chiudiCerca(); break;
    case "studio-aggiungi":
      aggiungiStudio(btn.dataset.i); break;
    case "apri-spartito":
      apriSpartito(id, btn.dataset.modo); break;
    case "link-cancel":
      state.linkEdit = null;
      render(); break;
    case "rename":
      state.renaming = id;
      render();
      document.querySelector(`[data-keep="rename-${id}"]`)?.select();
      break;
    case "rename-cancel":
      state.renaming = null;
      render(); break;
    case "sp-collega": {
      btn.disabled = true; btn.textContent = "Apro Spotify…";
      try {
        const { url } = await chiamaPlaylist("collega");
        location.href = url;
      } catch (e) {
        toast(e.message);
        btn.disabled = false; btn.textContent = playlistInfo()?.scaletta ? "Ricollega" : "Collega Spotify";
      }
      break;
    }
    case "sp-aggiorna": {
      btn.disabled = true; btn.textContent = "Aggiorno…";
      try {
        const r = await chiamaPlaylist("aggiorna", { forza: true });
        toast(r.collegato === false ? "Spotify non è collegato." : "Playlist aggiornate.");
      } catch (e) { toast("Playlist non aggiornate: " + e.message); }
      render();
      break;
    }
    case "ignora-nome": {
      const ign = ignorati(); ign.add(btn.dataset.nome);
      store.set("prove_nomi_ignorati", JSON.stringify([...ign]));
      render(); break;
    }
    case "view-person":
      state.viewPerson = btn.dataset.nome === state.user ? null : btn.dataset.nome;
      state.editSetup = null;
      render(); break;
    case "mov":
      state.movOpen = state.movOpen === id ? null : id;
      render(); break;
    case "del-mov": {
      const m = state.movimenti.find(x => x.id === id);
      if (!m || !await chiedi(`Eliminare "${m.descrizione}" (${euro(m.importoCent)})?`)) return;
      state.movOpen = null;
      await deleteDoc(doc(db, "movimenti", id)).catch(erroreScrittura);
      break;
    }
    default:
      if (action && action.startsWith("dir-")) diretta.azione(action);
  }
}
const mainEl = document.querySelector("main");
mainEl.addEventListener("click", e => {
  window.__lastX = e.clientX;
  if (e.target.closest("a[data-link]")) return;       // i link aprono Spotify/Songsterr
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  // un click su un bottone interno non deve aprire/chiudere la scheda
  act(btn);
});
// pannello del fan: nome, messaggio alla band, notifiche, esci
$("#fan-box")?.addEventListener("click", e => {
  if (e.target.id === "fan-box" && state.fanNome) { state.fanMenu = false; state.fanCambia = false; renderFan(); return; }
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
$("#fan-box")?.addEventListener("submit", async e => {
  const form = e.target.closest("form[data-form]");
  if (!form) return;
  e.preventDefault();
  if (form.dataset.form === "fan-nome") {
    const nome = form.nome.value.trim().replace(/\s+/g, " ").slice(0, 30);
    if (!nome) return;
    form.nome.value = "";
    salvaNomeFan(nome);
    return;
  }
});
$("#mini")?.addEventListener("click", e => {
  window.__lastX = e.clientX;
  const btn = e.target.closest("[data-action]");
  if (btn && !btn.disabled) act(btn);
});
mainEl.addEventListener("keydown", e => {
  // Esc chiude il foglio aperto
  if (e.key === "Escape") { const x = e.target.closest?.(".foglio")?.querySelector("[data-action$='-chiudi']"); if (x) act(x); return; }
  if (e.key !== "Enter" && e.key !== " ") return;
  const el = e.target;
  // nel modulo «Aggiungi / Proponi» il tasto Avanti della tastiera passa dal titolo all'artista
  if (e.key === "Enter" && el.matches?.('.addform input[name="titolo"]')) { e.preventDefault(); el.form.artista?.focus(); return; }
  if (el.matches?.('[role="button"][data-action]')) { e.preventDefault(); act(el); }
});
mainEl.addEventListener("input", e => {
  if (e.target.dataset && e.target.dataset.keep === "cerca-q") programmaRicerca(e.target.value);
});
mainEl.addEventListener("change", e => {
  if (e.target.dataset.change === "dir-ingresso") { diretta.cambiaIngresso(e.target.value); return; }
  if (e.target.dataset.file === "tab-carica") { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (state.cerca) caricaTab(state.cerca.id, f); return; }
  if (e.target.dataset.row != null) {
    const r = state.righeUpload[Number(e.target.dataset.row)];
    if (!r) return;
    if (e.target.dataset.campo === "carica") { r.salta = !e.target.checked; render(); }
    else r[e.target.dataset.campo] = e.target.value.trim();
    return;
  }
  if (e.target.type !== "file") return;
  // altri file scelti dopo i primi si aggiungono (lo stesso file una volta sola)
  const nuovi = [...e.target.files].filter(f => !state.pendingFiles.some(p => p.name === f.name && p.size === f.size));
  impostaFile([...state.pendingFiles, ...nuovi]);
});
// trascinare i file di una prova sul modulo
mainEl.addEventListener("dragover", e => {
  const box = e.target.closest?.("form.upload");
  if (!box) return;
  e.preventDefault(); box.classList.add("drag");
});
mainEl.addEventListener("dragleave", e => { e.target.closest?.("form.upload")?.classList.remove("drag"); });
mainEl.addEventListener("drop", e => {
  const box = e.target.closest?.("form.upload");
  if (!box) return;
  e.preventDefault(); box.classList.remove("drag");
  const nuovi = [...(e.dataTransfer?.files || [])].filter(f => !state.pendingFiles.some(p => p.name === f.name && p.size === f.size));
  if (nuovi.length) impostaFile([...state.pendingFiles, ...nuovi]);
});

async function aggiungiTask(form) {
  if (state.fan) return;
  const titolo = form.titolo.value.trim();
  if (!titolo) return;
  const song = form.dataset.song;
  const campo = form.titolo, chiave = campo.dataset.keep;
  const assegnatari = [...(state.drafts[song] || [])];
  campo.value = "";
  delete state.drafts[song];
  form.querySelectorAll("button.ini.on").forEach(b => { b.classList.remove("on", "light"); b.style.background = ""; });
  const ref = await scrivi(addDoc(collection(db, "tasks"), {
    canzoneId: song, titolo, assegnatari, fatto: false, fattoDa: "", creato: serverTimestamp()
  }), () => {
    const el = document.querySelector(`[data-keep="${CSS.escape(chiave)}"]`);
    if (el && !el.value) el.value = titolo;
  });
  if (ref && assegnatari.some(n => n !== state.user)) notifica("task", { taskId: ref.id });
}
mainEl.addEventListener("submit", async e => {
  const form = e.target.closest("form[data-form]");
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  // i fan scrivono solo in Bacheca, nelle proposte e nei commenti alle registrazioni
  // (passando dalla funzione, vedi functions/accesso.js)
  if (state.fan && !["bacheca", "bacheca-commento", "add-song", "reg-commento"].includes(kind)) return;

  if (kind === "reg-commento") { await inviaCommentoReg(form); return; }
  if (kind === "cerca") { programmaRicerca(form.q.value, true); form.q.blur(); return; }
  if (kind === "accordi") { await salvaAccordi(form); return; }

  if (kind === "bacheca" || kind === "bacheca-commento") {
    const campo = form.testo;
    const postId = kind === "bacheca-commento" ? form.dataset.post : null;
    const testo = campo.value.trim().slice(0, postId ? 300 : 500);
    if (!testo) return;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      // i fan passano dalla funzione, che manda anche la notifica; per la band la segnala l'app
      if (state.fan) await chiamaAccesso("messaggio", { testo, fanId: fanId(), ...(postId ? { postId } : {}) });
      else {
        if (!state.user) { toast("Scegli prima il tuo nome."); return; }
        const ref = await addDoc(collection(db, "bacheca"), { nome: state.user, testo, band: true, creato: serverTimestamp(), ...(postId ? { postId } : {}) });
        notifica("bacheca", { id: ref.id });
      }
      campo.value = "";
      document.querySelectorAll(`main [data-keep="${postId ? "cmt-" + postId : "bacheca-testo"}"]`).forEach(el => { el.value = ""; });
      if (postId) { state.commentaPost = null; render(); }
      segnaBachecaVista();
    } catch (ex) {
      toast(state.fan ? "Non pubblicato: " + ex.message : "Non pubblicato. Controlla la connessione e riprova.");
    } finally { btn.disabled = false; }
    return;
  }

  if (kind === "calendario") {
    const url = form.url.value.trim();
    if (!url) return;
    state.calOcc = true; render();
    try {
      const j = await chiamaCalendario("imposta", { url });
      state.cal = { collegato: true, nome: j.nome || "", prove: j.prove || [], letto: Date.now() };
      state.calLetto = Date.now(); salvaCacheCalendario();
      state.calForm = false; state.calConf = null; state.calConfStato = "";
      document.querySelectorAll('main [data-keep="cal-url"]').forEach(el => { el.value = ""; });
      toast(`Calendario collegato: ${plurale((j.prove || []).length, "appuntamento", "appuntamenti")} nei prossimi 6 mesi.`);
    } catch (ex) {
      toast("Non collegato: " + ex.message);
    } finally {
      state.calOcc = false; render();
    }
    return;
  }

  if (kind === "dona") { await salvaDona(form.url.value); return; }
  if (kind === "accesso") {
    const pw = form.password.value.trim();
    if (pw.length < 6) { toast("Almeno 6 caratteri."); return; }
    state.accessoOcc = true; render();
    try {
      if (await eLaPasswordDellaBand(pw)) { toast("È la password della band: scegline un'altra per i fan."); return; }
      const prima = state.accesso && state.accesso.attivo;
      state.accesso = await chiamaAccesso("imposta", { password: pw });
      state.accessoForm = false; state.accessoVedi = true;
      document.querySelectorAll('main [data-keep="accesso-pw"]').forEach(el => { el.value = ""; });
      toast(prima ? "Password dei fan cambiata." : "Accesso dei fan attivo.");
    } catch (ex) {
      toast("Non salvata: " + ex.message);
    } finally {
      state.accessoOcc = false; render();
    }
    return;
  }

  if (kind === "add-song" && state.fan) {
    // proposta di un fan: la scrive la funzione (controlla i doppioni e le 3 a settimana)
    const titolo = form.titolo.value.trim(), artista = form.artista.value.trim();
    if (!titolo) return;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const j = await chiamaAccesso("proposta", { titolo, artista, fanId: fanId() });
      if (j.gia) {
        // c'è già: niente doppione, si mostra quella che c'è
        state.addOpen.proposte = false;
        if (j.gia.stato === "proposta") { state.votersOpen.add(j.gia.id); render(); toast(`«${j.gia.titolo}» è già fra le proposte: votala.`); setTimeout(() => document.querySelector(`[data-action="voters"][data-id="${CSS.escape(j.gia.id)}"]`)?.scrollIntoView({ block: "center" }), 50); }
        else { render(); toast(`«${j.gia.titolo}» è già in scaletta.`); }
        return;
      }
      state.addOpen.proposte = false;
      render();
      toast("Proposta aggiunta.");
    } catch (ex) {
      toast("Non proposta: " + ex.message);
    } finally { btn.disabled = false; }
    return;
  }

  if (kind === "add-song") {
    const titolo = form.titolo.value.trim();
    if (!titolo) return;
    const artista = form.artista.value.trim();
    const nostro = !!(form.nostro && form.nostro.checked);
    const stato = form.dataset.stato === "proposta" ? "proposta" : "scaletta";
    const where = stato === "proposta" ? "proposte" : "scaletta";
    form.titolo.value = ""; form.artista.value = ""; if (form.nostro) form.nostro.checked = false;
    // il foglio si chiude subito; se il salvataggio fallisce si riapre con il testo di prima
    state.addOpen[where] = false;
    render();
    const maxOrd = state.canzoni.reduce((m, c) => Math.max(m, c.ordine || 0), 0);
    const ref = await scrivi(addDoc(collection(db, "canzoni"), {
      titolo, artista, stato, ordine: maxOrd + 1, spotifyUrl: "", reazioni: {}, nostro,
      propostaDa: stato === "proposta" ? (state.user || "") : "", creato: serverTimestamp()
    }), () => { state.addOpen[where] = true; render(); rimetti(`add-${where}-titolo`, titolo); rimetti(`add-${where}-artista`, artista); });
    if (ref) {
      toast(stato === "proposta" ? "Proposta aggiunta." : "Canzone aggiunta.");
      enrichSong({ id: ref.id, titolo, artista, nostro });
      playlistDaAggiornare();
      if (stato === "proposta") notifica("proposta", { canzoneId: ref.id });
    }
  }

  if (kind === "add-task") { await aggiungiTask(form); return; }

  if (kind === "add-member") {
    const nome = form.nome.value.trim().replace(/\s+/g, " ");
    if (!nome) return;
    form.nome.value = "";
    state.addOpen.personale = false;
    if (state.membri.some(m => m.nome.toLowerCase() === nome.toLowerCase())) { toast(`${nome} c'è già.`); render(); return; }
    await addDoc(collection(db, "membri"), { nome, creato: serverTimestamp() }).catch(erroreScrittura);
  }

  if (kind === "rename") {
    const persona = state.membri.find(m => m.id === form.dataset.id);
    const nuovo = form.nome.value.trim().replace(/\s+/g, " ");
    if (!persona || !nuovo) return;
    if (nuovo === persona.nome) { state.renaming = null; render(); return; }
    if (state.membri.some(m => m.id !== persona.id && m.nome.toLowerCase() === nuovo.toLowerCase())) {
      toast(`C'è già una persona che si chiama ${nuovo}.`); return;
    }
    const vecchio = persona.nome;
    const { batch, n } = sostituisciNome(vecchio, nuovo);
    batch.update(doc(db, "membri", persona.id), { nome: nuovo });
    state.renaming = null;
    if (state.viewPerson === vecchio) state.viewPerson = nuovo;
    const ok = await scrivi(batch.commit().then(() => true));
    if (ok) toast(`${vecchio} ora si chiama ${nuovo}${n ? ` (${n} ${n === 1 ? "elemento aggiornato" : "elementi aggiornati"})` : ""}.`);
    render();
  }

  if (kind === "unisci") {
    const vecchio = form.dataset.vecchio, nuovo = form.nuovo.value;
    if (!nuovo) { toast("Scegli a chi appartiene questo nome."); return; }
    if (!await chiedi(`Tutto ciò che è di ${vecchio} passa a ${nuovo}. Se hanno votato la stessa proposta con entrambi i nomi, resta il voto di ${nuovo}. Procedo?`)) return;
    const { batch, n } = sostituisciNome(vecchio, nuovo);
    const ok = await scrivi(batch.commit().then(() => true));
    if (ok) toast(`Uniti: ${n} ${n === 1 ? "elemento" : "elementi"} di ${vecchio} ora sono di ${nuovo}.`);
    render();
  }

  if (kind === "setup") {
    const song = form.dataset.song, key = form.dataset.key;
    const testo = form.testo.value.trim();
    form.testo.value = "";
    state.editSetup = null;
    // anche vuoto: la parte resta nella canzone (si toglie con la ✕)
    await scrivi(updateDoc(doc(db, "canzoni", song), new FieldPath("setup", key), testo));
    render();
  }

  if (kind === "appunti") {
    const song = form.dataset.song;
    const testo = form.testo.value.trim();
    if (!state.userId) return;
    state.editAppunti = null;
    const ok = await scrivi(setDoc(doc(db, "appunti", idAppunti(song)), {
      membroId: state.userId, canzoneId: song, testo, aggiornato: serverTimestamp()
    }).then(() => true));
    if (!ok) { state.editAppunti = song; render(); rimetti(`appunti-${song}`, testo); return; }
    render();
  }

  if (kind === "parte-nuova") {
    const song = form.dataset.song;
    const key = chiaveParte(form.nome.value);
    form.nome.value = "";
    if (key) await aggiungiParte(song, key);
  }

  if (kind === "commento") {
    const c = state.canzoni.find(x => x.id === form.dataset.id);
    if (!c || !state.user) return;
    const voto = form.dataset.voto === "down" ? "down" : "up";
    const testo = form.testo.value.trim().replace(/\s+/g, " ");
    if (voto === "down" && !testo) { toast("Per il 👎 serve una riga sul perché."); form.testo.focus(); return; }
    form.testo.value = "";
    // se arrivava da "Da votare", si dice dove è finita nella classifica
    const eraNuova = !(c.reazioni || {})[state.user] || (state.commentoVoto && state.commentoVoto.tieni);
    const dove = eraNuova ? msgPosizione(c.id, voto) : "";
    state.commentoVoto = null;
    await salvaVoto(c, voto, testo);
    toast((voto === "down" ? "Voto 👎 salvato." : (testo ? "Commento salvato." : "Salvato.")) + dove);
    render();
  }

  if (kind === "links") {
    const song = form.dataset.song;
    const c = state.canzoni.find(x => x.id === song);
    if (!c) return;
    const titolo = form.titolo.value.trim().replace(/\s+/g, " "), artista = form.artista.value.trim().replace(/\s+/g, " ");
    if (!titolo) { toast("Il titolo non può essere vuoto."); return; }
    const nostro = !!(form.nostro && form.nostro.checked);
    const cerca = !nostro && e.submitter && e.submitter.name === "cerca";
    const testoCambiato = titolo !== (c.titolo || "") || artista !== (c.artista || "");
    // si cerca di nuovo se lo si chiede, o se il testo è cambiato e il link era stato trovato in automatico;
    // un pezzo nostro non si cerca mai (e un link trovato per sbaglio si toglie)
    const ricerca = !nostro && (cerca || (testoCambiato && c.spotifyAuto !== false) || !c.spotifyUrl || isNostro(c));
    // il link Songsterr e la tab si scelgono dal foglio «Tablatura» (v51)
    const upd = { titolo, artista, nostro };
    if (ricerca) { upd.spotifyUrl = ""; upd.spotifyAuto = null; }
    if (nostro) { upd.spotifyUrl = ""; upd.spotifyAuto = false; }
    state.linkEdit = null;
    const ok = await scrivi(updateDoc(doc(db, "canzoni", song), upd).then(() => true));
    render();
    if (!ok) return;
    if (!ricerca) { toast("Salvato."); playlistDaAggiornare(); return; }
    if (playlistInfo()?.scaletta) {
      // con Spotify collegato la ricerca la fa la funzione delle playlist: subito, per dire com'è andata
      toast(`Salvato. Cerco "${titolo}" su Spotify…`);
      try {
        const r = await chiamaPlaylist("aggiorna");
        if ((r.trovate || []).includes(titolo)) toast(`Trovato su Spotify: "${titolo}".`);
        else if ((r.senza || []).includes(titolo)) toast("Non trovato su Spotify: controlla titolo e artista.");
        else toast("Salvato.");
      } catch (err) { toast("Salvato. La ricerca su Spotify non è riuscita: " + err.message); }
    } else {
      // senza Spotify collegato il link lo cerca Gemini, come quando si aggiunge una canzone
      toast("Salvato.");
      enrichLink(song, titolo, artista, "spotify");
    }
  }

  if (kind === "mov") {
    const importoCent = parseImporto(form.importo.value);
    const descrizione = form.descrizione.value.trim();
    if (!(importoCent > 0) || importoCent > 10000000) { toast("Scrivi un importo valido, es. 18,90."); form.importo.focus(); return; }
    if (!descrizione) return;
    const data = form.data.value || oggi();
    const chi = form.chi.value || state.user || "";
    const tipo = state.tipoMov;
    const importoTesto = form.importo.value;
    form.importo.value = ""; form.descrizione.value = "";
    // il foglio si chiude subito; se il salvataggio fallisce si riapre con il testo di prima
    state.addOpen.cassa = false;
    render();
    const ok = await scrivi(addDoc(collection(db, "movimenti"), {
      tipo, importoCent, data, descrizione, chi, registratoDa: state.user || "", creato: serverTimestamp()
    }), () => { state.addOpen.cassa = true; render(); rimetti("mov-imp", importoTesto); rimetti("mov-desc", descrizione); });
    if (ok) toast(tipo === "spesa" ? `Spesa registrata: ${euro(importoCent)}.` : `Versamento registrato: ${euro(importoCent)}.`);
  }

  if (kind === "upload") {
    const righe = state.righeUpload.filter(r => !r.salta);
    if (!righe.length) { toast("Scegli almeno un file audio."); return; }
    const data = form.data?.value || oggi();
    state.pendingFiles = [];
    state.righeUpload = [];
    setUpload({ active: true, pct: 0, txt: "" });
    const submit = form.querySelector("button[type=submit]");
    if (submit) { submit.disabled = true; submit.textContent = "Caricamento…"; }
    const caricate = [];
    try {
      for (let i = 0; i < righe.length; i++) {
        const { file: f, canzoneId, etichetta } = righe[i];
        setUpload({ pct: 0, txt: righe.length > 1 ? `File ${i + 1} di ${righe.length}: ${f.name}` : f.name });
        const durata = await durataFile(f);
        const up = await uploadAudio(f, p => setUpload({ pct: p }));
        const ref = await addDoc(collection(db, "registrazioni"), {
          canzoneId, etichetta, nomeFile: f.name, url: up.url, path: up.path,
          size: f.size, durata, data, caricatoDa: state.user || "", creato: serverTimestamp()
        });
        caricate.push(ref.id);
      }
      toast(righe.length > 1 ? `${righe.length} registrazioni caricate.` : "Registrazione caricata.");
    } catch (ex) {
      toast("Caricamento non riuscito: " + (ex.code || ex.message) + (caricate.length ? ` (caricate ${caricate.length} su ${righe.length})` : ""));
    } finally {
      setUpload({ active: false, pct: 0, txt: "" });
      render();
      if (caricate.length) notifica("registrazione", { ids: caricate });
    }
  }
});

// ---------- link trovati in automatico (Cloud Function con Gemini) ----------
// La funzione risponde con un URL; lo teniamo solo se è del servizio giusto.
async function enrichLink(songId, titolo, artista, cosa) {
  try {
    if (!auth.currentUser || state.fan) return;
    const token = await auth.currentUser.getIdToken();
    const r = await fetch("/api/spotify-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ titolo, artista, cosa })
    });
    const j = await r.json();
    const re = cosa === "songsterr" ? SONGSTERR_RE : SPOTIFY_RE;
    const url = j && typeof j.url === "string" ? (j.url.match(re) || [null])[0] : null;
    if (!url) return;
    const c = state.canzoni.find(x => x.id === songId);
    const campo = cosa === "songsterr" ? "songsterrUrl" : "spotifyUrl";
    if (c && !c[campo]) await updateDoc(doc(db, "canzoni", songId), { [campo]: cosa === "songsterr" ? normalizzaSongsterr(url) : url });
  } catch (e) { /* resta il link di ricerca */ }
}
function enrichSong(c) {
  if (!c || isGenerale(c) || isNostro(c) || state.enrichTried.has(c.id) || state.fan) return;
  state.enrichTried.add(c.id);
  // con le playlist collegate il link Spotify lo cerca la funzione delle playlist, direttamente su Spotify
  if (!c.spotifyUrl && !playlistInfo()?.scaletta) enrichLink(c.id, c.titolo, c.artista, "spotify");
  // il link Songsterr non si cerca in automatico: senza link l'icona apre la ricerca su Songsterr,
  // e il link alla pagina della canzone si incolla a mano da «Link»
}

// ---------- ordine del giorno delle prove (v76, solo band) ----------
// Ogni giorno di prova del calendario ha il suo ODG: documento odg/<AAAA-MM-GG> con le voci in ordine
// [{ id, canzoneId, da, daId, quando }]. È legato al giorno, non all'evento: se la prova cambia orario
// nello stesso giorno l'ODG resta. Da 5 giorni prima la Scaletta mostra la riga «ODG»; toccandola si apre
// la pagina della prova (la stessa che si apre dall'elenco delle prove in calendario).
const ODG_GIORNI = 5;
const odgDi = (giorno) => state.odg.find(o => o.id === giorno) || null;
function vociOdg(giorno) {
  const o = odgDi(giorno);
  return ((o && o.voci) || []).filter(v => v && state.canzoni.some(c => c.id === v.canzoneId && !isGenerale(c)));
}
const msProva = (p) => p.tuttoIlGiorno ? daGiorno(p.giorno) - 12 * 3600000 : p.inizio;
function provaConOdg() {
  const p = proveFuture()[0];
  return p && msProva(p) - Date.now() <= ODG_GIORNI * 86400000 ? p : null;
}
function fraQuanto(p) {
  const n = Math.round((daGiorno(partiData(p).chiave) - daGiorno(giornoRoma(Date.now()))) / 86400000);
  return n <= 0 ? "oggi" : n === 1 ? "domani" : `tra ${n} giorni`;
}
// chi ha aggiunto la voce: il nome attuale della persona (anche se nel frattempo si è rinominata)
const autoreVoce = (v) => (state.membri.find(m => m.id === v.daId) || {}).nome || v.da || "";
async function salvaOdg(giorno, voci) {
  const pulite = voci.map(v => ({ id: v.id, canzoneId: v.canzoneId, da: v.da || "", daId: v.daId || "", quando: v.quando || 0 }));
  // subito sul telefono, poi il database
  const o = odgDi(giorno);
  if (o) o.voci = pulite; else state.odg.push({ id: giorno, giorno, voci: pulite });
  render();
  await setDoc(doc(db, "odg", giorno), { giorno, voci: pulite, aggiornato: serverTimestamp() }, { merge: true }).catch(erroreScrittura);
}
function odgStriscia() {
  if (state.fan) return "";
  const p = provaConOdg();
  if (!p) return "";
  const d = partiData(p), voci = vociOdg(d.chiave);
  const titoli = voci.map(v => state.canzoni.find(c => c.id === v.canzoneId).titolo);
  const testo = titoli.length
    ? `<b>${esc(titoli[0])}</b>${titoli.length > 1 ? esc(", " + titoli.slice(1, 3).join(", ")) : ""}${titoli.length > 3 ? ` +${titoli.length - 3}` : ""}`
    : `<span class="vuoto">Scegli i pezzi da provare</span>`;
  return `<button type="button" class="odg-striscia" data-action="prova-apri" data-id="${esc(p.id)}" aria-label="Ordine del giorno delle prove di ${esc(d.gs)} ${esc(d.n)}">
      <span class="lab">ODG ${esc(d.gs)} ${esc(d.n)}</span><span class="t">${testo}</span>${IC("freccia")}
    </button>`;
}
function apriProva(id) {
  const p = proveFuture().find(x => x.id === id);
  if (!p) { toast("Questa prova non è più in calendario."); return; }
  state.odgAperto = null; state.odgFoglio = null; state.addTaskOpen = null; state.editAppunti = null;
  if (!state.calAperto) {
    // dalla Scaletta: una sola voce nella cronologia, l'indietro torna alla Scaletta
    state.calAperto = true;
    state.calScroll = window.scrollY;
    state.provaDiretta = true;
    document.body.classList.add("cal-aperto");
    caricaCalendario();
  } else state.provaDiretta = false;
  state.calProva = id;
  history.pushState({ calendario: true, prova: id }, "");
  renderCalendario();
  window.scrollTo({ top: 0 });
}
const ICO_MANIGLIA = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6.5" r="1.6"/><circle cx="15" cy="6.5" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="17.5" r="1.6"/><circle cx="15" cy="17.5" r="1.6"/></g></svg>`;
function rigaOdg(v, i, giorno) {
  const c = state.canzoni.find(x => x.id === v.canzoneId);
  const prop = c.stato === "proposta";
  const aperti = prop ? 0 : tasksOf(c.id).filter(t => !taskFatta(t)).length;
  const app = mieiAppunti(c.id).trim() ? 1 : 0;
  const info = [esc(c.artista || "")];
  if (prop) info.push(`${contaVoti(c, "up")} 👍 ${contaVoti(c, "down")} 👎`);
  else if (aperti) info.push(`<span class="tk">${plurale(aperti, "task", "task")}</span>`);
  if (app) info.push("appunti");
  const aperta = state.odgAperto === c.id;
  const chi = autoreVoce(v);
  let det = "";
  if (aperta) {
    const ts = prop ? [] : tasksOf(c.id).slice().sort((a, b) => Number(taskFatta(a)) - Number(taskFatta(b)));
    det = `<div class="odg-det">
        ${prop ? "" : `<h3 class="fascia">Task${ts.length ? ` <small>${aperti ? `${aperti} da fare` : "tutti fatti"}</small>` : ""}</h3>
        ${ts.map(taskRow).join("") || `<p class="empty">Nessun task per questo pezzo.</p>`}
        ${formNuovoTask(c, "pg")}`}
        ${appuntiCard(c)}
        <div class="ed odg-det-az"><span class="sp"></span><button type="button" class="btn quiet" data-action="odg-togli" data-id="${esc(v.id)}" data-giorno="${esc(giorno)}">${IC("x")}Togli dall'ODG</button></div>
      </div>`;
  }
  return `<div class="odg-riga${aperta ? " aperta" : ""}" data-voce="${esc(v.id)}">
      <span class="odg-n">${i + 1}</span>
      <button type="button" class="odg-t" data-action="odg-apri" data-id="${c.id}" aria-expanded="${aperta}">
        <b>${esc(c.titolo)}${prop ? `<span class="odg-orig">proposta</span>` : ""}</b>
        <small>${info.filter(Boolean).join(" · ")}</small>
      </button>
      ${chi ? `<span class="odg-chi" title="Aggiunto da ${esc(chi)}">${iniTag(chi)}</span>` : `<span></span>`}
      <span class="odg-man" role="button" tabindex="-1" aria-label="Tieni premuto e trascina per spostare ${esc(c.titolo)}">${ICO_MANIGLIA}</span>
      ${det}
    </div>`;
}
function foglioOdg(f) {
  const gia = new Set(vociOdg(f.giorno).map(v => v.canzoneId));
  const elenco = f.lista === "proposte" ? proposte().sort(perClassifica) : scaletta();
  const righe = elenco.map(c => {
    const g = gia.has(c.id), on = f.scelti.has(c.id);
    return `<button type="button" class="odg-scelta${on ? " on" : ""}${g ? " gia" : ""}" ${g ? "disabled" : `data-action="odg-scegli" data-id="${c.id}"`} aria-pressed="${on || g}">
        <span class="box">${on || g ? IC("check") : ""}</span>
        <span class="t"><b>${esc(c.titolo)}</b><small>${esc(c.artista || "")}</small></span>
        ${g ? `<span class="gia-et">già nell'ODG</span>` : ""}
      </button>`;
  }).join("") || `<p class="empty">${f.lista === "proposte" ? "Nessuna proposta." : "Nessun pezzo in scaletta."}</p>`;
  const p = proveFuture().find(x => x.id === state.calProva);
  const d = p ? partiData(p) : null;
  return `<div class="foglio odg-foglio" role="dialog" aria-label="Aggiungi all'ODG">
      <div class="foglio-testa"><div class="foglio-tit"><h2>Aggiungi all'ODG</h2>${d ? `<div class="foglio-sub">${esc(p.titolo)} di ${esc(d.gs)} ${esc(d.n)} ${esc(d.mese)}</div>` : ""}</div><button type="button" class="x" data-action="odg-foglio-chiudi" aria-label="Chiudi">${IC("x")}</button></div>
      <div class="foglio-corpo"><div>
        <div class="odg-seg" role="group" aria-label="Da dove">
          <button type="button" data-action="odg-lista" data-lista="scaletta" aria-pressed="${f.lista !== "proposte"}">Scaletta</button>
          <button type="button" data-action="odg-lista" data-lista="proposte" aria-pressed="${f.lista === "proposte"}">Proposte</button>
        </div>
        ${righe}
      </div></div>
      <div class="foglio-barra"><span class="sp"></span><button type="button" class="btn fill" data-action="odg-aggiungi" ${f.scelti.size ? "" : "disabled"}>${f.scelti.size ? `Aggiungi ${f.scelti.size}` : "Aggiungi"}</button></div>
    </div>`;
}
function renderProva(v, p) {
  if (document.body.classList.contains("odg-trascino")) return;   // mentre si sposta una voce non si ridisegna
  const d = partiData(p), oggi = eOggi(p), giorno = d.chiave;
  const voci = vociOdg(giorno);
  const corpoScroll = v.querySelector(".odg-foglio .foglio-corpo")?.scrollTop || 0;
  const scritti = [...v.querySelectorAll("[data-keep]")].map(el => ({ k: el.dataset.keep, v: el.value, fuoco: document.activeElement === el }));
  const indietro = state.provaDiretta ? (TITOLI[state.tab] || "Indietro") : "Prove";
  const sotto = [orarioProva(p), p.luogo].filter(Boolean).map(esc).join(" · ");
  v.innerHTML = `
    <div class="pg-top"><button class="pg-back" data-action="prova-chiudi" aria-label="Indietro">${IC("indietro")}${esc(indietro)}</button><span class="pg-pos">${esc(fraQuanto(p))}</span></div>
    <div class="prova-testa">
      <span class="cal-data${oggi ? " oggi" : ""}"><small>${esc(d.gs)}</small><b>${esc(d.n)}</b><small>${esc(d.mese)}</small></span>
      <div class="prova-tit"><h2>${esc(p.titolo)}</h2><small>${sotto}</small></div>
    </div>
    ${p.note ? `<p class="prova-note">${esc(p.note)}</p>` : ""}
    <h3 class="fascia odg-fascia">Ordine del giorno${voci.length ? ` <small>${voci.length}</small>` : ""}</h3>
    ${state.odgNegato ? `<p class="empty">L'ordine del giorno non è ancora attivo nel database.</p>` : `
    <div class="odg-lista" data-giorno="${esc(giorno)}">${voci.map((x, i) => rigaOdg(x, i, giorno)).join("")}</div>
    ${voci.length ? (voci.length > 1 ? `<p class="odg-aiuto">Tocca un pezzo per i task e i tuoi appunti; tieni premuti i puntini per spostarlo.</p>` : "") : `<p class="empty">Ancora niente: aggiungi i pezzi da provare, dalla scaletta o dalle proposte.</p>`}
    <button class="addline" data-action="odg-foglio" data-giorno="${esc(giorno)}"><span class="plus">${IC("piu")}</span>Aggiungi pezzi</button>`}
    ${state.odgFoglio && state.odgFoglio.giorno === giorno ? foglioOdg(state.odgFoglio) : ""}`;
  const corpo = v.querySelector(".odg-foglio .foglio-corpo");
  if (corpo) corpo.scrollTop = corpoScroll;
  scritti.forEach(s => {
    const el = v.querySelector(`[data-keep="${CSS.escape(s.k)}"]`);
    if (el) { el.value = s.v; if (s.fuoco) el.focus(); }
  });
}
// spostare le voci: si tiene premuta la maniglia (i sei puntini) e si trascina in su o in giù
(() => {
  let tr = null;
  const fine = (salva) => {
    if (!tr) return;
    const { righe, riga, i0, j, giorno } = tr;
    tr = null;
    righe.forEach(r => { r.style.transform = ""; r.style.transition = ""; });
    riga.classList.remove("trascina");
    document.body.classList.remove("odg-trascino");
    if (!salva || j === i0) return;
    const voci = vociOdg(giorno);
    const [x] = voci.splice(i0, 1);
    voci.splice(j, 0, x);
    salvaOdg(giorno, voci);
  };
  document.addEventListener("pointerdown", e => {
    const man = e.target.closest && e.target.closest(".odg-man");
    if (!man || tr || (e.pointerType === "mouse" && e.button !== 0)) return;
    const riga = man.closest(".odg-riga"), lista = riga && riga.closest(".odg-lista");
    if (!lista) return;
    e.preventDefault();
    const righe = [...lista.querySelectorAll(":scope > .odg-riga")];
    if (righe.length < 2) return;
    try { man.setPointerCapture(e.pointerId); } catch (err) { /* niente */ }
    tr = { man, riga, righe, giorno: lista.dataset.giorno, y0: e.clientY, i0: righe.indexOf(riga), j: righe.indexOf(riga), pid: e.pointerId,
      box: righe.map(r => r.getBoundingClientRect()) };
    righe.forEach(r => { if (r !== riga) r.style.transition = "transform .15s ease"; });
    riga.classList.add("trascina");
    document.body.classList.add("odg-trascino");
  });
  document.addEventListener("pointermove", e => {
    if (!tr || e.pointerId !== tr.pid) return;
    e.preventDefault();
    const { righe, riga, i0, box } = tr;
    const primo = box[0].top - box[i0].top, ultimo = box[box.length - 1].bottom - box[i0].bottom;
    const dy = Math.max(primo, Math.min(ultimo, e.clientY - tr.y0));
    riga.style.transform = `translateY(${dy}px)`;
    const centro = box[i0].top + box[i0].height / 2 + dy;
    const j = box.filter((b, k) => k !== i0 && b.top + b.height / 2 < centro).length;
    tr.j = j;
    const h = box[i0].height;
    righe.forEach((r, k) => {
      if (k === i0) return;
      r.style.transform = (i0 < j && k > i0 && k <= j) ? `translateY(${-h}px)` : (j < i0 && k >= j && k < i0) ? `translateY(${h}px)` : "";
    });
  }, { passive: false });
  document.addEventListener("pointerup", e => { if (tr && e.pointerId === tr.pid) fine(true); });
  document.addEventListener("pointercancel", e => { if (tr && e.pointerId === tr.pid) fine(false); });
})();

// ---------- conferme (v74): un foglietto dell'app al posto della finestra del telefono ----------
// chiedi("Eliminare questo task?") → promessa con true o false. Il bottone prende il verbo della domanda.
// Il tasto indietro del telefono vale «Annulla».
const VERBI_CONFERMA = { Eliminare: "Elimina", Togliere: "Togli", Rimettere: "Rimetti", Scollegare: "Scollega", Disattivare: "Disattiva" };
function chiedi(testo, ok) {
  if (state.chiedi) chiudiChiedi();
  const [domanda, ...resto] = String(testo).split("\n");
  const verbo = ok || VERBI_CONFERMA[domanda.split(" ")[0]] || "Procedi";
  const el = document.createElement("div");
  el.className = "overlay chiedi";
  el.innerHTML = `
    <div class="overlay-card" role="alertdialog" aria-modal="true" aria-label="Conferma">
      <p class="chiedi-txt">${esc(domanda)}</p>${resto.length ? `<p class="chiedi-sub">${esc(resto.join(" "))}</p>` : ""}
      <div class="ed"><button type="button" class="btn quiet" data-esito="no">Annulla</button><button type="button" class="btn fill${/^(Elimina|Togli|Scollega|Disattiva)$/.test(verbo) ? " rosso" : ""}" data-esito="si">${esc(verbo)}</button></div>
    </div>`;
  document.body.appendChild(el);
  return new Promise(risolvi => {
    state.chiedi = { el, risolvi, esito: false };
    history.pushState({ chiedi: true }, "");
    const esci = (esito) => { if (!state.chiedi || state.chiedi.el !== el) return; state.chiedi.esito = esito; history.back(); };
    el.addEventListener("click", e => {
      const b = e.target.closest("[data-esito]");
      if (b) esci(b.dataset.esito === "si"); else if (e.target === el) esci(false);
    });
    el.addEventListener("keydown", e => { if (e.key === "Escape") esci(false); });
    el.querySelector('[data-esito="si"]').focus();
  });
}
function chiudiChiedi() {
  const c = state.chiedi;
  if (!c) return;
  state.chiedi = null;
  c.el.remove();
  c.risolvi(c.esito);
}

// ---------- donazioni (v74): un link scelto dalla band, mostrato solo ai fan ----------
// Il link (PayPal o simile) sta nel documento Generale, campo «dona»; i pagamenti non passano dall'app.
function donaUrl() {
  const u = (state.canzoni.find(c => c.id === GENERALE_ID)?.dona || {}).url || "";
  return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : "";
}
const donaSuPaypal = (u) => { try { return /(^|\.)paypal\.(com|me)$/i.test(new URL(u).hostname); } catch { return false; } };
function donaStrip() {
  const u = state.fan ? donaUrl() : "";
  if (!u) return "";
  return `
    <a class="pl-strip dona-strip" href="${esc(u)}" target="_blank" rel="noopener noreferrer" data-link>
      ${IC("cuore", "ico")}
      <span class="pl-txt"><b>Sostieni la band</b><small>${donaSuPaypal(u) ? "Una donazione libera con PayPal" : "Una donazione libera"}</small></span>
      <span class="pl-go" aria-hidden="true">${IC("freccia")}</span>
    </a>`;
}
function donaCard() {
  const u = donaUrl();
  return `
    <article class="card">
      <h3 class="sec-title">Donazioni dei fan${u ? " <small>attive</small>" : ""}</h3>
      <p class="nt-txt">${u ? "I fan vedono «Sostieni la band» in fondo alla Scaletta e nel loro pannello: il tocco apre questo link. I pagamenti non passano dall'app." : "Incolla il link per ricevere donazioni (per esempio il tuo PayPal.Me): i fan vedranno «Sostieni la band». I pagamenti non passano dall'app."}</p>
      <form class="am-form" data-form="dona">
        <input class="field" name="url" type="text" inputmode="url" data-keep="dona-url" value="${esc(u)}" placeholder="https://paypal.me/…" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Link per le donazioni">
        <button class="btn fill" type="submit">Salva</button>
        ${u ? `<button type="button" class="btn quiet" data-action="dona-togli">Togli</button>` : ""}
      </form>
    </article>`;
}
async function salvaDona(testo) {
  let u = String(testo || "").trim();
  if (u && !/^[a-z]+:\/\//i.test(u)) u = "https://" + u;
  if (u) {
    let ok = false;
    try { const x = new URL(u); ok = x.protocol === "https:" && x.hostname.includes(".") && !/[\s"'<>]/.test(u); } catch { ok = false; }
    if (!ok) { toast("Il link non è valido: deve cominciare con https://"); return; }
  }
  await updateDoc(doc(db, "canzoni", GENERALE_ID), { dona: u ? { url: u, da: state.user || "" } : deleteField() })
    .then(() => toast(u ? "Link salvato: i fan vedono «Sostieni la band»." : "Donazioni tolte."))
    .catch(erroreScrittura);
}

// ---------- Generale in Personale (v74): cose da fare non legate a un pezzo ----------
function generaleCard() {
  const gen = state.canzoni.find(c => c.id === GENERALE_ID);
  if (!gen) return "";
  const ts = tasksOf(gen.id).slice().sort((a, b) => Number(taskFatta(a)) - Number(taskFatta(b)));
  const aperti = ts.filter(t => !taskFatta(t)).length;
  return `
    <article class="card generale-card">
      <h3 class="sec-title">Generale <small>${ts.length ? (aperti ? `${aperti} da fare` : "tutto fatto") : ""}</small></h3>
      <p class="nt-txt">Cose da fare della band non legate a un pezzo.</p>
      ${ts.map(taskRow).join("")}
      ${formNuovoTask(gen, "pg")}
    </article>`;
}

// ---------- piccoli premi ----------
function maybeCelebrate(canzoneId, appenaFatta) {
  const song = state.canzoni.find(c => c.id === canzoneId);
  if (!song || isGenerale(song)) return;
  const ts = tasksOf(canzoneId);
  if (ts.length > 0 && ts.every(t => t.id === appenaFatta || taskFatta(t))) {
    setTimeout(() => toast(`★ "${song.titolo}" è pronta.`), 350);
  }
}
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 2800);
}

// ---------- tastiera del telefono (v73) ----------
// Con la tastiera aperta la parte visibile dello schermo si accorcia ma la pagina no: i fogli
// (Proponi un pezzo, Aggiungi canzone, movimento, accordi…) seguono la parte visibile, così il
// bottone di conferma resta sopra la tastiera.
(() => {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const segui = () => {
    const tastiera = window.innerHeight - vv.height > 120;
    root.classList.toggle("con-tastiera", tastiera);
    if (tastiera) { root.style.setProperty("--vv-alto", vv.height + "px"); root.style.setProperty("--vv-su", vv.offsetTop + "px"); }
    else { root.style.removeProperty("--vv-alto"); root.style.removeProperty("--vv-su"); }
  };
  vv.addEventListener("resize", segui);
  vv.addEventListener("scroll", segui);
  segui();
})();

// ---------- scorrere a destra e a sinistra per cambiare sezione (v74, telefono) ----------
// Il gesto si riconosce quando il dito si alza (netto, orizzontale, veloce): la pagina non segue il dito,
// quindi niente pagine a metà e niente scorrimento verticale che parte insieme. Non vale: dentro la pagina
// di un pezzo, con un foglio o un pannello aperto, con la tastiera aperta, partendo dal bordo dello schermo
// (lì c'è il gesto «indietro» del telefono), su campi, linee del lettore e zone che scorrono in orizzontale.
(() => {
  let t0 = null;
  const fermo = () => !state.account || state.songPage || state.lettore || state.accorda || state.accFoglio || state.accordi
    || state.cerca || state.calAperto || state.spartito || state.chiedi
    || document.documentElement.classList.contains("con-tastiera")
    || !!document.querySelector(".foglio, .overlay:not(.hidden), .gate:not(.hidden)");
  const suoGesto = (el) => {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.matches("input, textarea, select, [contenteditable], .line, [role='slider'], canvas")) return true;
      if (el.scrollWidth > el.clientWidth + 4) {
        const o = getComputedStyle(el).overflowX;
        if (o === "auto" || o === "scroll") return true;
      }
    }
    return false;
  };
  document.addEventListener("touchstart", e => {
    t0 = null;
    if (e.touches.length !== 1 || fermo()) return;
    const t = e.touches[0];
    // si ascolta tutto lo schermo (una sezione corta lascia vuota mezza pagina), ma non le barre in basso
    if (e.target.closest?.(".bnav, #mini, .toast, .conn-banner, .update-banner")) return;
    if (t.clientX < 28 || t.clientX > window.innerWidth - 28 || suoGesto(e.target)) return;
    t0 = { x: t.clientX, y: t.clientY, quando: Date.now(), giu: window.scrollY };
  }, { passive: true });
  document.addEventListener("touchmove", e => { if (e.touches.length !== 1) t0 = null; }, { passive: true });
  document.addEventListener("touchcancel", () => { t0 = null; }, { passive: true });
  document.addEventListener("touchend", e => {
    const da = t0; t0 = null;
    if (!da || e.touches.length || fermo()) return;
    const t = e.changedTouches[0], dx = t.clientX - da.x, dy = t.clientY - da.y;
    if (Math.abs(dx) < 70 || Math.abs(dx) < 2.2 * Math.abs(dy) || Date.now() - da.quando > 700) return;
    if (Math.abs(window.scrollY - da.giu) > 40) return;          // nel frattempo la pagina è scesa: era uno scorrimento
    if (String(window.getSelection && window.getSelection()) !== "") return;   // si stava selezionando del testo
    const sezioni = [...document.querySelectorAll(".bnav .tab")].filter(b => b.offsetParent !== null).map(b => b.dataset.tab);
    const i = sezioni.indexOf(state.tab), j = i + (dx < 0 ? 1 : -1);
    if (i < 0 || j < 0 || j >= sezioni.length) return;
    showTab(sezioni[j], dx < 0 ? "dx" : "sx");
  }, { passive: true });
})();
