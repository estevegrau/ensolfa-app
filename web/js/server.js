// Client del servidor segur d'EnSolFa (equivalent a Servidor.kt de l'app Android).
//
// El navegador no té cap accés al Dropbox de l'administrador: té una clau de dispositiu que només serveix
// per parlar amb el servidor. La connexió d'un grup és:
//   {servei: "servidor", url, dispositiu, clau, persona, carpeta, nomPersona, rol, grup, nomGrup}
// Les rutes són sempre relatives al grup («/REPERTORI/…»): el servidor hi posa davant la carpeta del grup.
// Les partitures i els àudios no passen pel servidor: es baixen amb un enllaç temporal del núvol.

/** La publicació automàtica hi posa el valor de servidorUrl de lector-partitures/gradle.properties. */
export const SERVER_URL = "https://ensolfa.estevegraucreus.workers.dev";

/** Versió de la web; la publicació automàtica hi posa «00.01 web · <compilació>». */
export const VERSIO_APP = "01.00 web · 151";
export const COMPILACIO = parseInt(VERSIO_APP.split("·")[1] || "0", 10) || 0;

/** Versió que s'envia al servidor perquè l'administrador sàpiga què fa servir cada músic. */
const withApp = (o) => ({ ...o, versio: VERSIO_APP, compilacio: COMPILACIO || undefined, plataforma: "web" });

export class CloudError extends Error {
  constructor(msg, code = 0, body = "") {
    super(msg);
    this.code = code;
    this.body = body;
  }
}

const NO_NET = "No es pot connectar amb el servidor d'EnSolFa. Comprova la connexió a internet.";

async function send(url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw new CloudError(NO_NET, 0);
  }
}

async function fail(res) {
  const body = await res.text().catch(() => "");
  let msg = `Error del servidor (${res.status}).`;
  try {
    msg = JSON.parse(body).missatge || msg;
  } catch (e) {}
  return new CloudError(msg, res.status, body);
}

/** Crida JSON al servidor. Torna {json, status}. */
export async function call(base, method, path, body = null, session = null) {
  const headers = {};
  if (session) headers.Authorization = "Bearer " + session;
  if (body != null) headers["Content-Type"] = "application/json; charset=utf-8";
  const res = await send(base.replace(/\/+$/, "") + path, { method, headers, body: body != null ? JSON.stringify(body) : undefined });
  if (!res.ok) throw await fail(res);
  const text = await res.text();
  return { json: text ? JSON.parse(text) : {}, status: res.status };
}

// ---------- Codis d'invitació ----------

const CODE = /ENSOLFA[-\s]?([A-Z2-9]{4})[-\s]?([A-Z2-9]{4})[-\s]?([A-Z2-9]{4})/i;

/** Busca un codi d'invitació (ENSOLFA-XXXX-XXXX-XXXX) dins un text, un enllaç o un QR. */
export function findCode(text) {
  const m = CODE.exec(String(text || ""));
  return m ? `ENSOLFA-${m[1]}-${m[2]}-${m[3]}`.toUpperCase() : null;
}

export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "iPad (web)";
  if (/iPhone/.test(ua)) return "iPhone (web)";
  if (/Android/.test(ua)) return "Android (web)";
  return "Navegador";
}

function connFrom(base, r) {
  const p = r.persona;
  const d = r.dispositiu;
  const g = r.grup;
  return {
    servei: "servidor",
    url: base,
    dispositiu: d.id,
    clau: d.clau,
    persona: p.id,
    carpeta: p.carpeta,
    nomPersona: p.nom || "",
    rol: p.rol || "music",
    grup: g.id,
    nomGrup: g.nom || "",
  };
}

/** S'uneix a un grup amb una invitació. Torna la connexió del grup. */
export async function join(code, name, phone) {
  const { json } = await call(SERVER_URL, "POST", "/v1/unir", withApp({ codi: code, nom: name, telefon: phone, nom_dispositiu: deviceName() }));
  return connFrom(SERVER_URL, json);
}

// ---------- Crear un grup: l'administrador autoritza Dropbox al servidor ----------

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Torna {estat, url, verificador}: url és la pàgina de Dropbox on l'administrador autoritza el servidor. */
export async function startGroup(groupName, adminName, phone) {
  const verificador = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador))));
  const { json } = await call(SERVER_URL, "POST", "/v1/grups/inici", {
    nom_grup: groupName,
    nom_admin: adminName,
    carpeta_admin: adminName,
    carpeta: "/" + groupName,
    migra: false,
    telefon: phone,
    hash_verificador: hash,
  });
  return { estat: json.estat, url: json.url, verificador };
}

/** Connexió de l'administrador quan ja ha autoritzat Dropbox, o null si encara no consta. */
export async function collect(a) {
  const { json, status } = await call(
    SERVER_URL,
    "POST",
    "/v1/grups/recull",
    withApp({ estat: a.estat, verificador: a.verificador, nom_dispositiu: deviceName() }),
  );
  return status === 202 ? null : connFrom(SERVER_URL, json);
}

// ---------- Accés als fitxers del grup ----------

/** Implementació del núvol d'un grup a través del servidor. onRole(rol) avisa si el rol canvia. */
export class ServerCloud {
  constructor(conn, onRole = () => {}) {
    this.conn = conn;
    this.base = conn.url || SERVER_URL;
    this.onRole = onRole;
    this.token = null;
    this.exp = 0;
  }

  /** Sessió de 15 minuts. Llança CloudError 410 si han donat de baixa aquest dispositiu o la persona. */
  async session(force = false) {
    if (!force && this.token && Date.now() < this.exp) return this.token;
    const { json } = await call(this.base, "POST", "/v1/sessio", withApp({ dispositiu: this.conn.dispositiu, clau: this.conn.clau }));
    this.token = json.sessio;
    this.exp = Date.now() + ((json.caduca_segons || 900) - 60) * 1000;
    if (json.persona?.rol) await this.onRole(json.persona.rol, json);
    return this.token;
  }

  /** Crida amb sessió; si ha caducat abans d'hora, la renova un cop. */
  async authed(method, path, body = null) {
    try {
      return (await call(this.base, method, path, body, await this.session())).json;
    } catch (e) {
      if (e.code !== 401) throw e;
      return (await call(this.base, method, path, body, await this.session(true))).json;
    }
  }

  /** Tots els fitxers i carpetes del grup que aquesta persona pot llegir. */
  async listAll() {
    const out = [];
    let cursor = "";
    for (;;) {
      const r = await this.authed("POST", "/v1/fitxers/llista", cursor ? { cursor } : {});
      for (const e of r.entrades || []) {
        if (e.tipus === "fitxer") out.push({ lower: e.ruta.toLowerCase(), display: e.ruta, rev: e.rev || "", size: e.mida || 0, folder: false });
        else if (e.tipus === "carpeta") out.push({ lower: e.ruta.toLowerCase(), display: e.ruta, rev: "", folder: true });
      }
      if (!r.mes) break;
      cursor = r.cursor;
    }
    return out;
  }

  /** Enllaç temporal (4 hores) per baixar un fitxer directament del núvol. */
  async link(rel) {
    return (await this.authed("POST", "/v1/fitxers/baixa", { ruta: rel })).url;
  }

  async download(rel) {
    const res = await send(await this.link(rel));
    if (!res.ok) throw new CloudError(`No s'ha pogut baixar el fitxer (${res.status}).`, res.status);
    return res.blob();
  }

  /** Escriu un fitxer petit (JSON) al grup. */
  async write(rel, text) {
    const doIt = async (token) =>
      send(this.base.replace(/\/+$/, "") + "/v1/fitxers/escriu?ruta=" + encodeURIComponent(rel), {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream" },
        body: text instanceof Blob ? text : new Blob([text], { type: "application/octet-stream" }),
      });
    let res = await doIt(await this.session());
    if (res.status === 401) res = await doIt(await this.session(true));
    if (!res.ok) throw await fail(res);
    return res.json();
  }

  /**
   * Puja un fitxer qualsevol (Blob). Els petits passen pel servidor; els grans (partitures, àudios) van
   * directament al núvol amb un enllaç temporal de pujada.
   */
  async upload(rel, blob) {
    if (blob.size <= 1_500_000) return this.write(rel, blob);
    const link = await this.authed("POST", "/v1/fitxers/puja", { ruta: rel });
    let res;
    try {
      res = await send(link.url, {
        method: link.metode || "POST",
        headers: link.capcaleres || { "Content-Type": "application/octet-stream" },
        body: blob,
      });
    } catch (e) {
      // Si el navegador no pot parlar directament amb el núvol, els fitxers de fins a 2 MB passen pel servidor.
      if (blob.size <= 2_000_000) return this.write(rel, blob);
      throw new CloudError("No s'ha pogut pujar el fitxer directament al núvol. Prova-ho amb un fitxer més petit (màx. 2 MB) o des de l'app Android.", 0);
    }
    if (!res.ok) throw new CloudError(`El núvol no ha acceptat el fitxer (${res.status}).`, res.status);
    return { ruta: rel, rev: "" };
  }

  async delete(rel) {
    try {
      await this.authed("POST", "/v1/fitxers/esborra", { ruta: rel });
    } catch (e) {
      if (e.code !== 404) throw e;
    }
  }

  async createFolder(rel) {
    await this.authed("POST", "/v1/fitxers/carpeta", { ruta: rel });
  }

  /** Canvis dels altres al grup des de desDe (0 = des de la darrera vegada que es van mirar). */
  async news(desDe = 0) {
    return this.authed("GET", "/v1/canvis" + (desDe ? "?des_de=" + desDe : ""));
  }

  async markNewsSeen(fins) {
    return this.authed("POST", "/v1/canvis/vistos", { fins });
  }

  /** Persones i aparells del grup, amb la darrera connexió i la versió de l'app (només l'administrador). */
  async people() {
    return (await this.authed("GET", "/v1/admin/persones")).persones || [];
  }

  /** Invitació d'un sol ús per a un músic nou (només l'administrador). Torna {codi, caduca}. */
  async invite() {
    return this.authed("POST", "/v1/admin/invitacions", {});
  }
}
