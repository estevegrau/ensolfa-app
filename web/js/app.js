// EnSolFa per al navegador (iPad / iPhone / ordinador). Pantalles per nivells, com l'app Android:
// Grups › Grup (components, repertori i llistes) › Tema (partitures, info i diari) › Visor.
// Els grups funcionen a través del servidor segur d'EnSolFa: el navegador no té accés al Dropbox de l'administrador.

import { kv } from "./db.js";
import * as G from "./group.js";
import { findCode, join as serverJoin, startGroup, collect, COMPILACIO } from "./server.js";
import { openViewer } from "./viewer.js";
import * as A from "./audio.js";
import * as News from "./news.js";

const VERSIO = "01.00 web · 163";
const HELP_URL = "../ajuda.html#ipad";

// =====================================================================
// Utilitats de la interfície
// =====================================================================

/** Crea un element: h("div", {class: "x", onclick}, "text", fill…). Els textos no s'interpreten com a HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v; // només per a textos fixos del codi
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const $app = () => document.getElementById("app");

function toast(text, ms = 3000) {
  const t = h("div", { class: "toast" }, text);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add("visible"));
  setTimeout(() => {
    t.classList.remove("visible");
    setTimeout(() => t.remove(), 400);
  }, ms);
}

/** Diàleg propi. fields: [{name, label, value, placeholder, type, multiline, options}]. Retorna els valors o null. */
function dialog({ title, text, fields = [], ok = "D'acord", cancel = "Cancel·la", extra = null }) {
  return new Promise((resolve) => {
    const inputs = {};
    const close = (v) => {
      back.remove();
      resolve(v);
    };
    const body = fields.map((f) => {
      const inp = f.options
        ? h("select", {}, f.options.map(([v, t]) => h("option", { value: v }, t)))
        : f.multiline
          ? h("textarea", { rows: f.rows || 4, placeholder: f.placeholder || "", autocapitalize: f.caps || "off", autocorrect: f.caps ? "on" : "off", spellcheck: f.caps ? "true" : "false" })
          : f.type === "checkbox"
            ? h("input", { type: "checkbox" })
            : h("input", { type: f.type || "text", placeholder: f.placeholder || "", autocapitalize: f.caps || "sentences" });
      if (f.type === "checkbox") inp.checked = !!f.value;
      else inp.value = f.value || "";
      inputs[f.name] = inp;
      return f.type === "checkbox" ? h("label", { class: "check" }, inp, " ", f.label) : h("label", {}, h("span", {}, f.label), inp);
    });
    const submit = () => {
      const out = {};
      for (const [k, inp] of Object.entries(inputs)) out[k] = inp.type === "checkbox" ? inp.checked : inp.value;
      close(fields.length ? out : true);
    };
    const back = h(
      "div",
      { class: "modal-fons", onclick: (e) => e.target === back && cancel && close(null) },
      h(
        "form",
        { class: "modal", onsubmit: (e) => (e.preventDefault(), submit()) },
        title && h("h3", {}, title),
        text && h("p", { class: "modal-text" }, text),
        ...body,
        extra && extra(inputs, close),
        h(
          "div",
          { class: "modal-botons" },
          cancel && h("button", { type: "button", class: "sec", onclick: () => close(null) }, cancel),
          ok && h("button", { type: "submit" }, ok),
        ),
      ),
    );
    document.body.append(back);
    const first = back.querySelector("input:not([type=checkbox]),textarea");
    if (first && !("ontouchstart" in window)) setTimeout(() => first.focus(), 50);
  });
}

const confirmDialog = (title, text, ok = "Sí") => dialog({ title, text, ok });
const info = (title, text) => dialog({ title, text, cancel: null });

/** Llista d'opcions en un diàleg (com «choose» a Android). options = [[text, fn], …]. */
function choose(title, options, text = "") {
  const back = h("div", { class: "modal-fons", onclick: (e) => e.target === back && back.remove() });
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, title),
      text && h("p", { class: "modal-text petit" }, text),
      h("div", { class: "menu" }, options.filter(Boolean).map(([t, fn]) => h("button", { type: "button", onclick: () => (back.remove(), fn()) }, t))),
      h("div", { class: "modal-botons" }, h("button", { type: "button", class: "sec", onclick: () => back.remove() }, "Tanca")),
    ),
  );
  document.body.append(back);
}

/** Menú ⋮: options = [[text, fn], …]. */
function menu(options) {
  const back = h("div", { class: "menu-fons", onclick: () => back.remove() });
  const list = h(
    "div",
    { class: "menu" },
    options.filter(Boolean).map(([text, fn]) =>
      h("button", { onclick: (e) => (e.stopPropagation(), back.remove(), fn()) }, text),
    ),
  );
  back.append(list);
  document.body.append(back);
}

function busy(text) {
  const label = h("div", {}, text);
  const el = h("div", { class: "modal-fons" }, h("div", { class: "modal ocupat" }, h("div", { class: "roda" }), label));
  document.body.append(el);
  return { set: (t) => (label.textContent = t), close: () => el.remove() };
}

// ---------- Pila de pantalles ----------

const stack = [];

function show(screen) {
  stack.push(screen);
  render();
}

function back() {
  if (stack.length > 1) {
    stack.pop();
    render();
  }
}

async function render() {
  const s = stack[stack.length - 1];
  const root = $app();
  const header = h(
    "header",
    { class: "barra" },
    h("button", { class: "barra-boto", "aria-label": "Enrere", style: stack.length > 1 ? "" : "visibility:hidden", onclick: back }, "←"),
    h("h1", {}, s.title || "EnSolFa"),
    h("button", { class: "barra-boto", "aria-label": "Menú", onclick: () => menu([...(s.menu ? s.menu() : []), ...commonMenu()]) }, "⋮"),
  );
  const main = h("main", {}, h("div", { class: "carrega" }, "…"));
  root.replaceChildren(header, main);
  try {
    const content = await s.render();
    if (stack[stack.length - 1] !== s) return;
    header.querySelector("h1").textContent = s.title || "EnSolFa";
    main.replaceChildren(...[content].flat().filter(Boolean));
  } catch (e) {
    console.error(e);
    main.replaceChildren(h("div", { class: "targeta error" }, "Error: " + (e.message || e)));
  }
}

const rerender = () => render();

function commonMenu() {
  return [
    ["Ajustos", () => show(settingsScreen())],
    ["Ajuda", () => window.open(HELP_URL, "_blank")],
    ["Quant a EnSolFa", () => info("EnSolFa", `Versió ${VERSIO}.\nGestió musical integral per a grups de música.`)],
  ];
}

// ---------- Files i seccions (mateix aspecte que l'app Android) ----------

/** Franja groga de títol de secció. */
const band = (title, onclick = null) => h("div", { class: "franja" + (onclick ? " tocable" : ""), onclick, role: onclick ? "button" : null }, title.toUpperCase());

/** Indicació petita en gris. */
const hint = (text) => h("p", { class: "indicacio" }, text);

/**
 * Fila: títol (amb un text petit al costat, «tag»), subtítol i botons a la dreta.
 * highlight = groc i en negreta (p. ex. la particel·la assignada); dim = en gris; cls = classes extra.
 */
function row({ title, tag, sub, onclick, cls = "", right = null, highlight = false, dim = false }) {
  return h(
    "div",
    { class: `fila ${cls}${highlight ? " destacada" : ""}${dim ? " apagada" : ""}`, onclick, role: onclick ? "button" : null },
    h(
      "div",
      { class: "fila-text" },
      h("div", { class: "fila-titol" }, title, tag && h("small", { class: "fila-tag" }, tag)),
      sub && h("div", { class: "fila-sub" }, sub),
    ),
    right,
  );
}

/** Botó secundari petit («＋ Nou…»). */
const addButton = (text, onclick) => h("div", { class: "fila-boto" }, h("button", { type: "button", class: "petit-boto", onclick }, text));

const list = (...rows) => h("div", { class: "llista" }, ...rows);

/** Apartat d'una pantalla: franja groga i contingut (Ajustos). */
const section = (title, ...children) => h("div", { class: "apartat" }, band(title), ...children);

function ago(ms) {
  if (!ms) return "mai";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "ara mateix";
  if (m < 60) return `fa ${m} min`;
  const hh = Math.round(m / 60);
  if (hh < 24) return `fa ${hh} h`;
  return new Date(ms).toLocaleDateString("ca");
}

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isIphone = () => /iPhone|iPod/.test(navigator.userAgent);
const deviceWord = () => (isIphone() ? "l'iPhone" : "l'iPad");
const isStandalone = () => window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// =====================================================================
// Perfil (Ajustos)
// =====================================================================

async function profile() {
  return kv.get("perfil", { nom: "", correu: "", telefon: "", compartirTelefon: true, instruments: "", mitja: "" });
}

const MEDIA = [["", "Sense preferència"], ["whatsapp", "WhatsApp"], ["sms", "SMS"], ["correu", "Correu electrònic"], ["trucada", "Trucada"]];

/** Perfil complet: nom i correu (com Profile.isComplete a Android; sense contrasenya des de l'11/12/2026). */
async function profileComplete() {
  const p = await profile();
  return !!(p.nom && p.correu);
}

/** Primera vegada: qui ets. */
async function onboarding() {
  const p = await profile();
  let msg = "Abans de començar, digues qui ets. Aquestes dades es posen a la teva fitxa quan t'uneixes a un grup o en crees un.";
  for (;;) {
    const r = await dialog({
      title: "Et donem la benvinguda a EnSolFa",
      text: msg,
      fields: [
        { name: "nom", label: "Nom (com et coneixen al grup)", value: p.nom, caps: "words" },
        { name: "correu", label: "Correu", value: p.correu, type: "email", caps: "off" },
        { name: "telefon", label: "Telèfon (opcional)", value: p.telefon, type: "tel" },
        { name: "mitja", label: "Com prefereixes que et contactin", options: MEDIA },
        { name: "instruments", label: "Instruments que toques (opcional)", value: p.instruments, caps: "sentences" },
      ],
      ok: "Comença",
      cancel: null,
    });
    Object.assign(p, { nom: r.nom.trim(), correu: r.correu.trim(), telefon: r.telefon.trim(), mitja: r.mitja, instruments: r.instruments.trim() });
    if (!p.nom || !p.correu) msg = "Cal el nom i el correu.";
    else {
      await kv.set("perfil", p);
      return;
    }
  }
}

function settingsScreen() {
  return {
    title: "Ajustos",
    async render() {
      const p = await profile();
      const allScores = await kv.get("baixaTot", false);
      const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => null) : null;
      const persisted = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => false) : false;
      const f = (name, label, type = "text") => {
        const inp = h("input", { type, value: p[name] || "", autocapitalize: type === "text" ? "words" : "off" });
        inp.onchange = async () => {
          p[name] = inp.value.trim();
          await kv.set("perfil", p);
          toast("Desat");
        };
        return h("label", {}, h("span", {}, label), inp);
      };
      const share = h("input", { type: "checkbox" });
      share.checked = p.compartirTelefon !== false;
      share.onchange = async () => {
        p.compartirTelefon = share.checked;
        await kv.set("perfil", p);
      };
      const all = h("input", { type: "checkbox" });
      all.checked = allScores;
      all.onchange = async () => kv.set("baixaTot", all.checked);
      const mb = (b) => (b / 1048576).toFixed(0) + " MB";
      return [
        section(
          "El meu perfil",
          h(
            "div",
            { class: "targeta formulari" },
            f("nom", "Nom"),
            f("correu", "Correu", "email"),
            f("telefon", "Telèfon", "tel"),
            h("label", { class: "check" }, share, " Comparteix el telèfon amb el grup"),
            f("instruments", "Instruments que toques"),
            (() => {
              const sel = h("select", {}, MEDIA.map(([v, t]) => h("option", { value: v }, t)));
              sel.value = p.mitja || "";
              sel.onchange = async () => {
                p.mitja = sel.value;
                await kv.set("perfil", p);
                toast("Desat");
              };
              return h("label", {}, h("span", {}, "Com prefereixes que et contactin"), sel);
            })(),
            h("p", { class: "petit" }, "Aquestes dades es posen a la teva fitxa quan t'uneixes a un grup o en crees un."),
          ),
        ),
        section(
          "Partitures",
          h(
            "div",
            { class: "targeta formulari" },
            h("label", { class: "check" }, all, " Baixa totes les partitures i els àudios en sincronitzar (per tocar sense connexió)"),
            est && h("p", { class: "petit" }, `Espai utilitzat: ${mb(est.usage || 0)}${est.quota ? " de " + mb(est.quota) : ""}.`),
            h(
              "p",
              { class: "petit" },
              persisted
                ? "El navegador conservarà les dades d'EnSolFa."
                : isIos() && !isStandalone()
                  ? "Desa EnSolFa a la pantalla d'inici: si no, Safari pot esborrar les dades si no l'obres en 7 dies."
                  : "",
            ),
          ),
        ),
        section(
          "Seguretat",
          h(
            "div",
            { class: "targeta petit" },
            "La clau d'aquest aparell per entrar als grups es desa xifrada amb una clau que crea el navegador i que no es pot copiar. " +
              "No dona accés al Dropbox de ningú: només serveix per parlar amb el servidor d'EnSolFa, i l'administrador la pot retirar. " +
              "Si esborres EnSolFa de la pantalla d'inici o les dades del navegador, hauràs de demanar una invitació nova.",
          ),
        ),
        h("p", { class: "petit centre" }, `EnSolFa ${VERSIO}`),
      ];
    },
  };
}

// =====================================================================
// Nivell 0: grups
// =====================================================================

function homeScreen() {
  return {
    title: "Grups",
    menu: () => [
      ["Uneix-te a un grup", () => joinFlow()],
      ["Crea un grup", () => createFlow()],
      ["Treu un grup d'aquest aparell", () => chooseGroupToRemove()],
    ],
    async render() {
      const groups = await G.allGroups();
      const out = [h("div", { class: "logo" }, h("img", { src: "icons/logo.png", alt: "EnSolFa · Gestió musical integral" }))];
      if (isIos() && !isStandalone()) {
        out.push(
          h(
            "div",
            { class: "targeta avis" },
            h("b", {}, `Instal·la EnSolFa a ${deviceWord()}`),
            h(
              "ol",
              {},
              h("li", {}, "Toca el botó Comparteix de Safari (el quadrat amb la fletxa ⬆︎)."),
              h("li", {}, "Tria «Afegeix a la pantalla d'inici»."),
              h("li", {}, "Obre EnSolFa des de la icona nova i uneix-te al grup allà."),
            ),
            h("p", { class: "petit" }, "Fes-ho abans d'entrar al grup: el que facis aquí a Safari no passa a la icona."),
          ),
        );
      }
      if (!groups.length) {
        out.push(
          h(
            "div",
            { class: "targeta" },
            h("p", {}, "Encara no formes part de cap grup."),
            h("button", { onclick: () => joinFlow() }, "Uneix-te a un grup"),
            h("p", { class: "petit" }, "Necessites la invitació que t'envia l'administrador del grup (ENSOLFA-XXXX-XXXX-XXXX)."),
            h("button", { class: "sec", onclick: () => createFlow() }, "Crea un grup (administrador)"),
            h("p", { class: "petit" }, "Per crear-lo, autoritzaràs el teu Dropbox al servidor d'EnSolFa. El grup es desa a Aplicaciones/EnSolFa."),
          ),
        );
        return out;
      }
      for (const g of groups) {
        const data = await G.loadData(g);
        const legacy = G.isLegacy(g);
        out.push(
          h(
            "div",
            { class: "targeta grup", role: "button", onclick: () => (legacy ? legacyGroup(g) : show(groupScreen(g.id))) },
            h("div", { class: "grup-nom" }, data.groupName),
            h("div", { class: "fila-sub groc" }, G.isAdmin(g) ? "Tu ets l'administrador" : g.me ? `Ets ${g.me}` : ""),
            h(
              "div",
              { class: "xips" },
              legacy
                ? h("span", { class: "xip coral" }, "⚠ Cal la invitació nova")
                : data.unlinked
                  ? h("span", { class: "xip coral" }, "⚠ " + G.UNLINKED)
                  : h("span", { class: "xip" }, "☁ Servidor EnSolFa"),
              !legacy && h("span", { class: "xip" }, "Sincronitzat " + ago(g.lastSync)),
            ),
          ),
        );
      }
      return out;
    },
  };
}

async function legacyGroup(g) {
  const ok = await confirmDialog(
    "Grup de la versió anterior",
    `«${g.name}» es va afegir amb el sistema antic (codi i clau del grup), que ja no es fa servir.\n\n` +
      "Demana a l'administrador una invitació nova (ENSOLFA-XXXX-XXXX-XXXX) i torna-t'hi a unir. Vols treure ara el grup antic d'aquest aparell?",
    "Treu-lo",
  );
  if (!ok) return;
  await G.removeGroup(g);
  rerender();
}

async function chooseGroupToRemove() {
  const groups = await G.allGroups();
  if (!groups.length) return toast("No hi ha cap grup en aquest aparell");
  choose(
    "Treu un grup d'aquest aparell",
    groups.map((g) => [
      g.name,
      async () => {
        const ok = await confirmDialog(
          "Treu el grup",
          `Es treurà «${g.name}» d'aquest aparell amb les partitures baixades. Al núvol no es toca res. Per tornar-hi necessitaràs una invitació nova.`,
          "Treu-lo",
        );
        if (!ok) return;
        await G.removeGroup(g);
        rerender();
      },
    ]),
  );
}

function goHomeThenGroup(g) {
  stack.length = 0;
  stack.push(homeScreen());
  show(groupScreen(g.id));
}

// =====================================================================
// Unir-se a un grup (invitació del servidor)
// =====================================================================

async function joinFlow(prefill = "") {
  const pasteBtn = (inputs) =>
    navigator.clipboard?.readText &&
    h(
      "button",
      {
        type: "button",
        class: "sec",
        onclick: async () => {
          try {
            inputs.codi.value = await navigator.clipboard.readText();
          } catch (e) {
            toast("No he pogut llegir el porta-retalls. Mantén premut el quadre i tria Enganxa.");
          }
        },
      },
      "Enganxa el codi copiat",
    );
  let text = prefill;
  let code;
  for (;;) {
    const r = await dialog({
      title: "Uneix-te a un grup",
      text: "Enganxa la invitació que t'ha enviat l'administrador del grup. Serveix per a una sola persona.",
      fields: [{ name: "codi", label: "Codi d'invitació", value: text, placeholder: "ENSOLFA-XXXX-XXXX-XXXX", caps: "characters" }],
      ok: "Continua",
      extra: pasteBtn,
    });
    if (!r) return;
    text = r.codi;
    code = findCode(text);
    if (code) break;
    await info("Codi no vàlid", "No hi trobo cap codi d'invitació d'EnSolFa (ENSOLFA-XXXX-XXXX-XXXX). Demana'n un de nou a l'administrador.");
  }
  const p = await profile();
  let name = p.nom || "";
  let conn;
  for (;;) {
    const r = await dialog({
      title: "El teu nom dins el grup",
      text: "Si la invitació és personal, es farà servir el nom que t'ha posat l'administrador.",
      fields: [{ name: "nom", label: "Nom", value: name, caps: "words" }],
      ok: "Uneix-me",
    });
    if (!r) return;
    name = G.safePart(r.nom);
    if (!name) continue;
    const wait = busy("Comprovant la invitació…");
    try {
      conn = await serverJoin(code, name, p.compartirTelefon !== false ? p.telefon || "" : "");
      wait.close();
      break;
    } catch (e) {
      wait.close();
      if ((e.body || "").includes("nom_repetit")) {
        toast(e.message);
        continue;
      }
      await info("No t'hi has pogut unir", e.message || String(e));
      return;
    }
  }
  await joinWith(conn);
}

async function joinWith(conn) {
  const wait = busy("Connectant amb el grup…");
  let res;
  try {
    res = await G.joinGroup(conn, (t) => wait.set(t));
  } catch (e) {
    wait.close();
    await info("No t'hi has pogut unir", e.message || String(e));
    return;
  }
  wait.close();
  const g = res.group;
  const p = await profile();
  if (!p.nom) {
    p.nom = g.me;
    await kv.set("perfil", p);
  }
  await G.writeMember(g, p);
  await info(
    "Les teves dades al grup",
    `El teu nom, correu, telèfon, instruments i mitjà preferit es guarden a la carpeta del grup, al núvol de l'administrador, ` +
      `i els veuran tots els components de «${g.name}». Si no vols compartir el telèfon, desmarca-ho a ⋮ › Ajustos. ` +
      `Si deixes el grup, demana a l'administrador que elimini la teva fitxa.`,
  );
  toast(`T'has unit a «${g.name}» com a ${g.me}`);
  goHomeThenGroup(g);
}

// =====================================================================
// Crear un grup i convidar-hi músics (administrador)
// =====================================================================

async function createFlow() {
  const p = await profile();
  const d = await dialog({
    title: "Crea un grup",
    text:
      "Seràs l'administrador del grup. Les partitures es guarden al teu Dropbox, a Aplicaciones/EnSolFa, " +
      "i cada músic hi entra amb una invitació personal. Ningú més té accés al teu Dropbox.",
    fields: [
      { name: "nom", label: "Nom del grup", placeholder: "p. ex. Grallers de Matadepera", caps: "words" },
      { name: "jo", label: "El teu nom dins el grup", value: p.nom, caps: "words" },
    ],
    ok: "Autoritza Dropbox",
  });
  if (!d) return;
  const groupName = d.nom.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
  const me = G.safePart(d.jo || p.nom);
  if (!groupName || !me) return toast("Cal el nom del grup i el teu nom");
  const wait = busy("Connectant amb el servidor…");
  let a;
  try {
    a = await startGroup(groupName, me, p.compartirTelefon !== false ? p.telefon || "" : "");
  } catch (e) {
    wait.close();
    return info("No s'ha pogut començar", e.message || String(e));
  }
  wait.close();
  window.open(a.url, "_blank", "noopener");
  let conn = null;
  for (;;) {
    const ok = await dialog({
      title: "Autoritza Dropbox",
      text:
        "S'ha obert Dropbox en una pestanya nova. Entra-hi amb el teu compte, prem «Permetre» i, quan surti «Fet! Ja pots tornar a l'app EnSolFa», " +
        "torna aquí i prem Continua.",
      ok: "Continua",
      extra: () => h("button", { type: "button", class: "sec", onclick: () => window.open(a.url, "_blank", "noopener") }, "Torna a obrir Dropbox"),
    });
    if (!ok) return;
    const w = busy("Comprovant l'autorització…");
    try {
      conn = await collect(a);
    } catch (e) {
      w.close();
      return info("No s'ha pogut connectar", e.message || String(e));
    }
    w.close();
    if (conn) break;
    toast("Encara no consta l'autorització de Dropbox");
  }
  const w2 = busy("Creant el grup…");
  let g;
  try {
    g = await G.createGroup(conn, groupName, p, (t) => w2.set(t));
  } catch (e) {
    w2.close();
    return info("No s'ha pogut crear el grup", e.message || String(e));
  }
  w2.close();
  toast(`Grup «${groupName}» creat`);
  goHomeThenGroup(g);
  showInvitation(g);
}

async function showInvitation(g) {
  const wait = busy("Preparant la invitació…");
  let inv;
  try {
    inv = await G.invite(g);
  } catch (e) {
    wait.close();
    return info("No s'ha pogut crear la invitació", e.message || String(e));
  }
  wait.close();
  const site = new URL("../", location.href).href;
  const until = new Date(inv.caduca).toLocaleDateString("ca");
  const message =
    `Uneix-te al grup «${g.name}» a EnSolFa: obre l'app › ⋮ › Uneix-te a un grup › Enganxa el codi de la invitació, i enganxa aquest codi:\n\n${inv.codi}\n\n` +
    `Si encara no tens EnSolFa: amb Android, baixa-la de ${site} ; amb iPad o iPhone, obre ${site}web/#${inv.codi} amb Safari i desa-la a la pantalla d'inici.`;
  const copy = async (text, what) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copiat`);
    } catch (e) {
      toast("No s'ha pogut copiar");
    }
  };
  const back = h("div", { class: "modal-fons" });
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, `Invitació a «${g.name}»`),
      h("p", { class: "modal-text" }, "Invitació per a un músic nou. Serveix per a una sola persona i caduca el " + until + "."),
      h("div", { class: "clau", onclick: () => copy(inv.codi, "Codi") }, inv.codi),
      h(
        "p",
        { class: "petit" },
        "No cal cap clau a part: el codi no dona accés al teu Dropbox. Si algú deixa el grup, el dones de baixa des de l'app Android (Gestió del grup › Persones i dispositius).",
      ),
      navigator.share && h("button", { type: "button", onclick: () => navigator.share({ text: message }).catch(() => {}) }, "Comparteix la invitació"),
      h("button", { type: "button", class: navigator.share ? "sec" : "", onclick: () => copy(message, "Missatge") }, "Copia el missatge"),
      h("div", { class: "modal-botons" }, h("button", { type: "button", class: "sec", onclick: () => back.remove() }, "Tanca")),
    ),
  );
  document.body.append(back);
}

// =====================================================================
// Nivell 1: grup (components, repertori i llistes)
// =====================================================================

async function syncGroup(g, quiet = false) {
  const wait = quiet ? null : busy("Sincronitzant…");
  try {
    const msg = await G.sync(g, (t) => wait?.set(t));
    if (!quiet) toast(msg);
  } catch (e) {
    if (!quiet) await info("No s'ha pogut sincronitzar", e.message || String(e));
  } finally {
    wait?.close();
  }
}

/** Sincronització automàtica en obrir una pantalla del grup (si fa més de 10 minuts). */
function autoSync(g, screen) {
  if (!navigator.onLine || g.unlinked || Date.now() - (g.lastSync || 0) < 10 * 60000 || autoSync.running) return;
  autoSync.running = true;
  G.sync(g)
    .then(() => stack[stack.length - 1] === screen && rerender())
    .catch(() => {})
    .finally(() => (autoSync.running = false));
}

const MEDIA_LABEL = { whatsapp: "WhatsApp", sms: "SMS", correu: "correu", trucada: "trucada" };

function whatsappNumber(phone) {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.length === 9 ? "34" + digits : digits;
}

/** Fitxa d'un component amb accés directe per contactar-hi. */
function showMember(g, m) {
  const links = [];
  if (m.phone) {
    links.push(["📞 Truca " + m.phone, "tel:" + m.phone.replace(/\s/g, "")]);
    links.push(["💬 WhatsApp", "https://wa.me/" + whatsappNumber(m.phone)]);
    links.push(["✉ SMS", "sms:" + m.phone.replace(/\s/g, "")]);
  }
  if (m.email) links.push(["📧 " + m.email, "mailto:" + m.email]);
  const tags = [m.admin && "Administrador", m.name === g.me && "tu", !m.joined && "no connectat"].filter(Boolean);
  const back = h("div", { class: "modal-fons", onclick: (e) => e.target === back && back.remove() });
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, m.name),
      tags.length > 0 && h("p", { class: "petit" }, tags.join(" · ")),
      m.instruments && h("p", {}, "🎵 " + m.instruments),
      m.media && MEDIA_LABEL[m.media] && h("p", { class: "petit" }, "Prefereix que el contactin per " + MEDIA_LABEL[m.media] + "."),
      G.isAdmin(g) &&
        devicesOf(g, m) &&
        h(
          "p",
          { class: "petit notes" },
          devicesOf(g, m).length
            ? devicesOf(g, m).map((d) => `📱 ${d.nom || "Aparell"}: ${News.deviceText(d, COMPILACIO)}`).join("\n")
            : "Encara no s'ha connectat a l'app.",
        ),
      links.length
        ? h("div", { class: "menu" }, links.map(([t, href]) => h("a", { class: "enllac", href, target: href.startsWith("http") ? "_blank" : null, rel: "noopener" }, t)))
        : h("p", { class: "petit" }, "Sense dades de contacte."),
      h("div", { class: "modal-botons" }, h("button", { type: "button", class: "sec", onclick: () => back.remove() }, "Tanca")),
    ),
  );
  document.body.append(back);
}

// ---------- Novetats i connexions (servidor) ----------

/** Novetats i persones del servidor per grup, en memòria mentre la web és oberta. */
const newsCache = new Map();
const peopleCache = new Map();

/** Carrega en segon pla les novetats (i, si és administrador, les connexions) i torna a pintar la pantalla. */
function loadServerInfo(g, screen) {
  if (g.unlinked || !navigator.onLine) return;
  const now = Date.now();
  const n = newsCache.get(g.id);
  if (!n || now - n.at > 60000) {
    newsCache.set(g.id, { ...(n || {}), at: now });
    G.cloudOf(g)
      .then((c) => c.news())
      .then((r) => {
        newsCache.set(g.id, { at: Date.now(), r });
        if (stack[stack.length - 1] === screen) rerender();
      })
      .catch(() => {});
  }
  const p = peopleCache.get(g.id);
  if (G.isAdmin(g) && (!p || now - p.at > 60000)) {
    peopleCache.set(g.id, { ...(p || {}), at: now });
    G.cloudOf(g)
      .then((c) => c.people())
      .then((list) => {
        const map = new Map(list.filter((x) => !x.baixa).map((x) => [x.carpeta.toLowerCase(), x]));
        peopleCache.set(g.id, { at: Date.now(), map });
        if (stack[stack.length - 1] === screen) rerender();
      })
      .catch(() => {});
  }
}

/** Aparells actius d'un músic, el més recent primer (només l'administrador; null si no s'han carregat). */
function devicesOf(g, m) {
  const map = peopleCache.get(g.id)?.map;
  if (!map) return null;
  return (map.get(m.name.toLowerCase())?.dispositius || []).filter((d) => !d.baixa).sort((a, b) => (b.darrer_us || 0) - (a.darrer_us || 0));
}

function connectionText(g, m) {
  const ds = devicesOf(g, m);
  if (!ds) return "";
  if (!ds.length) return "Encara no s'ha connectat";
  const more = ds.length > 1 ? ` (+${ds.length - 1} aparell${ds.length > 2 ? "s" : ""})` : "";
  return "Connexió: " + News.deviceText(ds[0], COMPILACIO) + more;
}

function newsScreen(gid, history = false) {
  const screen = {
    title: history ? "Novetats (30 dies)" : "Novetats",
    menu: () => (history ? [] : [["Canvis dels darrers 30 dies", () => show(newsScreen(gid, true))]]),
    async render() {
      const g = await G.getGroup(gid);
      if (!g) return h("p", {}, "Aquest grup ja no és en aquest aparell.");
      const data = await G.loadData(g);
      const cloud = await G.cloudOf(g);
      if (!screen.r) screen.r = await cloud.news(history ? Date.now() - 30 * 86400000 : 0);
      const r = screen.r;
      if (!history && r.canvis?.length && !screen.marked) {
        // Un cop vistes, ja no surten com a noves a cap dels aparells d'aquesta persona.
        screen.marked = true;
        cloud.markNewsSeen(r.ara).catch(() => {});
        newsCache.delete(gid);
      }
      const items = News.items(data, r.canvis || []);
      const head = items.length
        ? (history ? "Canvis dels darrers 30 dies." : `Canvis des del ${News.whenText(r.des_de)}.`) + " Toca'n un per obrir-lo."
        : history
          ? "No hi ha hagut canvis els darrers 30 dies."
          : `No hi ha res de nou des del ${News.whenText(r.des_de)}.`;
      const out = [hint(head + (r.mes ? " Es mostren els 500 més recents." : ""))];
      let day = "";
      let rows = [];
      const flush = () => rows.length && out.push(list(...rows));
      for (const it of items) {
        const d = News.dayText(it.time);
        if (d !== day) {
          flush();
          rows = [];
          day = d;
          out.push(band(d));
        }
        const by = [it.who && "per " + it.who, News.whenText(it.time).split(" ").pop()].filter(Boolean).join(" · ");
        const open = it.theme && data.themes().includes(it.theme)
          ? () => show(themeScreen(gid, it.theme))
          : it.setlist && data.setlists().some((x) => x.file === it.setlist)
            ? () => show(setlistScreen(gid, it.setlist, false))
            : null;
        rows.push(row({ title: it.where, sub: `${it.what} · ${by}`, onclick: open, right: open && h("span", { class: "fletxa" }, "›") }));
      }
      flush();
      return out;
    },
  };
  return screen;
}

function groupScreen(gid) {
  const screen = {
    title: "Grup",
    menu: () => [
      ["Sincronitza", async () => (await syncGroup(screen.g), rerender())],
      screen.g && !screen.g.unlinked && ["Novetats", () => show(newsScreen(gid))],
      screen.g && G.isAdmin(screen.g) && ["Convida un músic nou", () => showInvitation(screen.g)],
    ],
    async render() {
      const g = await G.getGroup(gid);
      if (!g) return h("p", {}, "Aquest grup ja no és en aquest aparell.");
      screen.g = g;
      autoSync(g, screen);
      loadServerInfo(g, screen);
      const data = await G.loadData(g);
      screen.title = data.groupName;
      const admin = G.isAdmin(g);
      const pend = await G.pendingCount(g);
      const members = data.members();
      const themes = data.themes();
      const groupLists = data.setlists();
      const privLists = await G.privateSetlists(g);
      const count = (s) => (s.themes.length === 1 ? "1 tema" : `${s.themes.length} temes`);
      // Els apartats surten plegats; un toc a la franja els desplega (i el recompte va al costat del títol).
      const open = (screen.open ||= new Set());
      const fold = (key, title, n, ...content) => [
        band((open.has(key) ? "▾ " : "▸ ") + `${title} (${n})`, () => (open.has(key) ? open.delete(key) : open.add(key), rerender())),
        ...(open.has(key) ? content : []),
      ];
      return [
        h(
          "div",
          { class: "capsalera" },
          h("div", { class: "grup-nom" }, data.groupName),
          h("div", { class: "fila-sub groc" }, admin ? "Tu ets l'administrador" : data.capName ? `Administrador: ${data.capName}` : ""),
          data.unlinked && h("p", { class: "coral" }, `⚠ ${G.UNLINKED}: l'administrador t'ha tret l'accés. Pots consultar el que hi ha en aquest aparell, però ja no se sincronitza.`),
          data.tampered &&
            h("p", { class: "coral" }, "⚠ Algú ha canviat la configuració del grup sense la signatura de l'administrador. Aquest aparell continua fent cas de l'administrador que coneixia. Avisa'l."),
          h(
            "div",
            { class: "xips" },
            h("span", { class: "xip", role: "button", onclick: async () => (await syncGroup(g), rerender()) }, "⟳ Sincronitzat " + ago(g.lastSync)),
            pend > 0 && h("span", { class: "xip" }, `${pend} canvis per pujar`),
          ),
        ),
        (() => {
          const r = newsCache.get(gid)?.r;
          const n = r && !data.unlinked ? News.items(data, r.canvis || []).length : 0;
          return n > 0 && list(row({
            title: `🔔 ${n === 1 ? "1 novetat" : `${n} novetats`} des del ${News.whenText(r.des_de)}`,
            sub: "Toca per veure què han canviat els altres al grup",
            highlight: true,
            onclick: () => show(newsScreen(gid)),
            right: h("span", { class: "fletxa" }, "›"),
          }));
        })(),
        ...fold(
          "components",
          "Components del grup",
          members.length,
          hint("Toca un component per veure'n les dades i contactar-hi"),
          list(
            members.length
              ? members.map((m) =>
                  row({
                    title: (m.name === g.me ? "★ " : "") + m.name,
                    tag: m.instruments,
                    sub: [m.admin ? "Administrador" : "", admin ? connectionText(g, m) : ""].filter(Boolean).join(" · "),
                    dim: !m.joined,
                    onclick: () => showMember(g, m),
                  }),
                )
              : row({ title: "Encara no hi ha cap component", sub: "Sincronitza per baixar-los" }),
          ),
          admin && addButton("＋ Convida un músic nou", () => showInvitation(g)),
        ),
        ...fold(
          "repertori",
          "Repertori",
          themes.length,
          hint("Toca un tema per obrir-lo. ★ la veu que tens assignada · 🔊 té àudio"),
          list(
            themes
              .slice()
              .sort((a, b) => data.shown(a).localeCompare(data.shown(b), "ca"))
              .map((t) => {
                const inf = data.info(t);
                const mine = data.partsFor(t).assigned.map((v) => v.name).join(", ");
                return row({
                  title: (data.themeHasAudio(t) ? "🔊 " : "") + data.shown(t),
                  tag: mine && "★ " + mine,
                  sub: [inf.composer, inf.genre].filter(Boolean).join(" · "),
                  onclick: () => show(themeScreen(gid, t)),
                });
              }),
            !themes.length && row({ title: "Encara no hi ha temes" }),
          ),
          addButton(admin ? "🔍 Cerca o afegeix un tema" : "🔍 Cerca un tema", () => show(themesScreen(gid))),
        ),
        ...fold(
          "grup",
          "Llistes de grup",
          groupLists.length,
          hint("Les veu tot el grup; només les crea l'administrador"),
          list(
            groupLists.map((s) => row({ title: s.name, sub: count(s), onclick: () => show(setlistScreen(gid, s.file, false)) })),
            !groupLists.length && row({ title: "Encara no n'hi ha cap" }),
          ),
        ),
        ...fold(
          "privades",
          "Llistes privades",
          privLists.length,
          hint("Només les veus tu, en aquest aparell"),
          privLists.length > 0 && list(privLists.map((s) => row({ title: s.name, sub: count(s), onclick: () => show(setlistScreen(gid, s.file, true)) }))),
          addButton("＋ Nova llista privada", () => newPrivateList(gid)),
        ),
        ...(() => {
          const agenda = data.agenda();
          const days = ["dg", "dl", "dt", "dc", "dj", "dv", "ds"];
          const today = new Date().toISOString().slice(0, 10);
          const when = (e) => {
            const d = new Date(e.data + "T12:00:00");
            return isNaN(d) ? e.data : `${days[d.getDay()]} ${e.data.slice(8, 10)}/${e.data.slice(5, 7)}/${e.data.slice(0, 4)}` + (e.hora ? ` · ${e.hora}` : "");
          };
          const kind = { bolo: "🎺 Bolo", assaig: "🎼 Assaig" };
          return fold(
            "agenda",
            "Agenda",
            agenda.length,
            hint("Bolos, assajos i esdeveniments del grup. Toca'n un per obrir la llista associada. Les entrades les afegeix l'administrador des de l'app Android."),
            list(
              agenda.map((e) => {
                const sl = groupLists.find((s) => s.file === e.llista);
                return row({
                  title: `${kind[e.tipus] || "📅 Event"} · ${when(e)}`,
                  sub: [e.comentari, sl && `📋 Llista: ${sl.name}`].filter(Boolean).join(" · "),
                  dim: e.data < today,
                  onclick: sl ? () => show(setlistScreen(gid, sl.file, false)) : null,
                  right: sl ? h("span", { class: "fletxa" }, "›") : null,
                });
              }),
              !agenda.length && row({ title: "Encara no hi ha res a l'agenda" }),
            ),
          );
        })(),
      ];
    },
  };
  return screen;
}

// =====================================================================
// Nivell 2: repertori (temes)
// =====================================================================

let themeFilter = "";

function themesScreen(gid) {
  const screen = {
    title: "Repertori",
    menu: () => [["Sincronitza", async () => (await syncGroup(screen.g), rerender())]],
    async render() {
      const g = await G.getGroup(gid);
      screen.g = g;
      autoSync(g, screen);
      const data = await G.loadData(g);
      const themes = data.themes();
      const box = h("div", { class: "llista" });
      const fill = () => {
        const q = norm(themeFilter.trim());
        const rows = themes
          .filter((t) => !q || norm(data.shown(t)).includes(q) || norm(t).includes(q))
          .sort((a, b) => data.shown(a).localeCompare(data.shown(b), "ca"))
          .map((t) => {
            const inf = data.info(t);
            const extra = [inf.composer, inf.genre].filter(Boolean).join(" · ");
            const mine = data.partsFor(t).assigned.map((v) => v.name).join(", ");
            const parts = data.parts(t).length;
            return row({
              title: (data.themeHasAudio(t) ? "🔊 " : "") + data.shown(t),
              tag: mine,
              sub: h("span", {}, extra && h("span", {}, extra, h("br")), h("small", {}, `General: ${data.general(t) ? "sí" : "no"} · Particel·les: ${parts}`)),
              onclick: () => show(themeScreen(gid, t)),
            });
          });
        box.replaceChildren(...rows);
        if (!rows.length) box.append(row({ title: themes.length ? "Cap tema coincideix." : G.isAdmin(g) ? "Encara no hi ha temes. Crea'n un amb «＋ Tema nou»." : "Encara no hi ha temes. L'administrador del grup els ha de crear." }));
      };
      const search = h("input", { type: "search", placeholder: "Cerca un tema…", value: themeFilter });
      search.oninput = () => {
        themeFilter = search.value;
        fill();
      };
      fill();
      return [h("div", { class: "cerca" }, search), hint(`${data.groupName} · toca un tema per obrir-lo`), G.isAdmin(g) && addButton("＋ Tema nou", () => newTheme(g)), box];
    },
  };
  return screen;
}

// =====================================================================
// Àudios
// =====================================================================

function audioLabel(a) {
  const n = G.audioNumber(a.rel);
  const kind = a.multi ? "Multipista" : "Àudio";
  return [n ? `${kind} ${n}` : kind, G.linkLabel(a.link), a.date, a.place].filter(Boolean).join(" · ");
}

const trackName = (rel) => rel.split("/").pop().replace(/\.[^.]+$/, "");

/** Noms de pista nets a partir dels fitxers exportats: sense extensió ni el tros comú del davant. */
function cleanTrackNames(files) {
  const bases = files.map((f) => f.replace(/\.[^.]+$/, "").trim());
  let p = bases.length > 1 ? bases.reduce((acc, s) => { let i = 0; while (i < acc.length && i < s.length && acc[i] === s[i]) i++; return acc.slice(0, i); }) : "";
  const cut = Math.max(p.lastIndexOf("-"), p.lastIndexOf("_")); // només separadors clars: «Gralla 1/2» no es toca
  p = cut >= 0 ? p.slice(0, cut + 1) : "";
  const out = [];
  for (const b of bases) {
    let base = G.safePart(b.slice(p.length).replace(/^[\s\-_.]+|[\s\-_.]+$/g, "") || b) || "Pista";
    let s = base;
    let k = 2;
    while (out.some((o) => o.toLowerCase() === s.toLowerCase())) s = `${base} ${k++}`;
    out.push(s);
  }
  return out;
}

const normName = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim();

/** La pista és d'una de les particel·les («Gralla 1» dins «Gralla 1 (Esteve)», però no dins «Gralla 10»). */
function trackMatches(track, parts) {
  const t = normName(track);
  return parts.some((p) => {
    const n = normName(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return n && new RegExp(`(^|[^\\p{L}\\p{N}])${n}($|[^\\p{L}\\p{N}])`, "u").test(t);
  });
}

/** Baixa i descodifica totes les pistes d'una multipista. */
async function loadTracks(g, a, wait) {
  const out = [];
  let i = 0;
  for (const rel of a.tracks) {
    wait.set(`Preparant les pistes… (${++i}/${a.tracks.length})`);
    out.push({ name: trackName(rel), rel, buffer: await A.decode(await G.mediaBlob(g, rel)) });
  }
  return out;
}

/**
 * 🎚 Reproductor multipista: totes les pistes sonen juntes (Web Audio, començades al mateix instant) i cada una té
 * 🔇 i volum. Les de les particel·les assignades al músic surten silenciades.
 */
async function playMultitrack(g, a, title, theme) {
  const wait = busy("Preparant les pistes…");
  let tracks;
  try {
    tracks = await loadTracks(g, a, wait);
  } catch (e) {
    wait.close();
    return info("No es poden obrir les pistes", e.message || String(e));
  }
  wait.close();
  const ac = A.audioContext();
  const data = await G.loadData(g);
  const mine = Object.entries(data.assignments(theme))
    .filter(([, who]) => (who || []).some((w) => normName(w) === normName(g.me)))
    .map(([part]) => part);
  const dur = Math.max(...tracks.map((t) => t.buffer.duration));
  const master = ac.createGain();
  master.connect(ac.destination);
  for (const t of tracks) {
    t.gain = ac.createGain();
    t.gain.connect(master);
    t.vol = 1;
    t.muted = trackMatches(t.name, mine);
    t.gain.gain.value = t.muted ? 0 : 1;
  }
  let sources = [];
  let pos = 0;
  let startedAt = 0;
  let playing = false;
  let raf = 0;
  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  const now = () => (playing ? Math.min(dur, pos + ac.currentTime - startedAt) : pos);
  const bar = h("input", { type: "range", min: 0, max: Math.round(dur * 10), value: 0, class: "multi-temps" });
  const time = h("p", { class: "petit" }, `0:00 / ${fmt(dur)}`);
  const playBtn = h("button", { type: "button", onclick: () => (playing ? pause() : play()) }, "▶ Reprodueix");
  function stopSources() {
    for (const s of sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {}
    }
    sources = [];
  }
  function play() {
    if (ac.state === "suspended") ac.resume().catch(() => {});
    if (pos >= dur - 0.05) pos = 0;
    const at = ac.currentTime + 0.08; // totes comencen exactament al mateix instant
    for (const t of tracks) {
      if (pos >= t.buffer.duration) continue;
      const s = ac.createBufferSource();
      s.buffer = t.buffer;
      s.connect(t.gain);
      s.start(at, pos);
      sources.push(s);
    }
    startedAt = at;
    playing = true;
    playBtn.textContent = "⏸ Pausa";
    loop();
  }
  function pause() {
    pos = now();
    playing = false;
    stopSources();
    cancelAnimationFrame(raf);
    playBtn.textContent = "▶ Reprodueix";
    paint();
  }
  function seek(t) {
    const was = playing;
    if (was) pause();
    pos = Math.max(0, Math.min(dur, t));
    if (was) play();
    else paint();
  }
  function paint() {
    const t = Math.max(0, now());
    if (document.activeElement !== bar) bar.value = Math.round(t * 10);
    time.textContent = `${fmt(t)} / ${fmt(dur)}`;
  }
  function loop() {
    if (!playing) return;
    if (now() >= dur) {
      pos = dur;
      return pause();
    }
    paint();
    raf = requestAnimationFrame(loop);
  }
  bar.addEventListener("input", () => (time.textContent = `${fmt(bar.value / 10)} / ${fmt(dur)}`));
  bar.addEventListener("change", () => {
    seek(bar.value / 10);
    bar.blur();
  });
  const rows = tracks.map((t) => {
    const name = h("div", { class: "multi-nom" }, t.name);
    const vol = h("input", { type: "range", min: 0, max: 100, value: 100 });
    const btn = h("button", { type: "button", class: "sec multi-mut" });
    const apply = () => {
      t.gain.gain.setTargetAtTime(t.muted ? 0 : t.vol, ac.currentTime, 0.01);
      btn.textContent = t.muted ? "🔇" : "🔊";
      name.style.opacity = t.muted ? 0.45 : 1;
      vol.disabled = t.muted;
    };
    btn.onclick = () => ((t.muted = !t.muted), apply());
    vol.addEventListener("input", () => ((t.vol = vol.value / 100), apply()));
    apply();
    return h("div", { class: "multi-pista" }, btn, h("div", { class: "multi-col" }, name, vol));
  });
  const close = () => {
    pause();
    try {
      master.disconnect();
    } catch {}
    back.remove();
  };
  const back = h("div", { class: "modal-fons", onclick: (e) => e.target === back && close() });
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, "🎚 " + title),
      h("p", { class: "petit" }, audioLabel(a)),
      a.note && h("p", { class: "notes" }, a.note),
      bar,
      time,
      h("p", { class: "petit" }, "Toca 🔊 per silenciar una pista i tocar-la tu."),
      ...rows,
      h(
        "div",
        { class: "modal-botons" },
        h("button", { type: "button", class: "sec", onclick: close }, "Tanca"),
        h("button", { type: "button", class: "sec", onclick: () => seek(0) }, "⏮ Inici"),
        playBtn,
      ),
    ),
  );
  document.body.append(back);
  play();
}

/** ✂ Retalla una multipista: es veu i s'escolta la barreja i totes les pistes es tallen pel mateix lloc. */
async function trimMultitrack(g, theme, a) {
  const wait = busy("Preparant les pistes…");
  let tracks;
  try {
    tracks = await loadTracks(g, a, wait);
  } catch (e) {
    wait.close();
    return info("No es poden obrir les pistes", e.message || String(e));
  }
  wait.close();
  const ac = A.audioContext();
  const sr = tracks[0].buffer.sampleRate;
  const len = Math.max(...tracks.map((t) => Math.round(t.buffer.duration * sr)));
  const mix = ac.createBuffer(2, len, sr);
  for (let c = 0; c < 2; c++) {
    const d = mix.getChannelData(c);
    for (const t of tracks) {
      const b = t.buffer;
      const src = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
      const k = b.sampleRate / sr;
      for (let i = 0; i < len; i++) {
        const j = Math.floor(i * k);
        if (j >= src.length) break;
        d[i] += src[j];
      }
    }
  }
  trimAudio(null, "", `${theme} · ${audioLabel(a)}`, null, {
    isNew: false,
    buffer: mix,
    onRange: (from, to) =>
      adminDo(
        "Retallant les pistes…",
        async (w) => {
          const outs = [];
          for (const t of tracks) {
            w.set(`Retallant les pistes… (${outs.length + 1}/${tracks.length})`);
            outs.push({ rel: t.rel, name: `${t.name}.wav`, blob: await A.sliceToWav(t.buffer, from, to) });
          }
          await G.replaceTracks(g, theme, a, outs);
        },
        "Pistes retallades.",
      ),
  });
}

/** Reproductor d'un àudio del grup. */
async function playAudio(g, a, title, theme = "") {
  if (a.multi) return playMultitrack(g, a, title, theme || themeOfAudio(a.rel));
  const wait = busy("Obrint l'àudio…");
  let blob;
  try {
    blob = await G.mediaBlob(g, a.rel);
  } catch (e) {
    wait.close();
    return info("No es pot obrir l'àudio", e.message || String(e));
  }
  wait.close();
  const url = URL.createObjectURL(blob);
  const player = h("audio", { controls: true, autoplay: true, src: url, preload: "auto" });
  const close = () => {
    player.pause();
    URL.revokeObjectURL(url);
    back.remove();
  };
  const back = h("div", { class: "modal-fons", onclick: (e) => e.target === back && close() });
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, title),
      h("p", { class: "petit" }, audioLabel(a)),
      a.note && h("p", { class: "notes" }, a.note),
      player,
      h("div", { class: "modal-botons" }, h("button", { type: "button", class: "sec", onclick: close }, "Tanca")),
    ),
  );
  document.body.append(back);
  player.play().catch(() => {});
}

/** Tema d'una ruta d'àudio («/REPERTORI/<tema>/AUDIO/…» → «<tema>»). */
const themeOfAudio = (rel) => rel.split(`/${G.AUDIO}/`)[0].split("/").pop();

function playAny(g, audios, title) {
  if (!audios.length) return;
  if (audios.length === 1) return playAudio(g, audios[0], title);
  choose(title, [...audios].reverse().map((a) => [audioLabel(a), () => playAudio(g, a, title)]));
}

// =====================================================================
// Nivell 3: tema (Partitures · Info · Diari)
// =====================================================================

function scoreItem(g, data, theme, rel, label) {
  const audios = data.audiosForScore(theme, rel);
  return {
    title: data.shown(theme),
    subtitle: `${label} · ${data.versionLabel(rel)}`,
    name: rel,
    load: () => G.mediaBlob(g, rel),
    ann: (() => {
      const a = G.annotationPath(g, rel);
      return {
        ...a,
        readOnly: "Les anotacions de la partitura general només les pot fer l'administrador del grup.",
        load: () => G.loadAnnotations(g, a.path),
        save: (o) => G.saveAnnotations(g, a.path, o),
      };
    })(),
    audio: audios.length ? () => playAny(g, audios, `${theme} · ${label}`) : null,
  };
}

/** Obre la partitura o l'àudio; si n'hi ha tots dos, pregunta amb dos botons grossos. */
function openItem(g, data, theme, rel, audios, label) {
  const openScore = () => openViewer([scoreItem(g, data, theme, rel, label)], 0);
  if (!rel && !audios.length) return;
  if (!audios.length) return openScore();
  if (!rel) return playAny(g, audios, label);
  const back = h("div", { class: "modal-fons", onclick: (e) => e.target === back && back.remove() });
  const big = (text, fn) => h("button", { type: "button", class: "gros", onclick: () => (back.remove(), fn()) }, text);
  back.append(
    h(
      "div",
      { class: "modal" },
      h("h3", {}, label),
      big("📄 Partitura", openScore),
      big("🔊 Àudio" + (audios.length > 1 ? ` (${audios.length})` : ""), () => playAny(g, audios, label)),
      h("div", { class: "modal-botons" }, h("button", { type: "button", class: "sec", onclick: () => back.remove() }, "Tanca")),
    ),
  );
  document.body.append(back);
}



function themeScreen(gid, theme) {
  const expanded = new Set();
  // Els apartats del tema surten plegats; un toc a la franja els desplega.
  const open = new Set();
  const fold = (key, title, n, ...content) => [
    band((open.has(key) ? "▾ " : "▸ ") + title + (n == null ? "" : ` (${n})`), () => (open.has(key) ? open.delete(key) : open.add(key), rerender())),
    ...(open.has(key) ? content : []),
  ];
  const screen = {
    title: theme,
    menu: () => [["Sincronitza", async () => (await syncGroup(screen.g), rerender())]],
    async render() {
      const g = await G.getGroup(gid);
      screen.g = g;
      const data = await G.loadData(g);
      const all = data.audios(theme);
      screen.title = data.shown(theme) + (all.length ? "  🔊" : "");
      return scoresTab(g, data, theme, all);
    },
  };

  function scoresTab(g, data, theme, all) {
    const out = [];
    const dirOf = data.dir(theme) + "/";
    const toggle = (v) => (e) => {
      e.stopPropagation();
      if (!expanded.delete(v.key)) expanded.add(v.key);
      rerender();
    };
    const toggleBtn = (v) =>
      h("button", { type: "button", class: "versions" + (expanded.has(v.key) ? " obertes" : ""), "aria-label": "Mostra o amaga les versions", onclick: toggle(v) }, expanded.has(v.key) ? "▴" : "▾");

    /** Files de les versions d'una partitura desplegada (la bona, amb asterisc). */
    const versionRows = (v) => {
      if (!expanded.has(v.key)) return [];
      return [...v.versions].reverse().map((rel) => {
        const shared = rel.includes(`/${G.SHARED}/`) ? data.sharedBy(theme, rel).filter((n) => n !== v.name) : [];
        return row({
          title: (rel === v.main ? "* " : "") + data.versionLabel(rel) + (rel.includes(`/${G.SHARED}/`) ? " 🔗" : ""),
          sub: [data.note(theme, rel), shared.length ? "🔗 El mateix document: " + shared.join(", ") : ""].filter(Boolean).join("\n"),
          cls: "versio",
          onclick: () => openItem(g, data, theme, rel, [], `${v.name} ${data.versionLabel(rel)}`),
          right: G.isAdmin(g) && h("button", { type: "button", class: "versions", "aria-label": "Opcions de la versió", onclick: (e) => (e.stopPropagation(), versionMenu(g, data, theme, v, rel)) }, "⋯"),
        });
      });
    };


    const admin = G.isAdmin(g);

    // ---- Partitures: la General i les particel·les en una sola franja ----
    const general = data.general(theme);
    const parts = data.parts(theme);
    const nGeneral = general ? general.versions.length : 0;
    const { assigned, chosen } = data.partsFor(theme);
    out.push(
      ...fold(
        "partitures",
        `Partitura (${nGeneral}) + Particel·les (${parts.length})`,
        null,
        (general || parts.length > 0) && hint("Toca per obrir la bona · ▾ mostra les versions · ★ assignada a tu · ☆ triada per tu"),
        list(
          !general && !parts.length && row({ title: "Encara no n'hi ha.", dim: true }),
          general && [
            row({
              title: `Partitura general (${nGeneral})`,
              cls: "veu",
              onclick: () => openItem(g, data, theme, general.main, [], "General"),
              right: h("span", { class: "botons-fila" }, toggleBtn(general)),
            }),
            ...versionRows(general),
          ],
          parts.flatMap((v) => {
            const who = data.whoHas(theme, v.name);
            const isAssigned = assigned.some((x) => x.key === v.key);
            const isChosen = chosen.some((x) => x.key === v.key);
            const star = !isAssigned &&
              h(
                "button",
                {
                  type: "button",
                  class: "estrella" + (isChosen ? " activa" : ""),
                  "aria-label": isChosen ? "Treu-la de les meves" : "Tria-la",
                  title: isChosen ? "Triada per tu (toca per treure-la)" : "Tria-la per tenir-la a mà",
                  onclick: async (e) => {
                    e.stopPropagation();
                    await G.setChosen(g, theme, v.name, !isChosen);
                    rerender();
                  },
                },
                isChosen ? "☆✓" : "☆",
              );
            return [
              row({
                title: (isAssigned ? "★ " : "") + `${v.name} (${v.versions.length})`,
                tag: who.join(", "),
                highlight: isAssigned,
                cls: "veu",
                onclick: () => openItem(g, data, theme, v.main, [], v.name),
                right: h("span", { class: "botons-fila" }, star, toggleBtn(v)),
              }),
              ...versionRows(v),
            ];
          }),
        ),
        admin && addButton("＋ Afegeix partitura", () => (open.add("partitures"), addScoreFlow(g, data, theme))),
        admin && parts.length > 0 && addButton("👥 Assigna veus als músics", () => assignFlow(g, data, theme)),
      ),
    );

    // ---- Àudios: capítol propi (multipistes primer) ----
    const sorted = [...all.filter((a) => a.multi).reverse(), ...all.filter((a) => !a.multi).reverse()];
    out.push(
      ...fold(
        "audios",
        "Àudios",
        all.length,
        list(
          !sorted.length && row({ title: "Encara no n'hi ha.", dim: true }),
          sorted.map((a) => audioRow(g, theme, a)),
        ),
        admin && addButton("＋ Afegeix àudio o multipista", () => (open.add("audios"), addAudioFlow(g, data, theme))),
      ),
    );

    // ---- Info i Notes (abans eren pestanyes; sense Director: ho fan les Notes) ----
    out.push(...infoTab(g, data, theme), ...diaryTab(data, theme));

    out.push(hint("Toca una franja per desplegar-la · * versió bona" + (admin ? " · ⋯ marca la bona o hi posa una nota" : "")));
    return out;
  }

  /** Una fila del capítol Àudios: toc escolta (l'administrador també pot retallar o editar el comentari, la data i el lloc). */
  function audioRow(g, theme, a) {
    const n = G.audioNumber(a.rel);
    const kind = a.multi ? "🎚 Multipista" : "🔊 Àudio";
    const sub = [a.note, a.multi ? a.tracks.map(trackName).join(", ") : "", [a.date, a.place].filter(Boolean).join(" · ")].filter(Boolean).join("\n");
    const title = n ? `${kind} ${n}` : kind;
    return row({
      title,
      sub,
      onclick: () =>
        G.isAdmin(g)
          ? choose(title, [
              ["▶ Escolta", () => playAudio(g, a, theme)],
              ["✂ Retalla", () => (a.multi ? trimMultitrack(g, theme, a) : trimSavedAudio(g, theme, a))],
              ["📝 Comentari, data i lloc", () => editAudioFlow(g, theme, a)],
            ])
          : playAudio(g, a, theme),
    });
  }

  async function editAudioFlow(g, theme, a) {
    const r = await dialog({
      title: "Àudio",
      fields: [
        { name: "nota", label: "Comentari", multiline: true, rows: 3, caps: "sentences", value: a.note },
        { name: "data", label: "Data i hora (AAAA-MM-DD HH:MM)", value: a.date },
        { name: "lloc", label: "Lloc", caps: "sentences", value: a.place },
      ],
      ok: "Desa",
    });
    if (!r) return;
    await adminDo("Desant…", () => G.updateAudio(g, theme, a, { nota: r.nota.trim(), data: r.data.trim(), lloc: r.lloc.trim() }), "Desat.");
  }

  function infoTab(g, data, theme) {
    const i = data.info(theme);
    const field = (label, value) => row({ title: label, sub: value || "—", cls: "camp" });
    return [
      ...fold(
        "info",
        "Info",
        null,
        list(
        field("Títol", i.title),
        field("Compositor", i.composer),
        field("Arranjador", i.arranger),
        field("Gènere", i.genre),
        field("Tonalitat", i.key),
        field("Tempo", i.tempo ? `♩ = ${i.tempo}` : ""),
        field("Durada aproximada", i.duration),
        field("Veus", i.voices),
        field("Notes", i.notes),
        ),
        G.isAdmin(g) && addButton("✎ Edita la fitxa", () => editInfo(g, data, theme)),
      ),
    ];
  }

  /** Notes del tema (abans Diari): data, lloc i text. */
  function diaryTab(data, theme) {
    const entries = data.diary(theme);
    const fmt = (iso) => {
      const [d, t] = (iso || "").split(" ");
      const p = (d || "").split("-");
      return (p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d || "") + (t ? " " + t : "");
    };
    return fold(
      "notes",
      "Notes",
      entries.length,
      list(
        entries.length
          ? entries.map((e) => {
              const head = [fmt(e.data), e.lloc].filter(Boolean).join(" · ") || "Nota";
              return row({
                title: head,
                sub: h("span", {}, e.notes || "", h("br"), h("small", {}, e.autor || "—")),
                onclick: () => info(head, (e.notes || "") + `\n\nApuntat per ${e.autor || "—"}`),
              });
            })
          : row({ title: "Encara no hi ha cap nota.", dim: true }),
      ),
    );
  }

  return screen;
}

// =====================================================================
// Administrador: temes, partitures, àudios, versions i assignacions
// =====================================================================

/** Obre el selector de fitxers. S'ha de cridar dins el toc (iOS no l'obre si no). */
function pickFiles(accept, multiple, onPick) {
  const inp = h("input", { type: "file", accept, style: "display:none" });
  inp.multiple = multiple;
  inp.onchange = () => {
    const list = [...(inp.files || [])];
    inp.remove();
    if (list.length) onPick(list);
  };
  document.body.append(inp);
  inp.click();
}

const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");

/** Llegeix una foto i la torna en JPEG (màx. 2400 px de costat). */
async function photoToJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => ko(new Error(`No es pot llegir la imatge ${file.name}.`));
      i.src = url;
    });
    const k = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k);
    const hh = Math.round(img.naturalHeight * k);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = hh;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, hh);
    ctx.drawImage(img, 0, 0, w, hh);
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
    return { blob, w, h: hh };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Ajunta fotos (JPEG) en un PDF, una per pàgina (A4 o A4 apaïsat segons la foto). */
async function jpegsToPdf(pages) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let pos = 0;
  const push = (x) => {
    const b = typeof x === "string" ? enc.encode(x) : x;
    parts.push(b);
    pos += b.length;
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const n = pages.length;
  // 1 catàleg, 2 pàgines; per cada pàgina i: pàgina 3+3i, imatge 4+3i, contingut 5+3i
  const obj = (id, body) => {
    offsets[id] = pos;
    push(`${id} 0 obj\n`);
    for (const b of [].concat(body)) push(b);
    push("\nendobj\n");
  };
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(" ")}] >>`);
  for (let i = 0; i < n; i++) {
    const p = pages[i];
    const land = p.w > p.h;
    const [pw, ph] = land ? [842, 595] : [595, 842];
    const s = Math.min(pw / p.w, ph / p.h);
    const dw = (p.w * s).toFixed(2);
    const dh = (p.h * s).toFixed(2);
    const x = ((pw - p.w * s) / 2).toFixed(2);
    const y = ((ph - p.h * s) / 2).toFixed(2);
    const bytes = new Uint8Array(await p.blob.arrayBuffer());
    const content = `q ${dw} 0 0 ${dh} ${x} ${y} cm /Im0 Do Q`;
    obj(3 + 3 * i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${4 + 3 * i} 0 R >> >> /Contents ${5 + 3 * i} 0 R >>`);
    obj(4 + 3 * i, [`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`, bytes, "\nendstream"]);
    obj(5 + 3 * i, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  const total = 3 + 3 * n;
  const xref = pos;
  let t = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let id = 1; id < total; id++) t += String(offsets[id]).padStart(10, "0") + " 00000 n \n";
  t += `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(t);
  return new Blob(parts, { type: "application/pdf" });
}

/** Converteix els fitxers triats en una partitura: {blob, ext}. Un PDF, una foto o diverses fotos (→ PDF). */
async function scoreFromFiles(list) {
  const pdfs = list.filter((f) => extOf(f.name) === "pdf" || f.type === "application/pdf");
  if (pdfs.length) {
    if (list.length > 1) throw new Error("Tria un sol PDF, o bé només fotos (les ajunto en un PDF).");
    return { blob: pdfs[0], ext: "pdf" };
  }
  const imgs = [];
  for (const f of list) imgs.push(await photoToJpeg(f));
  if (imgs.length === 1) return { blob: imgs[0].blob, ext: "jpg" };
  return { blob: await jpegsToPdf(imgs), ext: "pdf" };
}

/** Executa una acció de l'administrador amb el rètol «ocupat» i avisa dels errors. */
async function adminDo(text, fn, done = "Fet.") {
  const wait = busy(text);
  try {
    await fn(wait);
    wait.close();
    toast(done);
    rerender();
    return true;
  } catch (e) {
    wait.close();
    await info("No s'ha pogut fer", (e && e.message) || String(e));
    rerender();
    return false;
  }
}

async function newTheme(g) {
  const r = await dialog({ title: "Tema nou", text: "Es crea al repertori del grup i el veuran tots els músics.", fields: [{ name: "nom", label: "Títol del tema", caps: "sentences" }], ok: "Crea" });
  const name = r && G.safePart(r.nom);
  if (!name) return;
  const data = await G.loadData(g);
  if (data.themes().some((t) => t.toLowerCase() === name.toLowerCase())) return info("Ja existeix", `Ja hi ha un tema que es diu «${name}».`);
  if (await adminDo("Creant el tema…", () => G.createTheme(g, name), "Tema creat.")) show(themeScreen(g.id, name));
}

/** ＋ Partitura: tria on va, després el fitxer (dins el mateix toc), i si cal el nom de l'instrument. */
/**
 * Afegeix una partitura: es marquen d'una vegada les veus que conté (General i/o particel·les).
 * Si n'hi ha més d'una, el document es desa un sol cop (COMPARTIDES) i s'enllaça a cada veu.
 */
async function addScoreFlow(g, data, theme) {
  const parts = data.parts(theme);
  const r = await dialog({
    title: "Afegeix una partitura",
    text: "Quines veus hi ha en aquest document? Si un sol PDF té diverses veus, marca-les totes: es desa un cop i s'enllaça a cada una.",
    fields: [
      { name: "general", label: "Partitura general", type: "checkbox" },
      ...parts.map((v, i) => ({ name: "p" + i, label: v.name, type: "checkbox" })),
      { name: "nous", label: "Instruments nous (separats per comes)", caps: "sentences" },
    ],
    ok: "Tria el fitxer",
  });
  if (!r) return;
  const keys = [];
  if (r.general) keys.push(`${G.GENERAL}/General`);
  parts.forEach((v, i) => r["p" + i] && keys.push(`${G.PARTICELLES}/${v.name}`));
  for (const n of (r.nous || "").split(",").map((x) => G.safePart(x.trim())).filter(Boolean)) keys.push(`${G.PARTICELLES}/${n}`);
  if (!keys.length) return info("Cap veu triada", "Marca almenys una veu.");
  pickFiles("application/pdf,image/*", true, async (list) => {
    await adminDo(
      "Pujant la partitura…",
      async (w) => {
        if (list.length > 1) w.set("Ajuntant les fotos en un PDF…");
        const { blob, ext } = await scoreFromFiles(list);
        w.set("Pujant la partitura…");
        if (keys.length > 1) await G.addSharedScore(g, theme, keys, blob, ext);
        else {
          const [folder, name] = [keys[0].split("/")[0], keys[0].substring(keys[0].indexOf("/") + 1)];
          await G.addScore(g, theme, folder, folder === G.GENERAL ? "" : name, blob, ext);
        }
      },
      keys.length > 1 ? "Partitura afegida i enllaçada a " + keys.length + " veus." : "Partitura afegida. És la versió nova.",
    );
  });
}

/** ＋ Àudio: a què va lligat, d'on surt (gravar-lo ara o un fitxer) i una nota opcional. */
function addAudioFlow(g, data, theme) {
  const general = data.general(theme);
  const upload = async (link, blob, ext, what) => {
    const r = await dialog({
      title: "Àudio nou",
      text: `${what} · ${G.linkLabel(link)}`,
      fields: [
        { name: "nota", label: "Comentari (opcional)", multiline: true, rows: 2, caps: "sentences" },
        { name: "lloc", label: "On s'ha gravat (opcional)", caps: "sentences" },
      ],
      ok: "Puja",
    });
    if (!r) return false;
    await adminDo("Pujant l'àudio…", () => G.addAudio(g, theme, link, blob, ext, r.nota.trim(), r.lloc.trim()), "Àudio afegit.");
    return true;
  };
  const pick = (link) => () =>
    pickFiles("audio/*,.m4a,.mp3,.aac,.wav,.ogg,.opus,.flac", false, ([file]) => upload(link, file, extOf(file.name), file.name));
  const record = (link) => () =>
    recordAudio(`${theme} · ${G.linkLabel(link)}`, (blob, ext) => upload(link, blob, ext, "Gravació"));
  const multi = (link) => () =>
    pickFiles("audio/*,.m4a,.mp3,.aac,.wav,.ogg,.opus,.flac", true, async (list) => {
      if (list.length < 2) return info("Multipista", "Tria almenys dues pistes (un fitxer per pista, totes començant al mateix punt).");
      list.sort((x, y) => G.collator.compare(x.name, y.name));
      const names = cleanTrackNames(list.map((f) => f.name));
      const r = await dialog({
        title: "Multipista nova",
        text: `${G.linkLabel(link)} · ${list.length} pistes: ${names.join(", ")}`,
        fields: [
        { name: "nota", label: "Comentari (opcional)", multiline: true, rows: 2, caps: "sentences" },
        { name: "lloc", label: "Lloc (opcional)", caps: "sentences" },
      ],
        ok: "Puja",
      });
      if (!r) return;
      const tracks = list.map((f, i) => ({ name: `${names[i]}.${extOf(f.name) || "mp3"}`, blob: f }));
      await adminDo("Pujant les pistes…", (w) => G.addMultitrack(g, theme, link, tracks, r.nota.trim(), (t) => w.set(t), r.lloc.trim()), "Multipista afegida.");
    });
  const go = (link) => () =>
    choose("Àudio nou", [
      A.canRecord() && ["🎙 Grava'l ara", record(link)],
      ["📁 Tria un fitxer", pick(link)],
      ["🎚 Multipista (una pista per fitxer, p. ex. de Reaper)", multi(link)],
    ]);
  // Els àudios ja no es lliguen a una partitura: són de tot el tema (la multipista ja té les veus).
  go("")();
}

const fmtTime = (sec) => {
  const t = Math.max(0, sec);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}.${Math.floor((t * 10) % 10)}`;
};

/** 🎙 Grava un àudio i, en aturar-lo, obre el retallador. onSave(blob, ext) el desa. */
async function recordAudio(title, onSave) {
  let rec;
  try {
    rec = await A.startRecording();
  } catch (e) {
    return info("No es pot gravar", "Cal donar permís per fer servir el micròfon.\n\n" + (e.message || String(e)));
  }
  const started = Date.now();
  const time = h("div", { class: "grava-temps" }, "● Gravant 0:00");
  const vu = h("div", { class: "grava-vu" }, h("div"));
  let timer = 0;
  const loop = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    time.textContent = `● Gravant ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    vu.firstChild.style.width = Math.round(rec.level() * 100) + "%";
    timer = requestAnimationFrame(loop);
  };
  const close = () => {
    cancelAnimationFrame(timer);
    back.remove();
  };
  const back = h(
    "div",
    { class: "modal-fons" },
    h(
      "div",
      { class: "modal" },
      h("h3", {}, "Grava un àudio"),
      h("p", { class: "petit" }, title),
      time,
      vu,
      h(
        "div",
        { class: "modal-botons" },
        h("button", { type: "button", class: "sec", onclick: () => (close(), rec.cancel()) }, "Descarta"),
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              close();
              const blob = await rec.stop();
              if (Date.now() - started < 1000 || !blob.size) return toast("La gravació és massa curta");
              trimAudio(blob, A.extForMime(blob.type || rec.mime), title, onSave);
            },
          },
          "■ Atura",
        ),
      ),
    ),
  );
  document.body.append(back);
  loop();
}

/** ✂ Retalla un àudio ja desat: el substitueix pel tros triat (mateix número i dades). */
async function trimSavedAudio(g, theme, a) {
  const wait = busy("Obrint l'àudio…");
  let blob;
  try {
    blob = await G.mediaBlob(g, a.rel);
  } catch (e) {
    wait.close();
    return info("No es pot obrir l'àudio", e.message || String(e));
  }
  wait.close();
  trimAudio(
    blob,
    "",
    `${theme} · ${audioLabel(a)}`,
    (out, ext) => adminDo("Desant l'àudio retallat…", () => G.replaceAudio(g, theme, a, out, ext), "Àudio retallat."),
    { isNew: false },
  );
}

/**
 * ✂ Retalla un àudio abans de desar-lo: s'arrosseguen les marques d'inici i final sobre l'ona,
 * s'escolta el tros triat i es desa. Sense retallar es desa l'original; retallat, en WAV.
 */
async function trimAudio(blob, ext, title, onSave, { isNew = true, buffer: given = null, onRange = null } = {}) {
  const wait = busy("Preparant l'àudio…");
  let buffer = given;
  try {
    if (!buffer) buffer = await A.decode(blob);
  } catch (e) {
    wait.close();
    if (ext && isNew) {
      toast("No es pot retallar aquest àudio: es desa sencer.");
      return onSave(blob, ext);
    }
    return info("No es pot llegir la gravació", e.message || String(e));
  }
  wait.close();
  const dur = buffer.duration;
  const minGap = Math.min(0.5, dur);
  let start = 0;
  let end = dur;
  let pos = 0;
  let src = null;
  let playFrom = 0;
  let playAt = 0;
  const ac = A.audioContext();

  const canvas = h("canvas", { class: "retall-ona" });
  const infoTxt = h("p", { class: "retall-info" });
  const playBtn = h("button", { type: "button", class: "sec", onclick: () => (src ? stop() : play()) }, "▶ Escolta");
  const HANDLE = 14;
  let W = 0;
  let H = 0;
  let pk = null;
  const xOf = (t) => HANDLE + ((W - 2 * HANDLE) * t) / dur;
  const tOf = (x) => Math.min(1, Math.max(0, (x - HANDLE) / (W - 2 * HANDLE))) * dur;

  function draw() {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    if (W !== r.width || H !== r.height) {
      W = r.width;
      H = r.height;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      pk = A.peaks(buffer, Math.max(1, Math.floor((W - 2 * HANDLE) / 3)));
    }
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#272b32";
    c.fillRect(0, 0, W, H);
    const mid = H / 2;
    const bw = (W - 2 * HANDLE) / pk.length;
    const max = Math.max(0.05, ...pk);
    for (let i = 0; i < pk.length; i++) {
      const t = ((i + 0.5) / pk.length) * dur;
      const amp = Math.max(1.5, (pk[i] / max) * (H / 2 - 6));
      c.fillStyle = t >= start && t <= end ? "#b4c6ea" : "#363b44";
      c.fillRect(HANDLE + i * bw + bw * 0.15, mid - amp, bw * 0.7, amp * 2);
    }
    const xs = xOf(start);
    const xe = xOf(end);
    c.fillStyle = "rgba(0,0,0,.6)";
    c.fillRect(0, 0, xs, H);
    c.fillRect(xe, 0, W - xe, H);
    c.fillStyle = "#ecb13b";
    for (const [x, left] of [
      [xs, true],
      [xe, false],
    ]) {
      c.fillRect(x - 1.5, 0, 3, H);
      const l = left ? x - HANDLE : x;
      c.fillRect(l, 0, HANDLE, 28);
      c.fillRect(l, H - 28, HANDLE, 28);
    }
    const xp = xOf(pos);
    c.strokeStyle = "#e0484a";
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(xp, 0);
    c.lineTo(xp, H);
    c.stroke();
    infoTxt.textContent = `Inici ${fmtTime(start)}  ·  Final ${fmtTime(end)}  ·  Durada ${fmtTime(end - start)}`;
  }

  let raf = 0;
  function tick() {
    if (!src) return;
    pos = playFrom + (ac.currentTime - playAt);
    if (pos >= end) return stop();
    draw();
    raf = requestAnimationFrame(tick);
  }
  function play() {
    if (ac.state === "suspended") ac.resume().catch(() => {});
    if (pos < start || pos >= end - 0.05) pos = start;
    src = ac.createBufferSource();
    src.buffer = buffer;
    src.connect(ac.destination);
    playFrom = pos;
    playAt = ac.currentTime;
    src.onended = () => src && stop(true);
    src.start(0, pos, end - pos);
    playBtn.textContent = "⏸ Pausa";
    tick();
  }
  function stop(keep = false) {
    if (src) {
      const s = src;
      src = null;
      s.onended = null;
      try {
        s.stop();
      } catch {}
    }
    cancelAnimationFrame(raf);
    if (!keep && pos >= end) pos = end;
    playBtn.textContent = "▶ Escolta";
    draw();
  }
  function seek(t) {
    const playing = !!src;
    if (playing) stop();
    pos = Math.min(end, Math.max(start, t));
    if (playing) play();
    else draw();
  }

  let drag = 0;
  const xIn = (e) => e.clientX - canvas.getBoundingClientRect().left;
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const x = xIn(e);
    const ds = Math.abs(x - (xOf(start) - HANDLE / 2));
    const de = Math.abs(x - (xOf(end) + HANDLE / 2));
    drag = ds < 28 && ds <= de ? 1 : de < 28 ? 2 : 3;
    move(x);
  });
  canvas.addEventListener("pointermove", (e) => drag && move(xIn(e)));
  const up = () => {
    if (drag === 1) seek(start);
    drag = 0;
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  function move(x) {
    if (drag === 1) start = Math.min(Math.max(0, tOf(x + HANDLE / 2)), end - minGap);
    else if (drag === 2) end = Math.max(Math.min(dur, tOf(x - HANDLE / 2)), start + minGap);
    else if (drag === 3) return seek(tOf(x));
    if (pos < start) pos = start;
    if (pos > end) pos = end;
    draw();
  }

  const close = () => {
    stop();
    window.removeEventListener("resize", draw);
    back.remove();
  };
  const save = async () => {
    stop();
    const whole = start <= 0.001 && end >= dur - 0.001;
    if (whole && !isNew) return close(); // no s'ha retallat: no es toca
    if (onRange) {
      close();
      return onRange(start, end);
    }
    let out = blob;
    let outExt = ext;
    if (!whole || !ext) {
      const w = busy("Retallant…");
      try {
        out = await A.sliceToWav(buffer, start, end);
        outExt = "wav";
      } catch (e) {
        w.close();
        return info("No s'ha pogut retallar", e.message || String(e));
      }
      w.close();
    }
    close();
    const ok = await onSave(out, outExt);
    if (ok === false) trimAudio(blob, ext, title, onSave, { isNew }); // ha cancel·lat la nota: torna al retallador
  };
  const discard = async () => {
    stop();
    if (!isNew) return close();
    if (await confirmDialog("Descarta la gravació", "No es desarà.", "Descarta")) close();
  };
  const back = h(
    "div",
    { class: "modal-fons" },
    h(
      "div",
      { class: "modal" },
      h("h3", {}, "✂ Retalla l'àudio"),
      h("p", { class: "petit" }, title),
      canvas,
      infoTxt,
      h("p", { class: "petit" }, "Arrossega les marques grogues per triar on comença i on acaba. Toca l'ona per escoltar des d'aquell punt."),
      h(
        "div",
        { class: "modal-botons" },
        h("button", { type: "button", class: "sec", onclick: discard }, isNew ? "Descarta" : "Cancel·la"),
        playBtn,
        h("button", { type: "button", onclick: save }, "Desa"),
      ),
    ),
  );
  document.body.append(back);
  window.addEventListener("resize", draw);
  requestAnimationFrame(draw);
}

/** 👥 Assigna: tria la particel·la i marca qui la toca. */
function assignFlow(g, data, theme) {
  const parts = data.parts(theme);
  const members = data.members();
  if (!parts.length) return info("Encara no hi ha particel·les", "Primer afegeix-ne alguna.");
  if (!members.length) return info("Encara no hi ha músics", "Convida músics al grup des de la pantalla del grup.");
  choose(
    "Assigna particel·les",
    parts.map((v) => {
      const who = data.whoHas(theme, v.name);
      return [
        v.name + (who.length ? ` · ${who.join(", ")}` : ""),
        async () => {
          const r = await dialog({
            title: v.name,
            text: "Qui toca aquesta particel·la?",
            fields: members.map((m, i) => ({ name: "m" + i, label: m.name, type: "checkbox", value: who.some((w) => w.toLowerCase() === m.name.toLowerCase()) })),
            ok: "Desa",
          });
          if (!r) return;
          const map = { ...data.assignments(theme) };
          for (const k of Object.keys(map)) if (k.toLowerCase() === v.name.toLowerCase()) delete map[k];
          map[v.name] = members.filter((m, i) => r["m" + i]).map((m) => m.name);
          await adminDo("Desant les assignacions…", () => G.saveAssignments(g, theme, map), "Assignacions desades.");
        },
      ];
    }),
  );
}

/** ⋯ d'una versió: marcar-la com a bona o escriure-hi una nota. */
function versionMenu(g, data, theme, v, rel) {
  const label = `${v.name} ${data.versionLabel(rel)}`;
  choose(label, [
    rel !== v.main && ["★ Marca-la com a versió bona", () => adminDo("Desant…", () => G.setGood(g, theme, v.key, rel), `${label} és ara la versió bona.`)],
    [
      "✎ Nota d'aquesta versió",
      async () => {
        const r = await dialog({ title: "Nota · " + label, fields: [{ name: "t", label: "Nota", multiline: true, value: data.note(theme, rel), caps: "sentences" }], ok: "Desa" });
        if (r) await adminDo("Desant…", () => G.setNote(g, theme, rel, r.t), "Nota desada.");
      },
    ],
  ]);
}

async function editInfo(g, data, theme) {
  const i = data.info(theme);
  const r = await dialog({
    title: "Fitxa del tema",
    fields: [
      { name: "title", label: "Títol", value: i.title, caps: "sentences" },
      { name: "composer", label: "Compositor", value: i.composer, caps: "words" },
      { name: "arranger", label: "Arranjador", value: i.arranger, caps: "words" },
      { name: "genre", label: "Gènere", value: i.genre, caps: "sentences" },
      { name: "key", label: "Tonalitat", value: i.key },
      { name: "tempo", label: "Tempo (negres per minut)", value: i.tempo, type: "text" },
      { name: "duration", label: "Durada aproximada", value: i.duration },
      { name: "voices", label: "Veus", value: i.voices, caps: "sentences" },
      { name: "notes", label: "Notes", value: i.notes, multiline: true, caps: "sentences" },
    ],
    ok: "Desa",
  });
  if (!r) return;
  for (const k of Object.keys(r)) r[k] = r[k].trim();
  await adminDo("Desant la fitxa…", () => G.saveInfo(g, theme, r), "Fitxa desada.");
}

async function editDirector(g, data, theme) {
  const r = await dialog({ title: "Anotacions del director", fields: [{ name: "t", label: "Anotacions", multiline: true, rows: 8, value: data.director(theme), caps: "sentences" }], ok: "Desa" });
  if (r) await adminDo("Desant…", () => G.saveDirector(g, theme, r.t.trim()), "Anotacions desades.");
}

// =====================================================================
// Llistes (del grup i privades)
// =====================================================================

async function newPrivateList(gid) {
  const r = await dialog({ title: "Nova llista privada", fields: [{ name: "nom", label: "Nom de la llista", caps: "sentences" }], ok: "Crea" });
  if (!r || !r.nom.trim()) return;
  const g = await G.getGroup(gid);
  const all = await G.privateSetlists(g);
  const used = new Set(all.map((s) => s.file));
  let n = 1;
  while (used.has(`Llista ${String(n).padStart(2, "0")}.json`)) n++;
  const file = `Llista ${String(n).padStart(2, "0")}.json`;
  all.push({ file, name: r.nom.trim(), themes: [], notes: {} });
  await G.savePrivateSetlists(g, all);
  show(setlistScreen(gid, file, true));
}

function setlistScreen(gid, file, priv) {
  const screen = {
    title: "Llista",
    menu: () =>
      priv
        ? [
            ["Afegeix temes", () => addThemes(gid, file)],
            ["Canvia el nom", () => renamePrivate(gid, file)],
            ["Esborra la llista", () => deletePrivate(gid, file)],
          ]
        : [],
    async render() {
      const g = await G.getGroup(gid);
      const data = await G.loadData(g);
      const s = priv ? (await G.privateSetlists(g)).find((x) => x.file === file) : data.setlists().find((x) => x.file === file);
      if (!s) return h("p", {}, "Aquesta llista ja no existeix.");
      s.notes = s.notes || {};
      screen.title = s.name;
      const canEdit = priv || G.isAdmin(g);
      const known = new Set(data.themes());
      const labelOf = (t, rel) => {
        const v = [data.general(t), ...data.parts(t)].find((x) => x && x.versions.includes(rel));
        return v ? v.name : "";
      };
      const playable = s.themes.filter((t) => known.has(t) && data.scoreFor(t));
      const items = playable.map((t) => scoreItem(g, data, t, data.scoreFor(t), labelOf(t, data.scoreFor(t))));
      const update = async (change) => {
        if (priv) {
          const all = await G.privateSetlists(g);
          const x = all.find((y) => y.file === file);
          x.notes = x.notes || {};
          change(x);
          await G.savePrivateSetlists(g, all);
        } else {
          change(s);
          await G.saveGroupSetlist(g, s);
        }
        rerender();
      };
      const editNote = async (t) => {
        if (!canEdit) {
          if (s.notes[t]) info(t, s.notes[t]);
          return;
        }
        const r = await dialog({ title: `Nota · ${t}`, text: "Nota d'aquest tema dins d'aquesta llista.", fields: [{ name: "nota", label: "Nota", value: s.notes[t] || "", multiline: true, caps: "sentences" }], ok: "Desa" });
        if (r) await update((x) => (r.nota.trim() ? (x.notes[t] = r.nota.trim()) : delete x.notes[t]));
      };
      const move = (i, d) =>
        update((x) => {
          const j = i + d;
          if (j >= 0 && j < x.themes.length) [x.themes[i], x.themes[j]] = [x.themes[j], x.themes[i]];
          // El tema que es mou queda ordenat (agafa número).
          if (x.pending) x.pending = x.pending.filter((t) => t !== x.themes[j]);
        });
      const remove = (i) => update((x) => x.themes.splice(i, 1));
      return [
        h("div", { class: "capsalera" }, h("div", { class: "grup-nom" }, s.name), h("div", { class: "fila-sub" }, `${s.themes.length} temes · ${priv ? "llista privada" : "llista del grup"}`)),
        items.length > 0 && h("button", { onclick: () => openViewer(items, 0) }, "▶ Toca la llista"),
        s.themes.length > 0 && hint("Toca un tema per obrir la teva partitura · 📒 nota del tema en aquesta llista · 🎼 fitxa del tema"),
        list(
          !s.themes.length && row({ title: priv ? "Llista buida. Toca ＋ Tria els temes." : "Llista buida." }),
          s.themes.map((t, i) => {
            const ok = known.has(t);
            const idx = items.findIndex((it) => it.title === t);
            const inf = ok ? data.info(t) : null;
            const extra = inf ? [inf.composer, inf.genre].filter(Boolean).join(" · ") : "";
            const note = s.notes[t] || "";
            return h(
              "div",
              { class: "fila", role: "button", onclick: idx >= 0 ? () => openViewer(items, idx) : ok ? () => show(themeScreen(gid, t)) : null },
              h("button", { type: "button", class: "llibreta" + (note ? " plena" : ""), "aria-label": "Nota del tema", onclick: (e) => (e.stopPropagation(), editNote(t)) }, "📒"),
              h(
                "div",
                { class: "fila-text" },
                h("div", { class: "fila-titol" }, (ok && data.themeHasAudio(t) ? "🔊 " : "") + ((s.pending || []).includes(t) ? "· " : `${i + 1}. `) + data.shown(t), ok && h("small", { class: "fila-tag" }, data.partsFor(t).assigned.map((v) => v.name).join(", "))),
                extra && h("div", { class: "fila-sub" }, extra),
                !ok && h("div", { class: "fila-sub" }, "Aquest tema ja no és al repertori"),
                ok && idx < 0 && h("div", { class: "fila-sub" }, "⚠ No hi ha cap partitura (sincronitza el grup)"),
                note && h("div", { class: "nota-llista" }, note),
              ),
              h(
                "span",
                { class: "botons-fila" },
                ok && h("button", { type: "button", class: "estrella", "aria-label": "Fitxa del tema", onclick: (e) => (e.stopPropagation(), show(themeScreen(gid, t))) }, "🎼"),
                priv &&
                  h(
                    "span",
                    { class: "ordre" },
                    h("button", { onclick: (e) => (e.stopPropagation(), move(i, -1)), "aria-label": "Puja" }, "↑"),
                    h("button", { onclick: (e) => (e.stopPropagation(), move(i, 1)), "aria-label": "Baixa" }, "↓"),
                    h("button", { onclick: (e) => (e.stopPropagation(), remove(i)), "aria-label": "Treu" }, "✕"),
                  ),
              ),
            );
          }),
        ),
        priv && addButton("＋ Tria els temes", () => addThemes(gid, file)),
      ];
    },
  };
  return screen;
}

async function addThemes(gid, file) {
  const g = await G.getGroup(gid);
  const data = await G.loadData(g);
  const all = await G.privateSetlists(g);
  const s = all.find((x) => x.file === file);
  // Tots els temes del repertori, marcats si ja són a la llista; els nous van al final, sense número.
  const themes = [...data.themes()].sort((a, b) => data.shown(a).localeCompare(data.shown(b), "ca"));
  if (!themes.length) return toast("No hi ha temes al repertori");
  const r = await dialog({
    title: "Temes de la llista",
    fields: themes.map((t, i) => ({ name: "t" + i, label: data.shown(t), type: "checkbox", value: s.themes.includes(t) })),
    ok: "Desa",
  });
  if (!r) return;
  s.pending = s.pending || [];
  s.themes = [...new Set(s.themes)].filter((t) => !themes.includes(t) || r["t" + themes.indexOf(t)]);
  themes.forEach((t, i) => {
    if (r["t" + i] && !s.themes.includes(t)) {
      s.themes.push(t);
      s.pending.push(t);
    }
  });
  s.pending = s.pending.filter((t) => s.themes.includes(t));
  await G.savePrivateSetlists(g, all);
  rerender();
}

async function renamePrivate(gid, file) {
  const g = await G.getGroup(gid);
  const all = await G.privateSetlists(g);
  const s = all.find((x) => x.file === file);
  const r = await dialog({ title: "Nom de la llista", fields: [{ name: "nom", label: "Nom", value: s.name }], ok: "Desa" });
  if (!r || !r.nom.trim()) return;
  s.name = r.nom.trim();
  await G.savePrivateSetlists(g, all);
  rerender();
}

async function deletePrivate(gid, file) {
  if (!(await confirmDialog("Esborra la llista", "Vols esborrar aquesta llista privada?", "Esborra"))) return;
  const g = await G.getGroup(gid);
  await G.savePrivateSetlists(g, (await G.privateSetlists(g)).filter((x) => x.file !== file));
  back();
}

// =====================================================================
// Inici
// =====================================================================

async function start() {
  // Invitació a l'adreça (QR o enllaç): va darrere del «#», així que no surt mai del navegador.
  const pendingInvite = findCode(decodeURIComponent(location.hash.slice(1)));
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  stack.push(homeScreen());
  await render();
  // Primera vegada (dins la icona de la pantalla d'inici, o fora de l'iPad/iPhone): qui ets.
  if (!(isIos() && !isStandalone()) && !(await profileComplete())) {
    await onboarding();
    rerender();
  }

  if (pendingInvite) {
    if (isIos() && !isStandalone()) {
      // A l'iPad i l'iPhone, el que es fa a Safari no passa a la icona de la pantalla d'inici: primer cal instal·lar-la.
      const ok = await dialog({
        title: "T'han convidat a un grup",
        text:
          `El teu codi és ${pendingInvite}.\n\n1. Toca «Copia el codi».\n2. Desa EnSolFa a la pantalla d'inici (Comparteix ⬆︎ › Afegeix a la pantalla d'inici).\n` +
          "3. Obre-la des de la icona, toca ⋮ › Uneix-te a un grup i enganxa-hi el codi.",
        ok: "Copia el codi",
        cancel: "Tanca",
      });
      if (ok) {
        try {
          await navigator.clipboard.writeText(pendingInvite);
          toast("Codi copiat ✓");
        } catch (e) {
          toast("No l'he pogut copiar");
        }
      }
    } else {
      joinFlow(pendingInvite);
    }
  }
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  // Versió nova de l'app: es recarrega (si no s'està tocant). La primera instal·lació no recarrega res.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading || document.querySelector(".visor, .modal-fons")) return;
    reloading = true;
    location.reload();
  });
}

start();
