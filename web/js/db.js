// Magatzem local del navegador (IndexedDB): preferències, grups i fitxers dels grups.
// Els fitxers es desen amb la clau «idGrup|ruta» i la revisió de Dropbox, per baixar només el que canvia.

const NAME = "ensolfa";
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("kv");
        const files = db.createObjectStore("files", { keyPath: "key" });
        files.createIndex("gid", "gid");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function done(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = "readonly") {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const kv = {
  async get(key, def = undefined) {
    const v = await done((await store("kv")).get(key));
    return v === undefined ? def : v;
  },
  async set(key, value) {
    await done((await store("kv", "readwrite")).put(value, key));
  },
  async del(key) {
    await done((await store("kv", "readwrite")).delete(key));
  },
};

export const files = {
  key: (gid, rel) => gid + "|" + rel,
  async get(gid, rel) {
    return done((await store("files")).get(files.key(gid, rel)));
  },
  /** rel: ruta en minúscules (clau). rec: { display, rev, text?, blob?, size? } */
  async put(gid, rel, rec) {
    await done((await store("files", "readwrite")).put({ ...rec, key: files.key(gid, rel), gid, rel }));
  },
  async del(gid, rel) {
    await done((await store("files", "readwrite")).delete(files.key(gid, rel)));
  },
  /** Tots els fitxers d'un grup (sense el contingut dels PDF, per no omplir la memòria). */
  async list(gid) {
    const s = await store("files");
    return new Promise((resolve, reject) => {
      const out = [];
      const req = s.index("gid").openCursor(IDBKeyRange.only(gid));
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        const v = c.value;
        out.push({ rel: v.rel, display: v.display || v.rel, rev: v.rev, hasData: v.blob != null || v.text != null, size: v.size || 0, text: v.text });
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  },
  async clearGroup(gid) {
    const s = await store("files", "readwrite");
    return new Promise((resolve, reject) => {
      const req = s.index("gid").openCursor(IDBKeyRange.only(gid));
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve();
        c.delete();
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  },
};
