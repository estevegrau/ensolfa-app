// Criptografia compatible amb l'app Android (Crypto.kt), feta amb la WebCrypto del navegador.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(bytes) {
  let s = "";
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64(text) {
  let t = text.trim().replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  while (t.length % 4) t += "=";
  const s = atob(t);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------- Clau del grup i codi d'invitació (InviteCrypto / InviteCode) ----------

export const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ITERATIONS = 150000;

export class WrongKeyError extends Error {
  constructor() {
    super("La clau del grup no és correcta.");
  }
}

export class InviteError extends Error {}

export function normalizeKey(key) {
  return [...key.toUpperCase()].filter((c) => ALPHABET.includes(c)).join("");
}

export const isValidKey = (key) => normalizeKey(key).length === 8;

async function deriveKey(key, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(normalizeKey(key)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt", "encrypt"],
  );
}

export async function decryptInvite(blob, key) {
  if (blob.length < 16 + 12 + 16) throw new WrongKeyError();
  const salt = blob.slice(0, 16);
  const iv = blob.slice(16, 28);
  try {
    const k = await deriveKey(key, salt);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, k, blob.slice(28)));
  } catch (e) {
    throw new WrongKeyError();
  }
}

/** Només per a proves: xifra igual que l'app Android. */
export async function encryptInvite(plain, key) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await deriveKey(key, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, plain));
  const out = new Uint8Array(28 + ct.length);
  out.set(salt, 0);
  out.set(iv, 16);
  out.set(ct, 28);
  return out;
}

export const PREFIX_V1 = "ENSOLFA1:";
export const PREFIX_V2 = "ENSOLFA2:";

export const needsKey = (text) => text.includes(PREFIX_V2);
export const looksLikeInvite = (text) => text.includes(PREFIX_V2) || text.includes(PREFIX_V1);

/** Retorna { conn, root, groupName, forName }. */
export async function decodeInvite(text, groupKey = "") {
  const v2 = text.indexOf(PREFIX_V2);
  const v1 = text.indexOf(PREFIX_V1);
  if (v2 < 0 && v1 < 0) throw new InviteError("Aquest text no és un codi d'invitació d'EnSolFa.");
  const prefix = v2 >= 0 ? PREFIX_V2 : PREFIX_V1;
  const start = (v2 >= 0 ? v2 : v1) + prefix.length;
  const body = (text.substring(start).trim().match(/^[A-Za-z0-9_-]*/) || [""])[0];
  let bytes;
  try {
    bytes = unb64(body);
  } catch (e) {
    throw new InviteError("El codi d'invitació està incomplet o malmès. Copia'l sencer.");
  }
  const json = prefix === PREFIX_V2 ? await decryptInvite(bytes, groupKey) : bytes;
  try {
    const o = JSON.parse(dec.decode(json));
    if (!o.c || typeof o.r !== "string") throw new Error();
    return { conn: o.c, root: o.r, groupName: o.n || "", forName: o.p || "" };
  } catch (e) {
    throw new InviteError("El codi d'invitació està incomplet o malmès. Copia'l sencer.");
  }
}

// ---------- Signatura de _grup.json (ConfigSignature / AdminTrust) ----------

const payload = (id, capAccount, capName, adminKey) =>
  enc.encode(["ensolfa-grup-v1", id, capAccount, capName, adminKey].join("\n"));

const cession = (id, newKey) => enc.encode(["ensolfa-cessio-v1", id, newKey].join("\n"));

/** Java signa en format DER; la WebCrypto vol r||s (32 + 32 bytes). */
export function derToRaw(der) {
  if (der.length === 64) return der;
  let i = 0;
  if (der[i++] !== 0x30) throw new Error("DER");
  let len = der[i++];
  if (len & 0x80) i += len & 0x7f;
  const readInt = () => {
    if (der[i++] !== 0x02) throw new Error("DER");
    const l = der[i++];
    let v = der.slice(i, i + l);
    i += l;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) throw new Error("DER");
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = readInt();
  const s = readInt();
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

export async function verify(publicKey, data, signature) {
  try {
    const key = await crypto.subtle.importKey("spki", unb64(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(unb64(signature)), data);
  } catch (e) {
    return false;
  }
}

/** Dades de _grup.json que decideixen qui és l'administrador. */
export function configFromJson(o) {
  const sig = o.signatura || {};
  const cap = o.cap || {};
  return {
    id: o.id,
    name: o.nom || "",
    capAccount: cap.compte || "",
    capName: cap.nom || "",
    mode: o.mode || "compte",
    adminKey: sig.clauAdmin || "",
    signature: sig.signatura || "",
    previousKey: sig.clauAnterior || "",
    cessionSignature: sig.signaturaCessio || "",
  };
}

/** Port d'AdminTrust.verdict: "accepted", "legacy" o "rejected". pinned: clau que aquest navegador ja coneixia. */
export async function adminVerdict(c, pinned) {
  const signed = c.signature && c.adminKey;
  if (!signed) return pinned ? "rejected" : "legacy";
  const data = payload(c.id, c.capAccount, c.capName, c.adminKey);
  const byAdmin = await verify(c.adminKey, data, c.signature);
  const isCession = !!c.previousKey && (await verify(c.previousKey, cession(c.id, c.adminKey), c.cessionSignature));
  const byPrevious = isCession && (await verify(c.previousKey, data, c.signature));
  if (!byAdmin && !byPrevious) return "rejected";
  if (!pinned) return "accepted";
  if (c.adminKey === pinned && byAdmin) return "accepted";
  if (c.previousKey === pinned && isCession) return "accepted";
  return "rejected";
}

// ---------- Clau pròpia d'aquest navegador (clauPublica de Dades.json) ----------

/** Parell de claus ECDSA P-256: la privada no es pot exportar; la pública va a la fitxa del músic. */
export async function newSigningKeyPair() {
  return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
}

export async function exportPublicKey(pair) {
  return b64(await crypto.subtle.exportKey("spki", pair.publicKey));
}

// ---------- Administrador: signar _grup.json, clau del grup i codis d'invitació ----------

/** La WebCrypto signa en format r||s; Java (l'app Android) vol DER. */
export function rawToDer(raw) {
  const int = (b) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0] & 0x80) v = Uint8Array.of(0, ...v);
    return Uint8Array.of(0x02, v.length, ...v);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32, 64));
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
}

export async function sign(privateKey, data) {
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, data));
  return b64(rawToDer(raw));
}

export const configPayload = payload;

/** Clau del grup nova, en format «ABCD-EFGH». */
export function newGroupKey() {
  const out = [];
  const rnd = crypto.getRandomValues(new Uint32Array(8));
  for (const n of rnd) out.push(ALPHABET[n % ALPHABET.length]);
  return out.slice(0, 4).join("") + "-" + out.slice(4).join("");
}

/** Codi ENSOLFA2 (igual que InviteCode.encode). */
export async function encodeInvite(conn, root, groupName, forName, groupKey) {
  const o = { c: conn, r: root, n: groupName };
  if (forName) o.p = forName;
  return PREFIX_V2 + b64(await encryptInvite(enc.encode(JSON.stringify(o)), groupKey));
}

// ---------- Contrasenya de l'usuari (PasswordHash) ----------

const PW_ITERATIONS = 120000;

async function pbkdf2(password, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PW_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PW_ITERATIONS))}`;
}

export async function verifyPassword(password, stored) {
  const p = (stored || "").split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2") return false;
  const a = await pbkdf2(password, unb64(p[2]), parseInt(p[1], 10));
  const b = unb64(p[3]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
