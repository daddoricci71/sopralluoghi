/* Sopralluoghi — app per i rilievi da telefono (v1)
   Tutto resta sul telefono (IndexedDB). Entrano solo il kit (zip da GESAPP web),
   escono solo lo zip del sopralluogo e il PDF del verbale. */
"use strict";

const APP_VERSIONE = "1.0b";
const CATEGORIE_BASE = [
  "Infiltrazione / umidità", "Distacco / crepa", "Impianto elettrico", "Impianto idrico-termico",
  "Serramenti", "Pavimenti / rivestimenti", "Sicurezza (D.lgs. 81/2008)", "Pulizia / varie", "Altro",
];
const URGENZE = { programma: "Da mettere in programma", urgente: "Urgente" };
const COLORE_URG = { programma: "#ef8c00", urgente: "#c62828" };
const FOTO_LATO = 1600;          // lato lungo delle foto ridimensionate (px)
const FOTO_QUALITA = 0.8;
const GIORNI_AVVISO = 2;         // avviso per sopralluoghi non esportati

/* ------------------------------------------------------------------ utilità */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const pad = (n, l = 2) => String(n).padStart(l, "0");
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nuovoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const lettera = (i) => (i < 26 ? String.fromCharCode(97 + i) : "z" + (i - 25));
const nomePunto = (n) => "P" + pad(n);
function dataIt(iso) { if (!iso) return ""; const [a, m, g] = iso.split("-"); return `${g}/${m}/${a}`; }
function oraAdesso() { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function oggiIso() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function nomePiano(cod) {
  const p = statoKit.piani.find((x) => x.codice === cod);
  if (p && p.nome) return p.nome;
  return cod ? cod.replace(/^[^_]+_/, "").replace(/_/g, " ") : "senza pianta";
}
function toast(msg, ms = 2600) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function attesa(testo) {
  if (testo === false) { $("#attesa").hidden = true; return; }
  $("#attesa-testo").textContent = testo || "Attendere…"; $("#attesa").hidden = false;
}

/* ------------------------------------------------------------------ IndexedDB */
const DB = {
  db: null,
  apri() {
    return new Promise((ok, ko) => {
      const r = indexedDB.open("sopralluoghi", 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore("conf");                       // chiave → valore (impostazioni, kit)
        d.createObjectStore("piante");                     // "imm|piano" → Blob .json.gz
        d.createObjectStore("sop", { keyPath: "id" });
        const f = d.createObjectStore("foto", { keyPath: "id" });
        f.createIndex("sop", "sop");
      };
      r.onsuccess = () => { this.db = r.result; ok(); };
      r.onerror = () => ko(r.error);
    });
  },
  tx(store, modo, fn) {
    return new Promise((ok, ko) => {
      const t = this.db.transaction(store, modo);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => ok(req ? req.result : undefined);
      t.onerror = () => ko(t.error);
      t.onabort = () => ko(t.error || new Error("Operazione annullata (memoria piena?)"));
    });
  },
  get(store, k) { return this.tx(store, "readonly", (s) => s.get(k)); },
  put(store, v, k) { return this.tx(store, "readwrite", (s) => (k === undefined ? s.put(v) : s.put(v, k))); },
  del(store, k) { return this.tx(store, "readwrite", (s) => s.delete(k)); },
  all(store) { return this.tx(store, "readonly", (s) => s.getAll()); },
  clear(store) { return this.tx(store, "readwrite", (s) => s.clear()); },
  fotoDi(sopId) { return this.tx("foto", "readonly", (s) => s.index("sop").getAll(sopId)); },
};

/* ------------------------------------------------------------------ stato */
let imp = { redattore: "Arch. Alessandro Ricci", categorie: CATEGORIE_BASE.slice() };
let statoKit = { meta: null, piani: [] };   // piani dell'immobile del sopralluogo corrente
let sop = null;                              // sopralluogo aperto
let puntoAperto = null;                      // numero (n) del punto aperto
const cachePiante = new Map();               // "imm|piano" → pianta preparata

async function salvaSop() {
  sop.modificato = new Date().toISOString();
  await DB.put("sop", sop);
}

/* ------------------------------------------------------------------ navigazione */
const VISTE = ["elenco", "testa", "sop", "punto"];
function mostra(vista) {
  for (const v of VISTE) $("#v-" + v).hidden = v !== vista;
  $("#b-indietro").hidden = vista === "elenco";
  window.scrollTo(0, 0);
}
async function vai(vista, param = {}, aggiungi = true) {
  if (aggiungi) history.pushState({ vista, ...param }, "");
  await disegnaVista(vista, param);
}
async function disegnaVista(vista, param) {
  if (vista === "elenco") { sop = null; await vistaElenco(); }
  else if (vista === "testa") { await caricaSop(param.id); vistaTesta(); }
  else if (vista === "sop") { await caricaSop(param.id); await vistaSop(); }
  else if (vista === "punto") { await caricaSop(param.id); vistaPunto(param.n); }
  mostra(vista);
}
async function caricaSop(id) {
  if (!id) return;
  if (!sop || sop.id !== id) sop = await DB.get("sop", id);
  if (!sop) throw new Error("Sopralluogo non trovato");
  aggiornaPianiKit();
}
window.addEventListener("popstate", (e) => {
  const st = e.state || { vista: "elenco" };
  disegnaVista(st.vista, st).catch(errore);
});
$("#b-indietro").onclick = () => history.back();

function errore(e) {
  console.error(e); attesa(false);
  toast("Errore: " + (e && e.message ? e.message : e), 5000);
}

/* ------------------------------------------------------------------ kit */
async function caricaKitSalvato() {
  statoKit.meta = (await DB.get("conf", "kit")) || null;
  aggiornaPianiKit();
}
function aggiornaPianiKit() {
  const m = statoKit.meta;
  statoKit.piani = [];
  if (!m) return;
  const imm = (m.immobili || []).find((i) => sop && String(i.id) === String(sop.immobile)) || (m.immobili || [])[0];
  if (imm) statoKit.piani = (imm.piani || []).map((p) => ({ ...p, immobile: imm.id }));
}
function descriviKit() {
  const m = statoKit.meta;
  if (!m) return "Nessun kit caricato: le piante non sono disponibili.";
  const np = (m.immobili || []).reduce((a, i) => a + (i.piani || []).length, 0);
  const g = m.generato ? new Date(m.generato) : null;
  return `${m.demo ? "DIMOSTRATIVO · " : ""}del ${g ? g.toLocaleDateString("it-IT") : "?"} · ` +
    `${(m.immobili || []).length} immobili, ${np} piante, ${(m.lavori || []).length} lavori, ${(m.ticket || []).length} ticket`;
}
$("#in-kit").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    attesa("Lettura del kit…");
    let zip;
    try { zip = await JSZip.loadAsync(f); } catch (_) { throw new Error("Il file scelto non è uno zip: scegli il kit di sopralluogo"); }
    const jf = zip.file("kit.json");
    if (!jf) throw new Error("Nel file manca kit.json: non è un kit di sopralluogo");
    const meta = JSON.parse(await jf.async("string"));
    if (meta.formato !== "kit-sopralluogo") throw new Error("Formato del kit non riconosciuto");
    await DB.clear("piante");
    let n = 0;
    for (const imm of meta.immobili || []) {
      for (const p of imm.piani || []) {
        const z = zip.file(p.file);
        if (!z) { p.mancante = true; continue; }
        await DB.put("piante", new Blob([await z.async("uint8array")]), imm.id + "|" + p.codice);
        n++;
      }
    }
    meta.caricato = new Date().toISOString();
    await DB.put("conf", meta, "kit");
    cachePiante.clear();
    statoKit.meta = meta; aggiornaPianiKit();
    attesa(false);
    toast(`Kit caricato: ${n} piante`);
    vistaElenco();
  } catch (err) { errore(err); }
};

/* ------------------------------------------------------------------ piante */
async function gunzipJson(blob) {
  const ds = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(ds).text());
}
async function pianta(imm, cod) {
  const k = imm + "|" + cod;
  if (cachePiante.has(k)) return cachePiante.get(k);
  const blob = await DB.get("piante", k);
  if (!blob) return null;
  const d = await gunzipJson(blob);
  const STILI = {
    A_MURI: [1.6, "#222"], A_TRAMEZZI: [1.0, "#333"], A_INFISSI: [0.7, "#777"], A_CONNETTIVI: [0.8, "#555"],
    A_CAVEDI: [0.6, "#888"], A_VISTA: [0.5, "#999"], A_PROIEZIONI: [0.5, "#bbb"], SALE_RIUNIONI: [0.5, "#999"],
  };
  const strati = [];
  for (const [nome, s] of Object.entries(d.strati || {})) {
    const p = new Path2D();
    for (let i = 0; i < s.length; i += 4) { p.moveTo(s[i], s[i + 1]); p.lineTo(s[i + 2], s[i + 3]); }
    const [w, c] = STILI[nome] || [0.5, "#999"];
    strati.push({ nome, path: p, w, c });
  }
  strati.sort((a, b) => a.w - b.w);
  const vani = [];
  const tuttiVani = new Path2D();
  for (const [num, polis] of Object.entries(d.vani || {})) {
    for (const pts of polis) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const p = new Path2D();
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i], y = pts[i + 1];
        if (i === 0) p.moveTo(x, y); else p.lineTo(x, y);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      p.closePath(); tuttiVani.addPath(p);
      vani.push({ num, pts, box: [x0, y0, x1, y1], path: p, area: (x1 - x0) * (y1 - y0) });
    }
  }
  vani.sort((a, b) => a.area - b.area);      // i più piccoli prima (vano dentro un altro)
  const pos = d.pos || {};
  const pr = { box: d.box, strati, vani, tuttiVani, pos };
  cachePiante.set(k, pr);
  return pr;
}
function dentro(pts, x, y) {
  let c = false;
  for (let i = 0, n = pts.length / 2, j = n - 1; i < n; j = i++) {
    const xi = pts[2 * i], yi = pts[2 * i + 1], xj = pts[2 * j], yj = pts[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function trovaLocale(pr, x, y) {
  if (!pr) return null;
  for (const v of pr.vani) {
    const b = v.box;
    if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
    if (dentro(v.pts, x, y)) return v.num;
  }
  return null;
}

/* Disegno di una pianta su un contesto.
   vista = {s, tx, ty}: schermo = (x*s + tx, -y*s + ty), in pixel CSS; dpr = densità. */
function disegnaPianta(ctx, pr, vista, w, h, dpr, opz = {}) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  if (!pr) return;
  const { s, tx, ty } = vista;
  ctx.setTransform(s * dpr, 0, 0, -s * dpr, tx * dpr, ty * dpr);
  ctx.fillStyle = "#f4f7fb"; ctx.fill(pr.tuttiVani);
  if (opz.evidenzia && opz.evidenzia.size) {
    ctx.fillStyle = "rgba(255,193,7,.35)";
    for (const v of pr.vani) if (opz.evidenzia.has(v.num)) ctx.fill(v.path);
  }
  const k = opz.spessore || 1;
  ctx.lineCap = "round";
  for (const st of pr.strati) {
    ctx.lineWidth = (st.w * k) / s; ctx.strokeStyle = st.c; ctx.stroke(st.path);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // numeri dei locali quando la scala lo consente
  const fs = opz.fontLocali || 11;
  if (s * 100 >= (opz.sogliaEtichette || 7)) {
    ctx.font = `${fs}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#4a6fa5";
    for (const [num, p] of Object.entries(pr.pos)) {
      const X = p[0] * s + tx, Y = -p[1] * s + ty;
      if (X < -40 || X > w + 40 || Y < -20 || Y > h + 20) continue;
      ctx.fillText(num, X, Y);
    }
  }
}
function disegnaPallini(ctx, punti, vista, dpr, r = 14) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `bold ${Math.round(r * 0.95)}px system-ui, sans-serif`;
  for (const p of punti) {
    const X = p.x * vista.s + vista.tx, Y = -p.y * vista.s + vista.ty;
    ctx.beginPath(); ctx.arc(X, Y, r, 0, Math.PI * 2);
    ctx.fillStyle = COLORE_URG[p.urgenza] || COLORE_URG.programma; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.fillText(String(p.n), X, Y + 1);
  }
}
function vistaAdattata(box, w, h, margine = 20) {
  const bw = box[2] - box[0], bh = box[3] - box[1];
  const s = Math.min((w - 2 * margine) / bw, (h - 2 * margine) / bh);
  return { s, tx: (w - bw * s) / 2 - box[0] * s, ty: (h + bh * s) / 2 + box[1] * s };
}

/* ------------------------------------------------------------------ vista: elenco */
async function vistaElenco() {
  $("#titolo").textContent = "Sopralluoghi";
  $("#kit-stato").textContent = descriviKit();
  const tutti = (await DB.all("sop")).sort((a, b) => (b.data + b.ora).localeCompare(a.data + a.ora));
  const ul = $("#lista-sop"); ul.innerHTML = "";
  $("#lista-vuota").hidden = tutti.length > 0;
  const soglia = Date.now() - GIORNI_AVVISO * 864e5;
  let daEsportare = 0;
  for (const s of tutti) {
    const esportato = s.esportato && s.esportato >= s.modificato;
    if (!esportato && s.punti.length && new Date(s.creato).getTime() < soglia) daEsportare++;
    const li = document.createElement("li");
    li.innerHTML = `<div class="testo">
        <div class="titolo">${esc(dataIt(s.data))} ${esc(s.ora)} — ${esc(s.luogo || "senza luogo")}</div>
        <div class="sotto">${s.punti.length} punti · ${esc(s.motivo || "")}</div></div>
      <span class="stato ${esportato ? "ok" : ""}">${esportato ? "esportato" : "da esportare"}</span>`;
    li.onclick = () => vai("sop", { id: s.id });
    ul.appendChild(li);
  }
  const av = $("#avviso-export");
  av.hidden = !daEsportare;
  av.textContent = `${daEsportare} sopralluog${daEsportare === 1 ? "o" : "hi"} con punti non esportat${daEsportare === 1 ? "o" : "i"} da più di ${GIORNI_AVVISO} giorni: esportali e copiali sul PC dell'ufficio.`;
  // impostazioni
  $("#imp-redattore").value = imp.redattore;
  $("#imp-categorie").value = imp.categorie.join("\n");
  aggiornaMemoria();
}
async function aggiornaMemoria() {
  const av = $("#avviso-memoria");
  if (!navigator.storage) return;
  const pers = navigator.storage.persisted ? await navigator.storage.persisted() : true;
  av.hidden = pers;
  if (!pers) av.innerHTML = `La memoria dell'app non è ancora «persistente»: il telefono potrebbe cancellarla se manca spazio.
     <button class="btn piccolo-btn secondario" id="b-persist">Rendi persistente</button>
     <div class="piccolo">Se non diventa persistente, installa l'app sulla schermata Home (menu ⋮ di Chrome › Installa app) e riprova.</div>`;
  const b = $("#b-persist");
  if (b) b.onclick = async () => {
    const ok = await navigator.storage.persist();
    toast(ok ? "Memoria persistente attivata" : "Chrome non l'ha concessa: installa l'app e riprova");
    aggiornaMemoria();
  };
  if (navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    $("#mem-uso").textContent = `Spazio usato: ${(e.usage / 1048576).toFixed(1)} MB` +
      (e.quota ? ` su ${(e.quota / 1073741824).toFixed(1)} GB disponibili` : "") + ` · app v${APP_VERSIONE}`;
  }
}
$("#b-salva-imp").onclick = async () => {
  imp.redattore = $("#imp-redattore").value.trim();
  imp.categorie = $("#imp-categorie").value.split("\n").map((x) => x.trim()).filter(Boolean);
  if (!imp.categorie.length) imp.categorie = CATEGORIE_BASE.slice();
  await DB.put("conf", imp, "imp");
  toast("Impostazioni salvate");
};
$("#b-nuovo").onclick = async () => {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    const m = statoKit.meta;
    sop = {
      id: nuovoId(), creato: new Date().toISOString(), modificato: null, esportato: null,
      data: oggiIso(), ora: oraAdesso(), immobile: m && m.immobili && m.immobili[0] ? m.immobili[0].id : "",
      luogo: "", motivo: "", lavoro: "", ticket: "", presenti: "", impresa: "", redattore: imp.redattore,
      piano: "", punti: [],
    };
    await salvaSop();
    vai("testa", { id: sop.id, nuovo: true });
  } catch (e) { errore(e); }
};

/* ------------------------------------------------------------------ vista: intestazione */
function vistaTesta() {
  $("#titolo").textContent = "Dati del sopralluogo";
  const f = $("#f-testa"), m = statoKit.meta || {};
  const imm = f.immobile;
  imm.innerHTML = (m.immobili || []).map((i) => `<option value="${esc(i.id)}">${esc(i.nome)}</option>`).join("") ||
    `<option value="">— nessun kit —</option>`;
  f.lavoro.innerHTML = `<option value="">— nessuno —</option>` + (m.lavori || []).map((l) =>
    `<option value="${esc(l.id)}">${esc((l.codice ? l.codice + " — " : "") + l.oggetto)}</option>`).join("");
  const riempiTicket = () => {
    f.ticket.innerHTML = `<option value="">— nessuno —</option>` + (m.ticket || [])
      .filter((t) => !t.immobile || !imm.value || String(t.immobile) === imm.value)
      .map((t) => `<option value="${esc(t.numero)}">${esc(t.numero + (t.locale ? " · " + t.locale : "") + " — " + (t.descrizione || ""))}</option>`).join("");
    f.ticket.value = sop.ticket || "";
  };
  for (const k of ["data", "ora", "luogo", "motivo", "presenti", "impresa", "redattore"]) f[k].value = sop[k] || "";
  imm.value = sop.immobile; riempiTicket();
  imm.onchange = riempiTicket;
  f.lavoro.value = sop.lavoro || "";
  // valori non più presenti nel kit: li conservo
  if (sop.lavoro && f.lavoro.value !== String(sop.lavoro)) f.lavoro.add(new Option(sop.lavoroTesto || sop.lavoro, sop.lavoro, true, true));
  if (sop.ticket && f.ticket.value !== String(sop.ticket)) f.ticket.add(new Option(sop.ticketTesto || sop.ticket, sop.ticket, true, true));
}
$("#f-testa").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  for (const k of ["data", "ora", "luogo", "motivo", "presenti", "impresa", "redattore", "lavoro", "ticket"]) sop[k] = f[k].value.trim();
  const cambioImm = String(sop.immobile) !== f.immobile.value;
  sop.immobile = f.immobile.value;
  sop.immobileTesto = f.immobile.selectedOptions[0] ? f.immobile.selectedOptions[0].text : "";
  sop.lavoroTesto = sop.lavoro ? f.lavoro.selectedOptions[0].text : "";
  sop.ticketTesto = sop.ticket ? f.ticket.selectedOptions[0].text : "";
  if (cambioImm) sop.piano = "";
  await salvaSop();
  aggiornaPianiKit();
  const st = history.state || {};
  if (st.nuovo) { history.replaceState({ vista: "sop", id: sop.id }, ""); await disegnaVista("sop", { id: sop.id }); }
  else history.back();
};

/* ------------------------------------------------------------------ vista: sopralluogo con pianta */
const P = { pr: null, vista: null, dpr: 1, w: 0, h: 0, prov: null, ptr: new Map(), g: null, raf: 0 };
const canvas = $("#pianta");

async function vistaSop() {
  $("#titolo").textContent = `${dataIt(sop.data)} ${sop.ora} — ${sop.luogo || "sopralluogo"}`;
  $("#sop-riassunto").textContent = [sop.immobileTesto, sop.motivo].filter(Boolean).join(" · ") || "Dati del sopralluogo da completare";
  const sel = $("#sel-piano");
  sel.innerHTML = statoKit.piani.length
    ? statoKit.piani.map((p) => `<option value="${esc(p.codice)}">${esc(p.nome || nomePiano(p.codice))}${p.mancante ? " (manca)" : ""}</option>`).join("")
    : `<option value="">— nessuna pianta —</option>`;
  if (!sop.piano && statoKit.piani.length) {
    const pt = statoKit.piani.find((p) => /terra/i.test(p.codice)) || statoKit.piani[0];
    sop.piano = pt.codice;
  }
  sel.value = sop.piano || "";
  P.prov = null;
  mostra("sop");
  await caricaPiantaCorrente(true);
  elencoPunti();
}
$("#sel-piano").onchange = async (e) => { sop.piano = e.target.value; P.prov = null; await salvaSop(); await caricaPiantaCorrente(true); };
$("#b-mod-testa").onclick = () => vai("testa", { id: sop.id });

async function caricaPiantaCorrente(adatta) {
  const msg = $("#pianta-msg");
  P.pr = null; msg.textContent = "";
  if (!sop.piano) {
    msg.textContent = statoKit.meta ? "Nessuna pianta per questo immobile." :
      "Carica il kit per avere le piante. Intanto puoi aggiungere punti senza pianta.";
  } else {
    try { P.pr = await pianta(sop.immobile, sop.piano); } catch (e) { console.error(e); }
    if (!P.pr) msg.textContent = "Pianta non disponibile: ricarica il kit.";
  }
  dimensiona();
  if (P.pr && (adatta || !P.vista)) P.vista = vistaAdattata(P.pr.box, P.w, P.h);
  ridisegna();
}
function dimensiona() {
  const r = canvas.getBoundingClientRect();
  P.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  P.w = r.width; P.h = r.height;
  canvas.width = Math.round(r.width * P.dpr); canvas.height = Math.round(r.height * P.dpr);
}
new ResizeObserver(() => { if (!$("#v-sop").hidden && P.w !== canvas.getBoundingClientRect().width) { const v = P.vista; dimensiona(); P.vista = v; ridisegna(); } }).observe(canvas);

function ridisegna() {
  if (P.raf) return;
  P.raf = requestAnimationFrame(() => {
    P.raf = 0;
    const ctx = canvas.getContext("2d");
    const punti = sop ? sop.punti.filter((p) => p.piano === sop.piano && p.x != null) : [];
    const ev = new Set(punti.map((p) => p.locale).filter(Boolean));
    if (P.prov && P.prov.locale) ev.add(P.prov.locale);
    disegnaPianta(ctx, P.pr, P.vista || { s: 1, tx: 0, ty: 0 }, P.w, P.h, P.dpr, { evidenzia: ev });
    if (!P.pr) return;
    disegnaPallini(ctx, punti, P.vista, P.dpr);
    if (P.prov) disegnaProvvisorio(ctx);
  });
}
function disegnaProvvisorio(ctx) {
  const X = P.prov.x * P.vista.s + P.vista.tx, Y = -P.prov.y * P.vista.s + P.vista.ty;
  ctx.setTransform(P.dpr, 0, 0, P.dpr, 0, 0);
  ctx.strokeStyle = "#1f3a5f"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(X, Y, 12, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(X - 20, Y); ctx.lineTo(X + 20, Y); ctx.moveTo(X, Y - 20); ctx.lineTo(X, Y + 20); ctx.stroke();
  // fumetto con il locale e il pulsante
  const testo = P.prov.locale ? "Locale " + P.prov.locale : "Locale non riconosciuto";
  ctx.font = "700 15px system-ui, sans-serif";
  const tb = ctx.measureText("＋ Aggiungi punto qui").width;
  ctx.font = "600 14px system-ui, sans-serif";
  const tw = ctx.measureText(testo).width, bw = Math.max(tw, tb) + 28, bh = 58;
  let bx = Math.min(Math.max(X - bw / 2, 6), P.w - bw - 52), by = Y - bh - 26;
  if (by < 6) by = Y + 26;
  P.prov.btn = { x: bx, y: by, w: bw, h: bh };
  ctx.fillStyle = "rgba(31,58,95,.95)"; arrotondato(ctx, bx, by, bw, bh, 8); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(testo, bx + bw / 2, by + 17);
  ctx.font = "700 15px system-ui, sans-serif"; ctx.fillStyle = "#ffd54f";
  ctx.fillText("＋ Aggiungi punto qui", bx + bw / 2, by + 40);
}
function arrotondato(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/* gesti: un dito sposta, due dita ingrandiscono, tocco = punto */
function posEvento(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
canvas.addEventListener("pointerdown", (e) => {
  if (!P.pr) return;
  canvas.setPointerCapture(e.pointerId);
  const p = posEvento(e);
  P.ptr.set(e.pointerId, p);
  if (P.ptr.size === 1) P.g = { tipo: "uno", x0: p.x, y0: p.y, t0: Date.now(), v0: { ...P.vista }, mosso: false, multi: false };
  else if (P.ptr.size === 2) {
    const [a, b] = [...P.ptr.values()];
    P.g = { tipo: "due", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: { ...P.vista }, multi: true };
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (!P.ptr.has(e.pointerId) || !P.g) return;
  P.ptr.set(e.pointerId, posEvento(e));
  if (P.g.tipo === "uno" && P.ptr.size === 1) {
    const p = P.ptr.get(e.pointerId);
    const dx = p.x - P.g.x0, dy = p.y - P.g.y0;
    if (Math.hypot(dx, dy) > 8) P.g.mosso = true;
    if (P.g.mosso) { P.vista = { ...P.g.v0, tx: P.g.v0.tx + dx, ty: P.g.v0.ty + dy }; ridisegna(); }
  } else if (P.g.tipo === "due" && P.ptr.size >= 2) {
    const [a, b] = [...P.ptr.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    zoomVerso(P.g.v0, P.g.m0, m, d / P.g.d0);
  }
});
function fineTocco(e) {
  if (!P.ptr.has(e.pointerId)) return;
  const g = P.g;
  P.ptr.delete(e.pointerId);
  if (e.type === "pointerup" && g && g.tipo === "uno" && !g.mosso && !g.multi && Date.now() - g.t0 < 700) tocco(posEvento(e));
  if (P.ptr.size === 1 && g && g.tipo === "due") {
    const [p] = [...P.ptr.values()];
    P.g = { tipo: "uno", x0: p.x, y0: p.y, t0: 0, v0: { ...P.vista }, mosso: true, multi: true };
  }
  if (P.ptr.size === 0) P.g = null;
}
canvas.addEventListener("pointerup", fineTocco);
canvas.addEventListener("pointercancel", fineTocco);
canvas.addEventListener("wheel", (e) => {
  if (!P.pr) return; e.preventDefault();
  const p = posEvento(e); zoomVerso(P.vista, p, p, Math.exp(-e.deltaY / 300));
}, { passive: false });
function zoomVerso(v0, m0, m, fattore) {
  const s = Math.min(Math.max(v0.s * fattore, 0.002), 3);
  const wx = (m0.x - v0.tx) / v0.s, wy = -(m0.y - v0.ty) / v0.s;     // punto del mondo sotto m0
  P.vista = { s, tx: m.x - wx * s, ty: m.y + wy * s };
  ridisegna();
}
$("#z-piu").onclick = () => P.pr && zoomVerso(P.vista, { x: P.w / 2, y: P.h / 2 }, { x: P.w / 2, y: P.h / 2 }, 1.6);
$("#z-meno").onclick = () => P.pr && zoomVerso(P.vista, { x: P.w / 2, y: P.h / 2 }, { x: P.w / 2, y: P.h / 2 }, 1 / 1.6);
$("#z-tutto").onclick = () => { if (P.pr) { P.vista = vistaAdattata(P.pr.box, P.w, P.h); ridisegna(); } };

function tocco(p) {
  // 1) pulsante del fumetto provvisorio
  const b = P.prov && P.prov.btn;
  if (b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { creaPunto(P.prov); return; }
  // 2) pallino esistente
  const v = P.vista;
  let vicino = null, dmin = 22;
  for (const pt of sop.punti) {
    if (pt.piano !== sop.piano || pt.x == null) continue;
    const d = Math.hypot(pt.x * v.s + v.tx - p.x, -pt.y * v.s + v.ty - p.y);
    if (d < dmin) { dmin = d; vicino = pt; }
  }
  if (vicino) { vai("punto", { id: sop.id, n: vicino.n }); return; }
  // 3) nuova posizione provvisoria
  const x = Math.round((p.x - v.tx) / v.s), y = Math.round(-(p.y - v.ty) / v.s);
  P.prov = { x, y, locale: trovaLocale(P.pr, x, y) };
  ridisegna();
}
async function creaPunto(pos) {
  const n = sop.punti.reduce((a, p) => Math.max(a, p.n), 0) + 1;
  const pt = {
    n, piano: pos ? sop.piano : (sop.piano || ""), x: pos ? pos.x : null, y: pos ? pos.y : null,
    locale: pos ? pos.locale || "" : "", localeAuto: pos ? pos.locale || "" : "",
    nota: "", categoria: "", urgenza: "programma", foto: [], creato: new Date().toISOString(),
  };
  sop.punti.push(pt); P.prov = null;
  await salvaSop();
  vai("punto", { id: sop.id, n });
}
$("#b-punto-libero").onclick = () => creaPunto(null);

function elencoPunti() {
  const ul = $("#lista-punti"); ul.innerHTML = "";
  for (const pt of sop.punti) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="pallino ${pt.urgenza === "urgente" ? "urgente" : ""}">${pt.n}</span>
      <div class="testo"><div class="titolo">${esc(pt.locale ? (/^\d/.test(pt.locale) ? "Locale " : "") + pt.locale : "Locale non indicato")}
        <span class="piccolo">· ${esc(pt.x == null ? "senza posizione" : nomePiano(pt.piano))}</span></div>
        <div class="sotto">${esc([pt.categoria, pt.nota].filter(Boolean).join(" — ") || "nessuna nota")}</div></div>
      <span class="piccolo">${pt.foto.length} 📷</span>`;
    li.onclick = () => vai("punto", { id: sop.id, n: pt.n });
    ul.appendChild(li);
  }
}
$("#b-elimina-sop").onclick = async () => {
  const esp = sop.esportato && sop.esportato >= sop.modificato;
  if (!confirm(esp ? "Eliminare questo sopralluogo dal telefono? (è già stato esportato)" :
    "ATTENZIONE: questo sopralluogo NON è stato esportato. Eliminarlo definitivamente con tutte le foto?")) return;
  for (const f of await DB.fotoDi(sop.id)) await DB.del("foto", f.id);
  await DB.del("sop", sop.id);
  sop = null; history.back();
};

/* ------------------------------------------------------------------ vista: punto */
function puntoCorrente() { return sop.punti.find((p) => p.n === puntoAperto); }
function vistaPunto(n) {
  puntoAperto = Number(n);
  const pt = puntoCorrente();
  if (!pt) { history.back(); return; }
  $("#titolo").textContent = "Punto " + pt.n;
  $("#pt-titolo").textContent = `Punto ${pt.n}`;
  $("#pt-piano").textContent = nomePiano(pt.piano) + (pt.x == null ? " · senza posizione" : "");
  $("#pt-locale").value = pt.locale || "";
  $("#pt-locale-nota").textContent = pt.localeAuto ? `Riconosciuto dalla pianta: ${pt.localeAuto}` : "";
  $("#pt-nota").value = pt.nota || "";
  const cats = imp.categorie.slice();
  if (pt.categoria && !cats.includes(pt.categoria)) cats.push(pt.categoria);
  $("#pt-categoria").innerHTML = `<option value="">— scegli —</option>` + cats.map((c) => `<option>${esc(c)}</option>`).join("");
  $("#pt-categoria").value = pt.categoria || "";
  urgenzaUI(pt.urgenza);
  fotoUI();
}
function urgenzaUI(u) { for (const b of $$("#pt-urgenza button")) b.classList.toggle("attivo", b.dataset.u === u); }
for (const b of $$("#pt-urgenza button")) b.onclick = () => { puntoCorrente().urgenza = b.dataset.u; urgenzaUI(b.dataset.u); salvaCampiPunto(); };

let salvaTimer = 0;
function salvaCampiPunto() {
  const pt = puntoCorrente(); if (!pt) return;
  pt.locale = $("#pt-locale").value.trim();
  pt.nota = $("#pt-nota").value.trim();
  pt.categoria = $("#pt-categoria").value;
  clearTimeout(salvaTimer);
  salvaTimer = setTimeout(() => salvaSop().catch(errore), 300);
}
for (const s of ["#pt-locale", "#pt-nota"]) $(s).addEventListener("input", salvaCampiPunto);
$("#pt-categoria").onchange = salvaCampiPunto;
$("#b-salva-punto").onclick = async () => { salvaCampiPunto(); clearTimeout(salvaTimer); await salvaSop(); history.back(); };
$("#b-elimina-punto").onclick = async () => {
  const pt = puntoCorrente();
  if (!confirm(`Eliminare il punto ${pt.n}` + (pt.foto.length ? ` e le sue ${pt.foto.length} foto?` : "?"))) return;
  for (const id of pt.foto) await DB.del("foto", id);
  sop.punti = sop.punti.filter((p) => p !== pt);
  sop.punti.sort((a, b) => a.n - b.n).forEach((p, i) => (p.n = i + 1));   // numerazione continua
  await salvaSop();
  history.back();
};

const urlFoto = new Map();
async function fotoUI() {
  const pt = puntoCorrente(), box = $("#pt-foto");
  box.innerHTML = "";
  for (const u of urlFoto.values()) URL.revokeObjectURL(u);
  urlFoto.clear();
  for (const [i, id] of pt.foto.entries()) {
    const f = await DB.get("foto", id);
    if (!f) continue;
    const u = URL.createObjectURL(f.blob); urlFoto.set(id, u);
    const d = document.createElement("div");
    d.innerHTML = `<img src="${u}" alt=""><span>${nomePunto(pt.n)}_${lettera(i)}</span><button aria-label="Elimina foto">✕</button>`;
    d.querySelector("img").onclick = () => window.open(u, "_blank");
    d.querySelector("button").onclick = async () => {
      if (!confirm("Eliminare questa foto?")) return;
      await DB.del("foto", id); pt.foto = pt.foto.filter((x) => x !== id); await salvaSop(); fotoUI();
    };
    box.appendChild(d);
  }
}
async function aggiungiFoto(files) {
  const pt = puntoCorrente(); if (!pt || !files.length) return;
  salvaCampiPunto();
  try {
    let i = 0;
    for (const file of files) {
      attesa(`Elaborazione foto ${++i} di ${files.length}…`);
      const { blob, w, h } = await preparaFoto(file);
      const id = nuovoId();
      await DB.put("foto", { id, sop: sop.id, blob, w, h, scatto: file.lastModified || Date.now() });
      pt.foto.push(id);
      await salvaSop();
    }
    attesa(false); fotoUI();
  } catch (e) { errore(e); }
}
$("#in-foto-cam").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; aggiungiFoto(f); };
$("#in-foto-gal").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; aggiungiFoto(f); };

async function apriImmagine(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (_) {
    const u = URL.createObjectURL(file);
    try { const im = new Image(); im.src = u; await im.decode(); return im; } finally { setTimeout(() => URL.revokeObjectURL(u), 1000); }
  }
}
async function preparaFoto(file) {
  const im = await apriImmagine(file);
  const w0 = im.width, h0 = im.height, k = Math.min(1, FOTO_LATO / Math.max(w0, h0));
  const w = Math.round(w0 * k), h = Math.round(h0 * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.drawImage(im, 0, 0, w, h);
  if (im.close) im.close();
  // data e ora impresse (dello scatto se il file la porta, altrimenti adesso)
  const d = new Date(file.lastModified || Date.now());
  const testo = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fs = Math.max(16, Math.round(Math.max(w, h) * 0.024));
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  const tw = ctx.measureText(testo).width, m = Math.round(fs * 0.45);
  ctx.fillStyle = "rgba(0,0,0,.55)"; ctx.fillRect(w - tw - 3 * m, h - fs - 3 * m, tw + 2 * m, fs + 2 * m);
  ctx.fillStyle = "#ffd54f"; ctx.textBaseline = "top"; ctx.fillText(testo, w - tw - 2 * m, h - fs - 2 * m + 1);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", FOTO_QUALITA));
  return { blob, w, h };
}

/* ------------------------------------------------------------------ uscita: piante con pallini, PDF, zip */
async function immaginePianta(piano, larg = 2200) {
  const pr = await pianta(sop.immobile, piano);
  if (!pr) return null;
  const bw = pr.box[2] - pr.box[0], bh = pr.box[3] - pr.box[1];
  const marg = 40, w = larg, h = Math.round((bw ? (bh / bw) : 0.7) * (w - 2 * marg) + 2 * marg + 50);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  const v = vistaAdattata(pr.box, w, h - 50, marg);
  v.ty += 50;
  const punti = sop.punti.filter((p) => p.piano === piano && p.x != null);
  disegnaPianta(ctx, pr, v, w, h, 1, {
    evidenzia: new Set(punti.map((p) => p.locale).filter(Boolean)), spessore: 1.3, fontLocali: 13, sogliaEtichette: 5,
  });
  disegnaPallini(ctx, punti, v, 1, 17);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#1f3a5f"; ctx.font = "bold 30px system-ui, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "top";
  ctx.fillText(`${sop.immobileTesto || ""} — ${nomePiano(piano)}`, marg, 16);
  ctx.font = "22px system-ui, sans-serif"; ctx.textAlign = "right"; ctx.fillStyle = "#555";
  ctx.fillText(`Sopralluogo del ${dataIt(sop.data)} · ● arancio = da programmare  ● rosso = urgente`, w - marg, 20);
  return await new Promise((ok) => c.toBlob(ok, "image/png"));
}

function nomiFoto() {     // id foto → nome file nello zip
  const m = new Map();
  for (const pt of sop.punti) pt.foto.forEach((id, i) => m.set(id, `${nomePunto(pt.n)}_${lettera(i)}.jpg`));
  return m;
}
async function costruisciPdf(piante, foto, nomi) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, H = 297, M = 18, LW = W - 2 * M;
  let y = M;
  const nuovaPagina = () => { doc.addPage(); y = M; };
  const serve = (h) => { if (y + h > H - 18) nuovaPagina(); };
  const riga = (etich, val) => {
    if (!val) return;
    doc.setFont("helvetica", "bold"); doc.setFontSize(10);
    doc.text(etich, M, y);
    doc.setFont("helvetica", "normal");
    const t = doc.splitTextToSize(String(val), LW - 38);
    doc.text(t, M + 38, y);
    y += Math.max(1, t.length) * 4.6 + 1.6;
  };
  doc.setFont("helvetica", "bold"); doc.setFontSize(15);
  doc.text("VERBALE DI SOPRALLUOGO", W / 2, y + 2, { align: "center" }); y += 12;
  riga("Immobile", sop.immobileTesto);
  riga("Data e ora", `${dataIt(sop.data)}, ore ${sop.ora}`);
  riga("Luogo / zona", sop.luogo);
  riga("Motivo", sop.motivo);
  riga("Lavoro", sop.lavoroTesto);
  riga("Ticket", sop.ticketTesto);
  riga("Presenti", sop.presenti);
  riga("Impresa", sop.impresa);
  y += 3;
  doc.setFont("helvetica", "bold"); doc.setFontSize(12);
  doc.text(`Punti rilevati (${sop.punti.length})`, M, y); y += 6;
  // tabella
  const col = [{ t: "N.", w: 9 }, { t: "Piano / locale", w: 34 }, { t: "Categoria", w: 34 }, { t: "Urgenza", w: 24 }, { t: "Descrizione", w: LW - 101 }];
  const testata = () => {
    doc.setFillColor(31, 58, 95); doc.rect(M, y - 4, LW, 6.5, "F");
    doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(9);
    let x = M + 1.5; for (const c of col) { doc.text(c.t, x, y); x += c.w; }
    doc.setTextColor(0); y += 5;
  };
  testata();
  doc.setFontSize(9);
  for (const pt of sop.punti) {
    const celle = [
      String(pt.n),
      `${pt.x == null ? "" : nomePiano(pt.piano)}${pt.locale ? (pt.x == null ? "" : "\n") + (/^\d/.test(pt.locale) ? "locale " : "") + pt.locale : ""}` || "-",
      pt.categoria || "-",
      URGENZE[pt.urgenza] || "",
      (pt.nota || "-") + (pt.foto.length ? `\nFoto: ${pt.foto.map((id) => nomi.get(id).replace(".jpg", "")).join(", ")}` : ""),
    ].map((t, i) => doc.splitTextToSize(t, col[i].w - 3));
    const h = Math.max(...celle.map((c) => c.length)) * 3.9 + 2.5;
    if (y + h > H - 18) { nuovaPagina(); testata(); doc.setFontSize(9); }
    let x = M + 1.5;
    doc.setFont("helvetica", "normal");
    celle.forEach((c, i) => {
      if (i === 3 && pt.urgenza === "urgente") { doc.setTextColor(198, 40, 40); doc.setFont("helvetica", "bold"); }
      doc.text(c, x, y); doc.setTextColor(0); doc.setFont("helvetica", "normal"); x += col[i].w;
    });
    y += h - 3.5;
    doc.setDrawColor(200); doc.line(M, y, M + LW, y); y += 4.2;
  }
  // firma
  serve(30); y += 8;
  doc.setFontSize(10);
  doc.text("Letto, confermato e sottoscritto.", M, y); y += 10;
  doc.text("Il redattore", W - M - 60, y); y += 5;
  doc.setFont("helvetica", "bold"); doc.text(sop.redattore || "", W - M - 60, y); doc.setFont("helvetica", "normal");
  y += 12; doc.line(W - M - 60, y, W - M, y);
  if (sop.presenti) { y -= 17; doc.text("I presenti", M, y); y += 17; doc.line(M, y, M + 60, y); }

  // piante
  for (const { piano, blob } of piante) {
    doc.addPage();
    const im = await createImageBitmap(blob);
    const k = Math.min(LW / im.width, (H - 2 * M - 8) / im.height);
    const dati = new Uint8Array(await blob.arrayBuffer());
    doc.setFont("helvetica", "bold"); doc.setFontSize(12);
    doc.text(`Planimetria — ${nomePiano(piano)}`, M, M);
    doc.addImage(dati, "PNG", M, M + 5, im.width * k, im.height * k, undefined, "FAST");
    im.close();
  }
  // allegato fotografico: due foto per pagina
  const elenco = [];
  for (const pt of sop.punti) for (const id of pt.foto) if (foto.has(id)) elenco.push({ pt, f: foto.get(id), nome: nomi.get(id) });
  if (elenco.length) {
    const slotH = (H - 2 * M - 10) / 2;
    elenco.forEach((e, i) => {
      if (i % 2 === 0) {
        doc.addPage();
        doc.setFont("helvetica", "bold"); doc.setFontSize(12);
        doc.text("Allegato fotografico", M, M);
      }
      const y0 = M + 6 + (i % 2) * slotH;
      const didasc = `${e.nome.replace(".jpg", "")} — Punto ${e.pt.n}, ${nomePiano(e.pt.piano)}${e.pt.locale ? ", locale " + e.pt.locale : ""}` +
        (e.pt.nota ? ": " + e.pt.nota : "");
      doc.setFont("helvetica", "normal"); doc.setFontSize(9);
      const t = doc.splitTextToSize(didasc, LW).slice(0, 2);
      const maxH = slotH - 6 - t.length * 4;
      const k = Math.min(LW / e.f.w, maxH / e.f.h);
      const iw = e.f.w * k, ih = e.f.h * k;
      doc.addImage(e.f.dati, "JPEG", M + (LW - iw) / 2, y0, iw, ih, undefined, "NONE");
      doc.text(t, M, y0 + ih + 4.5);
    });
  }
  // piè di pagina
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(120);
    doc.text(`Sopralluogo del ${dataIt(sop.data)} — ${sop.luogo || ""}`, M, H - 9);
    doc.text(`pag. ${i} di ${n}`, W - M, H - 9, { align: "right" });
    doc.setTextColor(0);
  }
  return doc.output("blob");
}
async function preparaUscita() {
  clearTimeout(salvaTimer);
  const nomi = nomiFoto();
  attesa("Preparazione delle piante…");
  const pianiUsati = [...new Set(sop.punti.filter((p) => p.x != null && p.piano).map((p) => p.piano))];
  const piante = [];
  for (const piano of pianiUsati) { const b = await immaginePianta(piano); if (b) piante.push({ piano, blob: b }); }
  attesa("Lettura delle foto…");
  const foto = new Map();
  for (const f of await DB.fotoDi(sop.id)) if (nomi.has(f.id)) foto.set(f.id, { ...f, dati: new Uint8Array(await f.blob.arrayBuffer()) });
  attesa("Composizione del verbale PDF…");
  const pdf = await costruisciPdf(piante, foto, nomi);
  return { nomi, piante, foto, pdf };
}
function nomeBase() { return `Sopralluogo_${sop.data}_${sop.ora.replace(":", "")}`; }
function scarica(blob, nome) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = u; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
$("#b-pdf").onclick = async () => {
  try {
    const { pdf } = await preparaUscita(); attesa(false);
    scarica(pdf, nomeBase() + "_verbale.pdf");
  } catch (e) { errore(e); }
};
$("#b-esporta").onclick = async () => {
  try {
    if (!sop.punti.length && !confirm("Il sopralluogo non ha punti. Esportarlo comunque?")) return;
    const { nomi, piante, foto, pdf } = await preparaUscita();
    attesa("Creazione dello zip…");
    const zip = new JSZip();
    const dati = {
      formato: "sopralluogo", versione: 1, app: APP_VERSIONE, esportato: new Date().toISOString(),
      kit: statoKit.meta ? { generato: statoKit.meta.generato, demo: !!statoKit.meta.demo } : null,
      sopralluogo: {
        id: sop.id, data: sop.data, ora: sop.ora, immobile: sop.immobile, immobileTesto: sop.immobileTesto || "",
        luogo: sop.luogo, motivo: sop.motivo, idLavoro: sop.lavoro || null, lavoroTesto: sop.lavoroTesto || "",
        ticket: sop.ticket || null, ticketTesto: sop.ticketTesto || "", presenti: sop.presenti, impresa: sop.impresa,
        redattore: sop.redattore,
      },
      punti: sop.punti.map((p) => ({
        n: p.n, piano: p.piano || null, x_cm: p.x, y_cm: p.y, locale: p.locale || null, localeDallaPianta: p.localeAuto || null,
        categoria: p.categoria || null, urgenza: p.urgenza, nota: p.nota || "",
        foto: p.foto.filter((id) => foto.has(id)).map((id) => ({ file: "foto/" + nomi.get(id), larghezza: foto.get(id).w, altezza: foto.get(id).h, scatto: new Date(foto.get(id).scatto).toISOString() })),
      })),
      piante: piante.map((p) => "piante/" + p.piano + ".png"),
    };
    zip.file("sopralluogo.json", JSON.stringify(dati, null, 2));
    zip.file("verbale.pdf", pdf);
    for (const [id, f] of foto) zip.file("foto/" + nomi.get(id), f.dati);
    for (const p of piante) zip.file("piante/" + p.piano + ".png", p.blob);
    const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
    attesa(false);
    scarica(blob, nomeBase() + ".zip");
    sop.esportato = new Date(Date.now() + 1000).toISOString();
    await DB.put("sop", sop);
    toast("Zip salvato nella cartella Download del telefono", 4000);
  } catch (e) { errore(e); }
};

/* ------------------------------------------------------------------ avvio */
(async function avvio() {
  $("#versione").textContent = "v" + APP_VERSIONE;
  try {
    await DB.apri();
    const salvate = await DB.get("conf", "imp");
    if (salvate) imp = { ...imp, ...salvate };
    await caricaKitSalvato();
    history.replaceState({ vista: "elenco" }, "");
    await disegnaVista("elenco", {});
  } catch (e) { errore(e); }
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    // con una versione nuova del programma la pagina si ricarica da sola una volta
    const cePrima = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (cePrima) location.reload(); });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch((e) => console.warn("SW", e));
  }
})();
