// Novetats del grup (equivalent a News.kt de l'app Android).
// El servidor apunta cada canvi que es fa al núvol del grup; aquí es tradueix a frases entenedores.

const last = (p) => p.split("/").pop();

/** Versió «$NN» d'un nom de fitxer (Títol$Gralla 1$03.pdf → 03). */
function version(file) {
  const v = file.replace(/\.[^.]+$/, "").split("$");
  const n = v.length > 1 ? v[v.length - 1] : "";
  return /^\d+$/.test(n) ? n : null;
}

/**
 * Tradueix un canvi {accio, ruta, ruta_nova, quan, qui}; null si no interessa als músics.
 * Torna {where, what, who, time, theme, setlist}: theme és la carpeta del tema per obrir-lo.
 */
export function describe(data, c) {
  const p = c.ruta.split("/").filter(Boolean);
  if (!p.length) return null;
  const esborra = c.accio === "esborra";
  const mou = c.accio === "mou";
  const item = (where, what, theme = "", setlist = "") => ({ where, what, who: c.qui || "", time: c.quan, theme, setlist });
  const shown = (t) => (data.shown ? data.shown(t) : t);

  if (p[0] === "REPERTORI" || p[0] === "TEMES") {
    if (p.length < 2) return null;
    const folder = p[1];
    const name = mou && p.length === 2 ? folder : shown(folder);
    if (p.length === 2) {
      if (c.accio === "carpeta") return item(name, "Tema nou al repertori", folder);
      if (esborra) return item(name, "Tema esborrat del repertori");
      if (mou) {
        const nou = (c.ruta_nova || "").split("/").filter(Boolean)[1] || "";
        return item(name, "Tema reanomenat: " + shown(nou), nou);
      }
      return null;
    }
    if (c.accio === "carpeta") return null;
    const file = last(c.ruta);
    const v = version(file) ? ` (versió ${version(file)})` : "";
    let what;
    switch (p[2]) {
      case "Info.json": what = "Fitxa del tema actualitzada"; break;
      case "Diari.json": what = "Diari del tema actualitzat"; break;
      case "Versions.json": what = "Versió bona o notes de les partitures"; break;
      case "Audios.json": what = "Dades dels àudios actualitzades"; break;
      case "GENERAL": what = (esborra ? "Partitura general esborrada" : "Partitura general nova") + v; break;
      case "PARTICEL·LES": {
        const parts = file.replace(/\.[^.]+$/, "").split("$");
        const inst = parts.length >= 3 ? parts[1] : file;
        what = (esborra ? "Particel·la esborrada: " : "Particel·la nova: ") + inst + v;
        break;
      }
      case "AUDIO": what = esborra ? "Àudio esborrat" : "Àudio nou o retallat"; break;
      case "ASSIGNACIONS":
        if (file !== "Director.json") return null;
        what = "Assignació de particel·les actualitzada";
        break;
      case "_anotacions": what = "Anotacions de la partitura general"; break;
      default: return null;
    }
    return item(name, what, folder);
  }
  if (p[0] === "LLISTES" || p[0] === "REPERTORIS") {
    if (p.length < 2 || c.accio === "carpeta") return null;
    const file = p[1];
    const s = (data.setlists ? data.setlists() : []).find((x) => x.file === file);
    const where = `Llista «${s ? s.name : file.replace(/\.json$/, "")}»`;
    if (esborra) return item(where, "Llista esborrada");
    if (mou) return item(where, "Llista reanomenada", "", last(c.ruta_nova || ""));
    return item(where, "Llista nova o modificada", "", file);
  }
  if (p[0] === "CALENDARI") return c.accio === "carpeta" ? null : item("Calendari", "Actes nous o modificats");
  if (p[0] === "_grup.json") return item("Grup", "Configuració del grup actualitzada");
  if (p[0] === "_whatsapp.json") return item("Grup", "Grup de WhatsApp associat");
  return null;
}

/** Tradueix i treu repetits: de la mateixa cosa al mateix lloc només en queda la més recent. */
export function items(data, canvis) {
  const seen = new Set();
  return [...canvis]
    .sort((a, b) => b.quan - a.quan)
    .map((c) => describe(data, c))
    .filter((it) => it && !seen.has(it.where + "\0" + it.what) && seen.add(it.where + "\0" + it.what));
}

const pad = (n) => String(n).padStart(2, "0");
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** «avui 21:40», «ahir 18:02», «2/12 20:15» o «2/12/2025». */
export function whenText(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const t = `${d.getHours()}:${pad(d.getMinutes())}`;
  if (sameDay(d, today)) return "avui " + t;
  if (sameDay(d, yesterday)) return "ahir " + t;
  if (d.getFullYear() === today.getFullYear()) return `${d.getDate()}/${d.getMonth() + 1} ${t}`;
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

export function dayText(ms) {
  const w = whenText(ms);
  if (w.startsWith("avui")) return "Avui";
  if (w.startsWith("ahir")) return "Ahir";
  const s = new Date(ms).toLocaleDateString("ca", { weekday: "long", day: "numeric", month: "numeric", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Resum de la connexió d'un aparell per a l'administrador: «avui 21:40 · Android 00.01 (125)». */
export function deviceText(d, ownBuild = 0) {
  const platform = d.plataforma === "android" ? "Android" : d.plataforma === "web" ? "web" : "";
  const version = !d.versio ? "versió desconeguda" : platform === "web" ? d.versio : `${platform} ${d.versio}`.trim();
  const old = ownBuild && d.compilacio && d.compilacio < ownBuild ? " ⚠ antiga" : "";
  return [whenText(d.darrer_us), version + old].filter(Boolean).join(" · ");
}
