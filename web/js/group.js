// Grups, sincronització a través del servidor EnSolFa i lectura de l'estructura del grup
// (equivalent a Storage.kt, Sync.kt, GroupSetup.kt i Audio.kt de l'app Android).
//
// Estructura d'un grup (la mateixa que fa servir l'app Android):
//   _grup.json · MUSICS/<nom>/Dades.json · LLISTES/Repertori NN.json
//   REPERTORI/<tema>/{Info.json, Diari.json, Director.json, Versions.json, GENERAL/…, PARTICEL·LES/…,
//                     ASSIGNACIONS/Director.json, AUDIO/{Audio$NN.m4a, Audios.json}}
// Les particel·les triades, les llistes privades i les anotacions són només d'aquest aparell.

import { kv, files } from "./db.js";
import { ServerCloud, CloudError } from "./server.js";
import * as secrets from "./secrets.js";
import { configFromJson, adminVerdict, configPayload, sign } from "./crypto.js";

export { CloudError };

export const CONFIG = "/_grup.json";
export const TEMES = "/REPERTORI";
export const GENERAL = "GENERAL";
export const PARTICELLES = "PARTICEL·LES";
/** Documents d'un sol fitxer per a diverses veus: es desen un cop i s'enllacen a cada veu (Versions.json «enllacos»). */
export const SHARED = "COMPARTIDES";
export const MUSICS = "/MUSICS";
export const LLISTES = "/LLISTES";
export const ASSIGNACIONS = "ASSIGNACIONS";
export const AUDIO = "AUDIO";
/** Carpeta d'una multipista dins AUDIO: «Pistes$01». */
export const MULTI = "Pistes$";
const AUDIOS = "Audios.json";
const VERSIONS = "Versions.json";

const SCORE_EXT = ["pdf", "jpg", "jpeg", "png", "webp"];
const AUDIO_EXT = ["m4a", "mp3", "aac", "ogg", "opus", "wav", "amr", "3gp", "flac", "mp4"];
const ext = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
export const isScore = (name) => SCORE_EXT.includes(ext(name));
export const isPdf = (name) => ext(name) === "pdf";
const isAudioRel = (rel) => AUDIO_EXT.includes(ext(rel)) && rel.toLowerCase().includes("/" + AUDIO.toLowerCase() + "/");
/** Partitures i àudios: fitxers grans que es poden deixar al núvol fins que s'obren. */
const isMedia = (rel) => (isScore(rel) && rel.toLowerCase().startsWith(TEMES.toLowerCase() + "/")) || isAudioRel(rel);

export const collator = new Intl.Collator("ca", { sensitivity: "base", numeric: true });
const byName = (a, b) => collator.compare(a, b);
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export const vv = (n) => "v" + String(n).padStart(2, "0");

/** Treu els caràcters que no poden anar en un nom de fitxer o carpeta (safeName / safePart). */
export function safePart(s) {
  return String(s || "").replace(/\$/g, "-").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
}

function nowIso() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// =====================================================================
// Grups desats en aquest navegador
// =====================================================================

export async function allGroups() {
  return (await kv.get("grups", [])).slice();
}

async function saveGroups(list) {
  await kv.set("grups", list);
}

export async function getGroup(id) {
  return (await allGroups()).find((g) => g.id === id) || null;
}

export async function putGroup(g) {
  const list = await allGroups();
  const i = list.findIndex((x) => x.id === g.id);
  const { syncing, ...plain } = g;
  if (i >= 0) list[i] = plain;
  else list.push(plain);
  await saveGroups(list);
}

/** Grups de la versió anterior (Dropbox amb codi i clau): ja no funcionen, cal la invitació nova. */
export const isLegacy = (g) => g.mode !== "servidor";

/** Treu el grup d'aquest navegador (no toca res del núvol). */
export async function removeGroup(g) {
  await saveGroups((await allGroups()).filter((x) => x.id !== g.id));
  await files.clearGroup(g.id);
  for (const k of ["carpetes:", "pendents:", "testimoni:", "privades:", "triades:"]) await kv.del(k + g.id);
  clouds.delete(g.id);
  dataCache.delete(g.id);
}

const clouds = new Map();

export async function cloudOf(g) {
  if (isLegacy(g)) {
    throw new CloudError(
      "Aquest grup és de la versió anterior d'EnSolFa. Treu-lo (⋮ › Treu un grup) i torna-t'hi a unir amb la invitació nova de l'administrador.",
    );
  }
  if (clouds.has(g.id)) return clouds.get(g.id);
  const text = await secrets.open(g.connX);
  if (!text) {
    throw new CloudError("Les claus d'accés d'aquest grup no són en aquest aparell. Torna-t'hi a unir amb una invitació nova.");
  }
  const c = new ServerCloud(JSON.parse(text), async (rol) => {
    if (g.rol === rol) return;
    g.rol = rol;
    const saved = await getGroup(g.id);
    if (saved) await putGroup({ ...saved, rol });
  });
  clouds.set(g.id, c);
  return c;
}

/** En els grups del servidor, qui és administrador ho decideix el servidor (rol de la darrera sessió). */
export const isAdmin = (g) => g.rol === "admin";

// =====================================================================
// Unir-se i crear grups
// =====================================================================

async function readConfig(cloud) {
  try {
    return JSON.parse(await (await cloud.download(CONFIG)).text());
  } catch (e) {
    // Sense xarxa o sense accés: és un error de debò. Qualsevol altra cosa vol dir que no hi és.
    if (e.code === 0 || e.code === 401 || e.code === 410 || e.code === 429) throw e;
    return null;
  }
}

/** S'uneix al grup amb la connexió que ha donat el servidor. Si el grup ja era aquí, n'actualitza la connexió. */
export async function joinGroup(conn, progress = () => {}) {
  const cloud = new ServerCloud(conn);
  progress("Llegint el grup…");
  const config = await readConfig(cloud);
  if (!config || !config.id) throw new CloudError("No trobo el grup al servidor (no hi ha _grup.json). Avisa l'administrador.");
  const existing = await getGroup(config.id);
  const known = !!existing && !isLegacy(existing);
  const g = existing || { id: config.id, adminKey: "", adminAccount: "" };
  Object.assign(g, {
    name: config.nom || conn.nomGrup || "Grup",
    me: conn.carpeta,
    account: conn.persona,
    mode: "servidor",
    rol: conn.rol,
    unlinked: false,
    connX: await secrets.seal(JSON.stringify(conn)),
  });
  clouds.delete(g.id);
  await putGroup(g);
  await sync(g, progress);
  return { group: g, known };
}

/** Escriu (o completa) la fitxa del músic d'aquest navegador amb les dades del perfil i la puja. */
export async function writeMember(g, profile) {
  const rel = `${MUSICS}/${safePart(g.me)}/Dades.json`;
  const prev = (await loadData(g)).json(rel) || {};
  const o = {
    ...prev,
    compte: g.account,
    nom: g.me,
    correu: profile.correu || prev.correu || "",
    telefon: profile.compartirTelefon !== false ? profile.telefon || prev.telefon || "" : "",
    mitja: profile.mitja || prev.mitja || "",
    instruments: profile.instruments || prev.instruments || "",
    clauPublica: await secrets.publicKey(),
  };
  await writeJson(g, rel, o);
  await uploadPending(g).catch(() => {});
}

/**
 * Crea l'estructura d'un grup nou a la carpeta que el servidor acaba de crear (com createGroupAt a Android):
 * _grup.json signat per aquest navegador, REPERTORI, LLISTES i MUSICS, i l'administrador com a primer músic.
 */
export async function createGroup(conn, groupName, profile, progress = () => {}) {
  const cloud = new ServerCloud(conn);
  progress("Comprovant la carpeta…");
  if (await readConfig(cloud)) throw new CloudError("Aquesta carpeta ja és un grup d'EnSolFa. Fes «Uneix-te a un grup».");
  const me = conn.carpeta;
  const keys = await secrets.signingKeys();
  const adminKey = await secrets.publicKey();
  const id = crypto.randomUUID();
  const signature = await sign(keys.privateKey, configPayload(id, conn.persona, me, adminKey));
  const config = {
    versio: 3,
    id,
    nom: groupName,
    servei: "servidor",
    mode: "servidor",
    cap: { compte: conn.persona, nom: me },
    permisos: { general: "tots", diari: "tots" },
    signatura: { clauAdmin: adminKey, signatura: signature, clauAnterior: "", signaturaCessio: "" },
  };
  const g = {
    id,
    name: groupName,
    me,
    account: conn.persona,
    mode: "servidor",
    rol: conn.rol,
    adminKey,
    adminAccount: conn.persona,
    connX: await secrets.seal(JSON.stringify(conn)),
  };
  clouds.delete(g.id);
  await putGroup(g);
  progress("Creant les carpetes del grup…");
  for (const dir of [TEMES, LLISTES, MUSICS]) await cloud.createFolder(dir);
  await writeJson(g, CONFIG, config);
  await writeMember(g, profile);
  await sync(g, progress);
  return g;
}

/** Invitació d'un sol ús (7 dies) per a un músic nou. */
export async function invite(g) {
  return (await cloudOf(g)).invite();
}

// =====================================================================
// Fitxers locals i canvis pendents de pujar
// =====================================================================

async function pending(g) {
  return kv.get("pendents:" + g.id, []);
}

async function setPending(g, list) {
  await kv.set("pendents:" + g.id, list);
}

/** Desa un JSON al navegador i el marca per pujar-lo. */
export async function writeJson(g, rel, o) {
  const text = JSON.stringify(o, null, 2);
  await files.put(g.id, rel.toLowerCase(), { display: rel, rev: "", text, size: text.length });
  const p = await pending(g);
  if (!p.includes(rel)) p.push(rel);
  await setPending(g, p);
  dataCache.delete(g.id);
}

export async function pendingCount(g) {
  return (await pending(g)).length;
}

export async function uploadPending(g) {
  const list = await pending(g);
  if (!list.length || g.unlinked) return 0;
  const cloud = await cloudOf(g);
  let n = 0;
  let firstError = null;
  for (const rel of list) {
    try {
      const rec = await files.get(g.id, rel.toLowerCase());
      if (rec && rec.text != null) {
        const meta = await cloud.write(rel, rec.text);
        await files.put(g.id, rel.toLowerCase(), { display: rel, rev: meta.rev || "", text: rec.text, size: rec.text.length });
        n++;
      }
      await setPending(g, (await pending(g)).filter((x) => x !== rel));
    } catch (e) {
      firstError = firstError || e;
    }
  }
  dataCache.delete(g.id);
  if (firstError) throw firstError;
  return n;
}

// =====================================================================
// Sincronització
// =====================================================================

export const UNLINKED = "Desvinculat del núvol";

/** Fitxers que la versió web no fa servir: zones privades, excepte les anotacions personals d'aquesta persona. */
const skip = (rel, g) =>
  (rel.startsWith("/_personal/") && !rel.startsWith(`/_personal/${safePart(g.me).toLowerCase()}/anotacions/`) && rel !== `/_personal/${safePart(g.me).toLowerCase()}`) ||
  rel.startsWith("/_admin/");

export async function sync(g, progress = () => {}, opts = {}) {
  const cloud = await cloudOf(g);
  // El servidor diu si aquest aparell encara és al grup (410 = donat de baixa).
  try {
    await cloud.session(true);
  } catch (e) {
    if (e.code === 410) {
      g.unlinked = true;
      await putGroup(g);
      dataCache.delete(g.id);
      return `${UNLINKED}: l'administrador t'ha tret l'accés. Conserves el que tens en aquest aparell.`;
    }
    throw e;
  }
  if (g.unlinked) g.unlinked = false;

  progress("Pujant canvis…");
  let up = 0;
  try {
    up = await uploadPending(g);
  } catch (e) {
    if (e.code === 0) throw e; // sense xarxa
  }

  progress("Llegint la carpeta del grup…");
  const remote = await cloud.listAll();
  const folders = remote.filter((r) => r.folder && !skip(r.lower, g)).map((r) => r.display);
  await kv.set("carpetes:" + g.id, folders);

  const remoteFiles = remote.filter((r) => !r.folder && !skip(r.lower, g));
  const local = new Map((await files.list(g.id)).map((f) => [f.rel, f]));
  const pend = new Set((await pending(g)).map((r) => r.toLowerCase()));
  const offline = opts.allScores ?? (await kv.get("baixaTot", false));

  const toDownload = remoteFiles.filter((r) => {
    if (pend.has(r.lower)) return false;
    const known = local.get(r.lower);
    if (!known) return true;
    if (known.rev !== r.rev) return true;
    return !known.hasData && (offline || !isMedia(r.lower));
  });
  // Primer els JSON (petits i necessaris per veure el grup); després partitures i àudios.
  toDownload.sort((a, b) => Number(isMedia(a.lower)) - Number(isMedia(b.lower)));

  let i = 0;
  let lazy = 0;
  for (const r of toDownload) {
    i++;
    if (isMedia(r.lower) && !offline) {
      // Sense «baixa-ho tot»: només es recorda que existeix; es baixa en obrir-lo.
      await files.put(g.id, r.lower, { display: r.display, rev: r.rev, size: r.size });
      lazy++;
      continue;
    }
    progress(`Baixant ${i}/${toDownload.length}: ${r.display.split("/").pop()}`);
    const blob = await cloud.download(r.display);
    if (isMedia(r.lower)) await files.put(g.id, r.lower, { display: r.display, rev: r.rev, blob, size: r.size });
    else {
      const text = await blob.text();
      await files.put(g.id, r.lower, { display: r.display, rev: r.rev, text, size: text.length });
    }
  }

  const remoteKeys = new Set(remoteFiles.map((r) => r.lower));
  let deleted = 0;
  for (const rel of local.keys()) {
    if (!remoteKeys.has(rel) && !pend.has(rel)) {
      await files.del(g.id, rel);
      deleted++;
    }
  }

  g.lastSync = Date.now();
  dataCache.delete(g.id);
  const data = await loadData(g, true);
  await data.checkAdmin();
  // Si l'administrador ha canviat el nom del grup, aquí també es veu el nom nou.
  if (data.rawConfig.nom && data.rawConfig.nom !== g.name) g.name = data.rawConfig.nom;
  await putGroup(g);

  const parts = ["Sincronitzat"];
  if (toDownload.length - lazy > 0) parts.push(`${toDownload.length - lazy} baixats`);
  if (up > 0) parts.push(`${up} pujats`);
  if (deleted > 0) parts.push(`${deleted} esborrats`);
  return parts.join(" · ");
}

/** Contingut d'una partitura o d'un àudio (Blob). Si no és al navegador, el baixa i el desa. */
export async function mediaBlob(g, rel) {
  const rec = await files.get(g.id, rel.toLowerCase());
  if (rec && rec.blob) return rec.blob;
  const blob = await (await cloudOf(g)).download(rel);
  await files.put(g.id, rel.toLowerCase(), { display: rel, rev: rec?.rev || "", blob, size: blob.size });
  dataCache.delete(g.id);
  return blob;
}

// =====================================================================
// Lectura de l'estructura del grup
// =====================================================================

function safeJson(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

const dataCache = new Map();

/** Fotografia del grup tal com és al navegador, amb funcions per llegir-la. */
export async function loadData(g, fresh = false) {
  if (!fresh && dataCache.has(g.id)) return dataCache.get(g.id);
  const list = await files.list(g.id);
  const folders = await kv.get("carpetes:" + g.id, []);
  const chosen = await kv.get("triades:" + g.id, {});
  const d = new GroupData(g, list, folders, chosen);
  dataCache.set(g.id, d);
  return d;
}

/** Nom de la veu i número de versió a partir del nom del fitxer: «Títol$VV» o «Títol$Instrument$VV». */
export function parseScore(folder, fileName) {
  const parts = fileName.replace(/\.[^.]+$/, "").split("$");
  const version = parseInt(parts[parts.length - 1], 10) || 1;
  let name;
  if (folder === GENERAL) name = "General";
  else if (parts.length >= 3) name = parts[parts.length - 2];
  else name = parts[0];
  return { name, version };
}

/** Número d'un àudio: «Audio$03.m4a» → 3; sense número → 0. */
export function audioNumber(rel) {
  const base = rel.split("/").pop().replace(/\.[^.]+$/, "");
  return base.includes("$") ? parseInt(base.split("$").pop(), 10) || 0 : 0;
}

/** Descripció del vincle d'un àudio: «Tot el tema», «Gralla 1», «Gralla 1 · v02». */
export function linkLabel(link) {
  if (!link) return "Tot el tema";
  const [folder, ...r] = link.split("/");
  const rest = r.join("/");
  if (!rest.includes(".")) return rest;
  const p = parseScore(folder, rest);
  return `${p.name} · ${vv(p.version)}`;
}

class GroupData {
  constructor(g, list, folders, chosen) {
    this.g = g;
    this.byLower = new Map(list.map((f) => [f.rel, f]));
    this.list = list;
    this.folders = folders;
    this.chosenMap = chosen || {};
    this.tampered = false;
  }

  json(rel) {
    return safeJson(this.byLower.get(rel.toLowerCase())?.text);
  }

  has(rel) {
    return this.byLower.has(rel.toLowerCase());
  }

  isDownloaded(rel) {
    return !!this.byLower.get(rel.toLowerCase())?.hasData;
  }

  get rawConfig() {
    return this.json(CONFIG) || {};
  }

  /** Aplica AdminTrust: fixa la clau de l'administrador la primera vegada i avisa si algú la canvia sense signar. */
  async checkAdmin() {
    const raw = this.json(CONFIG);
    if (!raw || !raw.cap) return;
    const c = configFromJson(raw);
    const v = await adminVerdict(c, this.g.adminKey);
    if (v === "accepted") {
      if (this.g.adminKey !== c.adminKey || this.g.adminAccount !== c.capAccount) {
        this.g.adminKey = c.adminKey;
        this.g.adminAccount = c.capAccount;
        await putGroup(this.g);
      }
      this.capAccount = c.capAccount;
    } else if (v === "legacy") {
      this.capAccount = c.capAccount;
    } else {
      this.tampered = true;
      this.capAccount = this.g.adminAccount;
    }
  }

  get groupName() {
    return this.rawConfig.nom || this.g.name;
  }

  get capName() {
    return (this.rawConfig.cap || {}).nom || "";
  }

  get unlinked() {
    return !!this.g.unlinked;
  }

  /** Noms de les subcarpetes directes d'una carpeta del grup (també les buides). */
  children(dir) {
    const out = new Set();
    const pre = dir.toLowerCase() + "/";
    for (const f of this.folders) {
      if (f.toLowerCase().startsWith(pre)) {
        const name = f.substring(pre.length).split("/")[0];
        if (name) out.add(name);
      }
    }
    for (const f of this.list) {
      if (f.rel.startsWith(pre)) {
        const rest = f.display.substring(pre.length).split("/");
        if (rest.length > 1 && rest[0]) out.add(rest[0]);
      }
    }
    return [...out];
  }

  members() {
    const capAccount = this.capAccount ?? (this.rawConfig.cap || {}).compte;
    const capName = this.capName;
    const out = this.children(MUSICS).map((name) => {
      const d = this.json(`${MUSICS}/${name}/Dades.json`) || {};
      return {
        name,
        account: d.compte || "",
        email: d.correu || "",
        phone: d.telefon || "",
        media: d.mitja || "",
        instruments: d.instruments || "",
        joined: !!d.compte,
        admin: (!!capAccount && d.compte === capAccount) || name === capName,
      };
    });
    // Ordre que ha triat l'administrador (_ordre_musics.json); els que no hi són, al final per ordre alfabètic.
    const order = ((this.json("/_ordre_musics.json") || {}).ordre || []).map((n) => String(n).toLowerCase());
    const idx = (m) => {
      const i = order.indexOf(m.name.toLowerCase());
      return i < 0 ? order.length : i;
    };
    return out.sort((a, b) => idx(a) - idx(b) || byName(a.name, b.name));
  }

  /** Agenda del grup (/Agenda.json): bolos, assajos i esdeveniments, per data i hora. */
  agenda() {
    const list = (this.json("/Agenda.json") || {}).entrades || [];
    return list.slice().sort((a, b) => (a.data + (a.hora || "")).localeCompare(b.data + (b.hora || "")));
  }

  themes() {
    return this.children(TEMES).filter((t) => !t.startsWith("_")).sort(byName);
  }

  dir(theme) {
    return `${TEMES}/${theme}`;
  }

  /** Títol que es mostra (el «Títol» de la Info); la carpeta, que és el que guarden les llistes, no canvia. */
  shown(theme) {
    const o = this.json(`${this.dir(theme)}/Info.json`) || {};
    return (o.titol || "").trim() || theme;
  }

  info(theme) {
    const o = this.json(`${this.dir(theme)}/Info.json`) || {};
    return {
      title: o.titol || theme,
      composer: o.compositor || "",
      arranger: o.arranjador || "",
      genre: o.genere || "",
      notes: o.notes || "",
      key: o.tonalitat || "",
      voices: o.veus || "",
      tempo: o.tempo || "",
      duration: o.durada || "",
    };
  }

  director(theme) {
    return (this.json(`${this.dir(theme)}/Director.json`) || {}).anotacions || "";
  }

  diary(theme) {
    return ((this.json(`${this.dir(theme)}/Diari.json`) || {}).entrades || [])
      .filter((e) => !e.esborrat)
      .sort((a, b) => ((b.data || "") + b.id).localeCompare((a.data || "") + a.id));
  }

  versionsJson(theme) {
    return this.json(`${this.dir(theme)}/${VERSIONS}`) || {};
  }

  /** Nota d'una versió o d'un àudio (Versions.json). */
  note(theme, rel) {
    const k = rel.substring(this.dir(theme).length + 1);
    return ((this.versionsJson(theme).notes || {})[k] || "").trim();
  }

  /**
   * Veus d'una carpeta (GENERAL o PARTICEL·LES) amb totes les versions, de la més antiga a la més nova.
   * main = la versió bona (la marcada a Versions.json o, si no n'hi ha, la darrera).
   */
  voices(theme, folder) {
    const prefix = `${this.dir(theme)}/${folder}/`.toLowerCase();
    const good = this.versionsJson(theme).bones || {};
    const groups = new Map();
    for (const f of this.list) {
      if (!f.rel.startsWith(prefix)) continue;
      const fileName = f.display.substring(prefix.length);
      if (fileName.includes("/") || !isScore(fileName)) continue;
      const { name, version } = parseScore(folder, fileName);
      const key = name.toLowerCase();
      if (!groups.has(key)) groups.set(key, { theme, folder, name, key: `${folder}/${name}`, files: [] });
      groups.get(key).files.push({ rel: f.display, version });
    }
    // Documents compartits enllaçats a cada veu.
    const links = this.versionsJson(theme).enllacos || {};
    for (const [k, list] of Object.entries(links)) {
      if (!k.startsWith(folder + "/")) continue;
      const name = k.substring(folder.length + 1);
      const key = name.toLowerCase();
      for (const l of list || []) {
        const real = this.byLower.get(`${this.dir(theme)}/${l}`.toLowerCase());
        const rel = real ? real.display : `${this.dir(theme)}/${l}`;
        if (!groups.has(key)) groups.set(key, { theme, folder, name, key: `${folder}/${name}`, files: [] });
        if (!groups.get(key).files.some((x) => eq(x.rel, rel))) groups.get(key).files.push({ rel, version: parseScore(SHARED, l.split("/").pop()).version, shared: true });
      }
    }
    return [...groups.values()]
      .map((v) => {
        v.files.sort((a, b) => a.version - b.version);
        v.versions = v.files.map((x) => x.rel);
        const gk = good[v.key];
        const marked = gk ? (gk.includes("/") ? `${this.dir(theme)}/${gk}` : `${this.dir(theme)}/${folder}/${gk}`) : null;
        v.main = (marked && v.versions.find((r) => eq(r, marked))) || v.versions[v.versions.length - 1];
        v.version = v.files.find((x) => x.rel === v.main).version;
        return v;
      })
      .sort((a, b) => byName(a.name, b.name));
  }

  general(theme) {
    return this.voices(theme, GENERAL)[0] || null;
  }

  /** Veus (noms) que comparteixen un document de COMPARTIDES. */
  sharedBy(theme, rel) {
    const k = rel.substring(this.dir(theme).length + 1);
    return Object.entries(this.versionsJson(theme).enllacos || {})
      .filter(([, l]) => (l || []).some((x) => eq(x, k)))
      .map(([key]) => key.substring(key.indexOf("/") + 1));
  }

  parts(theme) {
    return this.voices(theme, PARTICELLES);
  }

  /** Versió d'una ruta de partitura (vNN). */
  versionLabel(rel) {
    const p = rel.split("/");
    return vv(parseScore(p[p.length - 2], p[p.length - 1]).version);
  }

  /** Àudios del tema amb el seu vincle (tot el tema, una partitura o una versió), nota, data i lloc. */
  audios(theme) {
    const prefix = `${this.dir(theme)}/${AUDIO}/`.toLowerCase();
    const meta = this.json(`${this.dir(theme)}/${AUDIO}/${AUDIOS}`) || {};
    // Multipistes: AUDIO/Pistes$NN/<pista>.<ext>, en l'ordre de «pistes» d'Audios.json.
    const multis = new Map();
    for (const f of this.list) {
      if (!f.rel.startsWith(prefix) || !AUDIO_EXT.includes(ext(f.rel))) continue;
      const rest = f.display.substring(prefix.length).split("/");
      if (rest.length !== 2 || !rest[0].startsWith(MULTI)) continue;
      const dir = f.display.substring(0, f.display.length - rest[1].length - 1);
      if (!multis.has(rest[0])) multis.set(rest[0], { dir, names: [] });
      multis.get(rest[0]).names.push(rest[1]);
    }
    const multi = [...multis.entries()].map(([folder, { dir, names }]) => {
      const o = meta[folder] || {};
      const order = (o.pistes || []).filter((n) => names.includes(n));
      const all = [...order, ...names.filter((n) => !order.includes(n)).sort(byName)];
      return {
        rel: dir,
        link: o.vincle || "",
        note: o.nota || "",
        date: o.data || "",
        place: o.lloc || "",
        multi: true,
        tracks: all.map((n) => `${dir}/${n}`),
      };
    });
    return this.list
      .filter((f) => f.rel.startsWith(prefix) && !f.rel.substring(prefix.length).includes("/") && AUDIO_EXT.includes(ext(f.rel)))
      .map((f) => {
        const file = f.display.split("/").pop();
        const o = meta[file];
        // Àudios d'abans (sense dades): «GENERAL$01.m4a» o «Gralla 1$01.m4a» → aquella partitura.
        const base = file.replace(/\.[^.]+$/, "").split("$")[0];
        const legacy = eq(base, "GENERAL") ? `${GENERAL}/General` : `${PARTICELLES}/${base}`;
        return {
          rel: f.display,
          link: o ? o.vincle || "" : legacy,
          note: o && "nota" in o ? o.nota || "" : this.note(theme, f.display),
          date: o?.data || "",
          place: o?.lloc || "",
        };
      })
      .concat(multi)
      .sort((a, b) => audioNumber(a.rel) - audioNumber(b.rel) || byName(a.rel, b.rel));
  }

  /** Àudios lligats exactament a un vincle ("" = tot el tema). */
  audiosFor(theme, link, all = this.audios(theme)) {
    return all.filter((a) => eq(a.link, link));
  }

  /** Àudios que s'ofereixen en obrir una versió concreta: els d'aquesta versió, de la partitura i del tema. */
  audiosForScore(theme, rel, all = this.audios(theme)) {
    const p = rel.split("/");
    const folder = p[p.length - 2];
    const file = p[p.length - 1];
    const key = `${folder}/${parseScore(folder, file).name}`;
    return all.filter((a) => !a.link || eq(a.link, key) || a.link === `${folder}/${file}`);
  }

  themeHasAudio(theme) {
    const prefix = `${this.dir(theme)}/${AUDIO}/`.toLowerCase();
    return this.list.some((f) => f.rel.startsWith(prefix) && AUDIO_EXT.includes(ext(f.rel)));
  }

  /** Particel·la → músics assignats pel director. */
  assignments(theme) {
    return (this.json(`${this.dir(theme)}/${ASSIGNACIONS}/Director.json`) || {}).assignacions || {};
  }

  /** Particel·les triades pel músic d'aquest aparell (només en aquest aparell). */
  chosen(theme) {
    return this.chosenMap[theme] || [];
  }

  /** Particel·les d'un tema en l'ordre en què les ha de veure el músic: assignades, triades i la resta. */
  partsFor(theme) {
    const musician = this.g.me;
    const all = this.parts(theme);
    const assignedNames = Object.entries(this.assignments(theme))
      .filter(([, who]) => (who || []).some((w) => eq(w, musician)))
      .map(([part]) => part);
    const chosenNames = this.chosen(theme);
    const a = all.filter((v) => assignedNames.some((n) => eq(n, v.name)));
    const c = all.filter((v) => !a.includes(v) && chosenNames.some((n) => eq(n, v.name)));
    return { assigned: a, chosen: c, rest: all.filter((v) => !a.includes(v) && !c.includes(v)) };
  }

  /** Qui té assignada cada particel·la. */
  whoHas(theme, part) {
    const e = Object.entries(this.assignments(theme)).find(([p]) => eq(p, part));
    return e ? e[1] : [];
  }

  /** Partitura que ha de tocar el músic: l'assignada, si no la triada, si no la general (sempre la versió bona). */
  scoreFor(theme) {
    const { assigned, chosen } = this.partsFor(theme);
    return (assigned[0] || chosen[0])?.main || this.general(theme)?.main || null;
  }

  setlists() {
    const prefix = (LLISTES + "/").toLowerCase();
    return this.list
      .filter((f) => f.rel.startsWith(prefix) && f.rel.endsWith(".json") && !f.rel.substring(prefix.length).includes("/"))
      .sort((a, b) => byName(a.display, b.display))
      .map((f) => {
        const o = safeJson(f.text) || {};
        const file = f.display.substring(LLISTES.length + 1);
        return { file, name: o.nom || file.replace(/\.json$/, ""), themes: [...new Set(o.ordre || [])], notes: o.notes || {}, pending: o.pendents || [], shared: true };
      });
  }
}

/** Tria o treu una particel·la per al músic d'aquest aparell (només en aquest aparell, com a l'app Android). */
export async function setChosen(g, theme, part, chosen) {
  const map = await kv.get("triades:" + g.id, {});
  const mine = (map[theme] || []).filter((p) => !eq(p, part));
  if (chosen) mine.push(part);
  if (mine.length) map[theme] = mine;
  else delete map[theme];
  await kv.set("triades:" + g.id, map);
  dataCache.delete(g.id);
}

/** Desa una llista del grup (només l'administrador hi pot escriure). */
export async function saveGroupSetlist(g, s) {
  const o = { nom: s.name, ordre: [...new Set(s.themes)] };
  // Temes afegits que encara no s'han ordenat (van al final, sense número), com a l'Android.
  const pending = (s.pending || []).filter((t) => o.ordre.includes(t));
  if (pending.length) o.pendents = pending;
  const notes = Object.fromEntries(Object.entries(s.notes || {}).filter(([k, v]) => v && v.trim() && s.themes.includes(k)));
  if (Object.keys(notes).length) o.notes = notes;
  await writeJson(g, `${LLISTES}/${s.file}`, o);
  uploadPending(g).catch(() => {});
}

// ---------- Llistes privades (només en aquest navegador) ----------

export async function privateSetlists(g) {
  return kv.get("privades:" + g.id, []);
}

export async function savePrivateSetlists(g, list) {
  await kv.set("privades:" + g.id, list);
}

export { nowIso };

// =====================================================================
// Funcions de l'administrador (com ThemeActivity a Android). El servidor només les deixa fer a l'administrador.
// =====================================================================

async function addFolderLocal(g, rel) {
  const list = await kv.get("carpetes:" + g.id, []);
  if (!list.some((f) => eq(f, rel))) list.push(rel);
  await kv.set("carpetes:" + g.id, list);
  dataCache.delete(g.id);
}

/** Desa un JSON del grup i el puja de seguida. */
async function saveJson(g, rel, o) {
  await writeJson(g, rel, o);
  await uploadPending(g);
}

/** Crea un tema nou: carpetes GENERAL, PARTICEL·LES i ASSIGNACIONS i el fitxer Info. */
export async function createTheme(g, theme) {
  const cloud = await cloudOf(g);
  const dir = `${TEMES}/${theme}`;
  for (const d of [dir, `${dir}/${GENERAL}`, `${dir}/${PARTICELLES}`, `${dir}/${ASSIGNACIONS}`]) {
    await cloud.createFolder(d);
    await addFolderLocal(g, d);
  }
  await saveJson(g, `${dir}/Info.json`, { titol: theme, compositor: "", arranjador: "", genere: "", notes: "", tonalitat: "", veus: "", tempo: "", durada: "" });
}

export async function saveInfo(g, theme, info) {
  await saveJson(g, `${TEMES}/${theme}/Info.json`, {
    titol: info.title, compositor: info.composer, arranjador: info.arranger, genere: info.genre, notes: info.notes,
    tonalitat: info.key, veus: info.voices, tempo: info.tempo, durada: info.duration,
  });
}

export async function saveDirector(g, theme, text) {
  await saveJson(g, `${TEMES}/${theme}/Director.json`, { anotacions: text });
}

/** Puja un fitxer gran (partitura o àudio) i el deixa també en aquest aparell. */
async function uploadMedia(g, rel, blob) {
  const meta = await (await cloudOf(g)).upload(rel, blob);
  await files.put(g.id, rel.toLowerCase(), { display: rel, rev: meta.rev || "", blob, size: blob.size });
  dataCache.delete(g.id);
}

/** Nom de la versió següent: «Títol$VV.ext» (general) o «Títol$Instrument$VV.ext» (particel·la). */
export function nextFileName(data, theme, folder, instrument, ext) {
  if (folder === SHARED) {
    const prefix = `${TEMES}/${theme}/${SHARED}/`.toLowerCase();
    const nums = data.list.filter((f) => f.rel.startsWith(prefix)).map((f) => parseScore(SHARED, f.display.split("/").pop()).version);
    return `${safePart(theme)}$Diverses$${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, "0")}.${ext}`;
  }
  const voices = data.voices(theme, folder);
  const existing = voices.find((v) => folder === GENERAL || eq(v.name, instrument));
  const n = (existing ? Math.max(...existing.files.map((f) => f.version)) : 0) + 1;
  const title = safePart(theme);
  const num = String(n).padStart(2, "0");
  return folder === GENERAL ? `${title}$${num}.${ext}` : `${title}$${existing ? existing.name : safePart(instrument)}$${num}.${ext}`;
}

/** Afegeix una partitura (versió nova de la general o d'una particel·la). Torna la ruta. */
export async function addScore(g, theme, folder, instrument, blob, ext) {
  const data = await loadData(g);
  const rel = `${TEMES}/${theme}/${folder}/${nextFileName(data, theme, folder, instrument, ext)}`;
  await uploadMedia(g, rel, blob);
  return rel;
}

/** Afegeix un sol document per a diverses veus (claus «GENERAL/General», «PARTICEL·LES/Gralla 1») i l'enllaça a cada una. */
export async function addSharedScore(g, theme, voiceKeys, blob, ext) {
  const data = await loadData(g);
  const file = nextFileName(data, theme, SHARED, "", ext);
  const rel = `${TEMES}/${theme}/${SHARED}/${file}`;
  await uploadMedia(g, rel, blob);
  const o = (await loadData(g)).versionsJson(theme);
  const links = { ...(o.enllacos || {}) };
  for (const k of voiceKeys) links[k] = [...new Set([...(links[k] || []), `${SHARED}/${file}`])];
  o.enllacos = links;
  await saveJson(g, versionsRel(theme), o);
  return rel;
}

function versionsRel(theme) {
  return `${TEMES}/${theme}/${VERSIONS}`;
}

/** Marca una versió com a bona (Versions.json). */
export async function setGood(g, theme, voiceKey, rel) {
  const o = (await loadData(g)).versionsJson(theme);
  o.bones = o.bones || {};
  const inTheme = rel.substring(`${TEMES}/${theme}/`.length);
  o.bones[voiceKey] = inTheme.startsWith(SHARED + "/") ? inTheme : rel.split("/").pop();
  await saveJson(g, versionsRel(theme), o);
}

/** Nota d'una versió o d'un àudio (Versions.json). */
export async function setNote(g, theme, rel, text) {
  const o = (await loadData(g)).versionsJson(theme);
  const notes = { ...(o.notes || {}) };
  const k = rel.substring(`${TEMES}/${theme}/`.length);
  if (text.trim()) notes[k] = text.trim();
  else Reflect.deleteProperty(notes, k);
  o.notes = notes;
  await saveJson(g, versionsRel(theme), o);
}

/** Desa qui toca cada particel·la (ASSIGNACIONS/Director.json). */
export async function saveAssignments(g, theme, map) {
  const clean = Object.fromEntries(Object.entries(map).filter(([, v]) => v && v.length));
  await saveJson(g, `${TEMES}/${theme}/${ASSIGNACIONS}/Director.json`, { assignacions: clean });
}

/** Afegeix un àudio al tema amb el seu vincle ("" = tot el tema, «GENERAL/General», «PARTICEL·LES/Gralla 1» o una versió). */
export async function addAudio(g, theme, link, blob, ext, note = "", place = "") {
  const e = AUDIO_EXT.includes(ext) ? ext : "m4a";
  const data = await loadData(g);
  const n = Math.max(0, ...data.audios(theme).map((a) => audioNumber(a.rel))) + 1;
  const name = `Audio$${String(n).padStart(2, "0")}.${e}`;
  const dir = `${TEMES}/${theme}/${AUDIO}`;
  await (await cloudOf(g)).createFolder(dir).catch(() => {});
  await addFolderLocal(g, dir);
  await uploadMedia(g, `${dir}/${name}`, blob);
  const metaRel = `${dir}/${AUDIOS}`;
  const meta = data.json(metaRel) || {};
  meta[name] = { vincle: link, nota: note, data: nowIso(), lloc: place };
  await saveJson(g, metaRel, meta);
}

/**
 * Substitueix el fitxer d'un àudio ja desat (p. ex. retallat): mateix número i mateixes dades.
 * Si l'extensió canvia (.m4a → .wav), l'antic s'esborra del núvol.
 */
export async function replaceAudio(g, theme, a, blob, ext) {
  const old = a.rel.split("/").pop();
  const name = old.replace(/\.[^.]+$/, "") + "." + ext;
  const dir = `${TEMES}/${theme}/${AUDIO}`;
  await uploadMedia(g, `${dir}/${name}`, blob);
  if (name === old) return;
  const data = await loadData(g, true);
  const metaRel = `${dir}/${AUDIOS}`;
  const meta = data.json(metaRel) || {};
  meta[name] = meta[old] || { vincle: a.link, nota: a.note, data: a.date, lloc: a.place };
  delete meta[old];
  await saveJson(g, metaRel, meta);
  await (await cloudOf(g)).delete(a.rel);
  await files.del(g.id, a.rel.toLowerCase());
  dataCache.delete(g.id);
}

/**
 * Afegeix una multipista (pistes exportades de Reaper, un fitxer per pista) al tema:
 * AUDIO/Pistes$NN/<pista>.<ext> i, a Audios.json, l'entrada «Pistes$NN» amb l'ordre de les pistes.
 * tracks = [{name: «Gralla 1.mp3», blob}].
 */
export async function addMultitrack(g, theme, link, tracks, note = "", progress = () => {}, place = "") {
  const data = await loadData(g);
  const n = Math.max(0, ...data.audios(theme).map((a) => audioNumber(a.rel))) + 1;
  const folder = `${MULTI}${String(n).padStart(2, "0")}`;
  const dir = `${TEMES}/${theme}/${AUDIO}`;
  const cloud = await cloudOf(g);
  await cloud.createFolder(dir).catch(() => {});
  await addFolderLocal(g, dir);
  await cloud.createFolder(`${dir}/${folder}`).catch(() => {});
  await addFolderLocal(g, `${dir}/${folder}`);
  let i = 0;
  for (const t of tracks) {
    progress(`Pujant les pistes… (${++i}/${tracks.length})`);
    await uploadMedia(g, `${dir}/${folder}/${t.name}`, t.blob);
  }
  const metaRel = `${dir}/${AUDIOS}`;
  const meta = (await loadData(g, true)).json(metaRel) || {};
  meta[folder] = { vincle: link, nota: note, data: nowIso(), lloc: place, pistes: tracks.map((t) => t.name) };
  await saveJson(g, metaRel, meta);
}

/** Substitueix les pistes d'una multipista (p. ex. retallades). outs = [{rel antic, name nou, blob}]. */
export async function replaceTracks(g, theme, a, outs) {
  const cloud = await cloudOf(g);
  for (const o of outs) await uploadMedia(g, `${a.rel}/${o.name}`, o.blob);
  const dir = `${TEMES}/${theme}/${AUDIO}`;
  const metaRel = `${dir}/${AUDIOS}`;
  const meta = (await loadData(g, true)).json(metaRel) || {};
  const folder = a.rel.split("/").pop();
  meta[folder] = { ...(meta[folder] || { vincle: a.link, nota: a.note, data: a.date, lloc: a.place }), pistes: outs.map((o) => o.name) };
  await saveJson(g, metaRel, meta);
  for (const o of outs) {
    if (o.rel.split("/").pop() === o.name) continue;
    await cloud.delete(o.rel).catch(() => {});
    await files.del(g.id, o.rel.toLowerCase());
  }
  dataCache.delete(g.id);
}

/** Canvia el comentari, la data o el lloc d'un àudio o multipista (Audios.json). */
export async function updateAudio(g, theme, a, { nota, data: date, lloc }) {
  const metaRel = `${TEMES}/${theme}/${AUDIO}/${AUDIOS}`;
  const meta = (await loadData(g, true)).json(metaRel) || {};
  const key = a.rel.split("/").pop();
  meta[key] = { ...(meta[key] || { vincle: a.link }), nota, data: date, lloc };
  if (a.multi && !meta[key].pistes) meta[key].pistes = a.tracks.map((t) => t.split("/").pop());
  await saveJson(g, metaRel, meta);
}

/** Crea una llista del grup (LLISTES/Repertori NN.json). Torna el nom del fitxer. */
export async function createGroupSetlist(g, name) {
  const used = new Set((await loadData(g)).setlists().map((s) => s.file));
  let n = 1;
  while (used.has(`Repertori ${String(n).padStart(2, "0")}.json`)) n++;
  const file = `Repertori ${String(n).padStart(2, "0")}.json`;
  await saveGroupSetlist(g, { file, name, themes: [], notes: {} });
  return file;
}

// =====================================================================
// Anotacions dibuixades (mateix format i mateixes rutes que l'app Android)
// =====================================================================

/**
 * On es desen les anotacions d'una partitura: les de la general són del grup (només l'administrador hi escriu);
 * les de les particel·les són personals i es comparteixen entre els aparells de la mateixa persona.
 */
export function annotationPath(g, rel) {
  const p = rel.split("/").filter(Boolean);
  if (p.length === 4 && "/" + p[0] === TEMES && p[2] === GENERAL) {
    return { path: `${TEMES}/${p[1]}/_anotacions/${p[3]}.json`, shared: true, writable: isAdmin(g) };
  }
  return { path: `/_personal/${safePart(g.me)}/anotacions${rel}.json`, shared: false, writable: true };
}

export async function loadAnnotations(g, path) {
  return (await loadData(g)).json(path);
}

/** Desa les anotacions i les puja (si no hi ha connexió, queden pendents per a la propera sincronització). */
export async function saveAnnotations(g, path, o) {
  await writeJson(g, path, o);
  await uploadPending(g);
}
