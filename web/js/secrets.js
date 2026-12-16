// Claus d'accés (Dropbox) xifrades amb una clau AES que crea el navegador i que no es pot exportar:
// el codi de la pàgina la pot fer servir, però ningú no la pot llegir ni copiar. Si algú copia les
// dades del navegador a un altre aparell, el que s'hi copia no es pot desxifrar.

import { kv } from "./db.js";
import { b64, unb64, newSigningKeyPair, exportPublicKey } from "./crypto.js";

const PREFIX = "w1:";
let keyPromise = null;

function key() {
  if (!keyPromise) {
    keyPromise = (async () => {
      let k = await kv.get("clauLocal");
      if (!k) {
        k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await kv.set("clauLocal", k);
      }
      return k;
    })();
  }
  return keyPromise;
}

export async function seal(plain) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(plain)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return PREFIX + b64(out);
}

/** null si no es pot desxifrar (p. ex. dades copiades d'un altre navegador). */
export async function open(stored) {
  if (!stored || !stored.startsWith(PREFIX)) return null;
  try {
    const blob = unb64(stored.slice(PREFIX.length));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(0, 12) }, await key(), blob.slice(12));
    return new TextDecoder().decode(pt);
  } catch (e) {
    return null;
  }
}

/** Parell de claus de signatura d'aquest navegador (la privada no es pot exportar). */
export async function signingKeys() {
  let pair = await kv.get("clauSignatura");
  if (!pair) {
    pair = await newSigningKeyPair();
    await kv.set("clauSignatura", pair);
  }
  return pair;
}

/** Clau pública d'aquest navegador (per a la fitxa del músic, com AdminKeys.publicKey a Android). */
export async function publicKey() {
  return exportPublicKey(await signingKeys());
}

/** Identificador d'aquest navegador: fa de compte en els grups amb codi d'invitació. */
export async function installId() {
  let id = await kv.get("installId");
  if (!id) {
    id = "web-" + crypto.randomUUID();
    await kv.set("installId", id);
  }
  return id;
}
