// Visor de partitures a pantalla completa (PDF amb pdf.js, o imatge).
// Passar pàgina: tocar a la dreta / esquerra, lliscar, o les tecles d'un pedal Bluetooth (fletxes, AvPàg, espai).

import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";
import { kv } from "./db.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
const FONTS = new URL("../vendor/pdfjs/standard_fonts/", import.meta.url).href;
const MAX_PIXELS = 12_000_000; // límit de memòria de Safari per llenç

// Eines de dibuix, iguals que les de l'app Android (color ARGB i gruix relatiu a l'amplada de la pàgina).
const TOOLS = [
  { id: "vermell", label: "Vermell", c: "#FFE53935", w: 0.004 },
  { id: "blau", label: "Blau", c: "#FF1E88E5", w: 0.004 },
  { id: "llapis", label: "Llapis", c: "#99505050", w: 0.0025 },
  { id: "goma", label: "Goma" },
];

/** «#AARRGGBB» (format de l'Android) → color CSS. */
function cssColor(c) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{6})$/i.exec(c || "");
  if (!m) return c || "#000";
  const n = parseInt(m[2], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${(parseInt(m[1], 16) / 255).toFixed(3)})`;
}

let current = null;

/**
 * items: [{ title, subtitle, load: async () => Blob, name }]; index: element inicial.
 * onClose: es crida en tancar.
 */
export async function openViewer(items, index = 0, onClose = () => {}) {
  if (current) current.close();
  current = new Viewer(items, index, onClose);
  await current.start();
}

class Viewer {
  constructor(items, index, onClose) {
    this.items = items;
    this.index = index;
    this.onClose = onClose;
    this.page = 1;
    this.pages = 1;
    this.doc = null;
    this.img = null;
    this.cache = new Map();
    this.wakeLock = null;
    this.build();
  }

  build() {
    const el = document.createElement("div");
    el.className = "visor";
    el.innerHTML = `
      <div class="visor-fulls"></div>
      <div class="visor-avis"></div>
      <div class="visor-barra">
        <button class="vb tanca" aria-label="Tanca">✕</button>
        <div class="vb-titol"><b></b><span></span></div>
        <button class="vb ant-tema" aria-label="Tema anterior">⏮</button>
        <span class="vb-pag"></span>
        <button class="vb seg-tema" aria-label="Tema següent">⏭</button>
        <button class="vb audio" aria-label="Escolta l'àudio">🔊</button>
        <button class="vb anota" aria-label="Escriu sobre la partitura">✎</button>
        <button class="vb dues" aria-label="Una o dues pàgines">▯▯</button>
      </div>
      <div class="visor-eines">
        ${TOOLS.map((t) => `<button class="ve" data-eina="${t.id}" style="${t.c ? `color:${cssColor(t.c)}` : ""}">${t.id === "goma" ? "⌫ " : "● "}${t.label}</button>`).join("")}
        <button class="ve desfes" aria-label="Desfés">↶ Desfés</button>
        <button class="ve fet">✓ Fet</button>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.sheets = el.querySelector(".visor-fulls");
    this.bar = el.querySelector(".visor-barra");
    this.notice = el.querySelector(".visor-avis");
    el.querySelector(".tanca").onclick = (e) => {
      e.stopPropagation();
      this.close();
    };
    el.querySelector(".ant-tema").onclick = (e) => {
      e.stopPropagation();
      this.goItem(this.index - 1, 1);
    };
    el.querySelector(".seg-tema").onclick = (e) => {
      e.stopPropagation();
      this.goItem(this.index + 1, 1);
    };
    el.querySelector(".audio").onclick = (e) => {
      e.stopPropagation();
      const it = this.items[this.index];
      if (it.audio) it.audio();
    };
    el.querySelector(".dues").onclick = async (e) => {
      e.stopPropagation();
      this.twoUp = !this.twoUp;
      await kv.set("duesPagines", this.twoUp);
      this.render();
    };
    this.bar.addEventListener("pointerup", (e) => e.stopPropagation());
    this.tools = el.querySelector(".visor-eines");
    for (const ev of ["pointerdown", "pointermove", "pointerup"]) this.tools.addEventListener(ev, (e) => e.stopPropagation());
    el.querySelector(".anota").onclick = (e) => {
      e.stopPropagation();
      this.startDrawing();
    };
    this.tools.querySelectorAll("[data-eina]").forEach((b) => {
      b.onclick = () => this.setTool(b.dataset.eina);
    });
    this.tools.querySelector(".desfes").onclick = () => this.undo();
    this.tools.querySelector(".fet").onclick = () => this.stopDrawing();
    this.tool = "vermell";
    this.edits = [];

    // Tocs i lliscaments.
    let start = null;
    el.addEventListener("pointerdown", (e) => {
      if (this.drawDown(e)) return;
      start = { x: e.clientX, y: e.clientY, t: Date.now(), off: this.offset };
    });
    // Apaïsat: la pàgina ocupa tota l'amplada i es pot arrossegar amunt i avall.
    el.addEventListener("pointermove", (e) => {
      if (this.drawMove(e)) return;
      if (!start || !this.wide) return;
      const dy = e.clientY - start.y;
      if (Math.abs(dy) > 15 && Math.abs(dy) > Math.abs(e.clientX - start.x)) {
        start.dragged = true;
        this.scrollTo(start.off - dy);
      }
    });
    el.addEventListener("pointercancel", () => {
      this.stroke = null;
      start = null;
    });
    el.addEventListener("pointerup", (e) => {
      if (this.drawUp(e)) return;
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      const dragged = start.dragged;
      start = null;
      if (dragged) return;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) return dx < 0 ? this.next() : this.prev();
      if (Math.abs(dx) > 15 || Math.abs(dy) > 15) return;
      if (this.drawing) return; // amb el llapis, els tocs amb el dit no passen pàgina
      const w = el.clientWidth;
      if (e.clientX < w * 0.33) this.prev();
      else if (e.clientX > w * 0.67) this.next();
      else this.toggleBar();
    });
    this.onKey = (e) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) {
        e.preventDefault();
        this.next();
      } else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) {
        e.preventDefault();
        this.prev();
      } else if (e.key === "Escape") this.close();
    };
    document.addEventListener("keydown", this.onKey);
    this.onResize = () => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => this.render(), 150);
    };
    window.addEventListener("resize", this.onResize);
    // A l'iPad, en girar-lo, la mida definitiva arriba una mica més tard: es torna a dibuixar.
    this.onRotate = () => [100, 400, 900].forEach((ms) => setTimeout(() => this.render(), ms));
    window.addEventListener("orientationchange", this.onRotate);
    this.onVisible = () => {
      if (document.visibilityState === "visible") this.keepAwake();
    };
    document.addEventListener("visibilitychange", this.onVisible);
  }

  async start() {
    this.twoUp = await kv.get("duesPagines", false);
    this.keepAwake();
    await this.goItem(this.index, 1);
    this.showBar(2500);
  }

  async keepAwake() {
    try {
      if ("wakeLock" in navigator) this.wakeLock = await navigator.wakeLock.request("screen");
    } catch (e) {}
  }

  toggleBar() {
    if (this.bar.classList.contains("visible")) this.bar.classList.remove("visible");
    else this.showBar(0);
  }

  showBar(autoHideMs) {
    this.bar.classList.add("visible");
    clearTimeout(this.barTimer);
    if (autoHideMs) this.barTimer = setTimeout(() => this.bar.classList.remove("visible"), autoHideMs);
  }

  say(text) {
    this.notice.textContent = text;
    this.notice.classList.add("visible");
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.notice.classList.remove("visible"), 1800);
  }

  /** Dues pàgines només amb la pantalla apaïsada. */
  get perView() {
    return this.twoUp && this.el.clientWidth > this.el.clientHeight && this.doc ? 2 : 1;
  }

  async goItem(i, page) {
    if (i < 0 || i >= this.items.length) return;
    await this.saveAnnotations();
    if (this.drawing) this.stopDrawing(false);
    const item = this.items[i];
    this.index = i;
    this.cache.clear();
    if (this.doc) this.doc.destroy();
    this.doc = null;
    if (this.img) URL.revokeObjectURL(this.img.src);
    this.img = null;
    this.sheets.innerHTML = `<div class="visor-carrega">Obrint ${escapeHtml(item.title)}…</div>`;
    this.el.querySelector(".vb-titol b").textContent = item.title;
    this.el.querySelector(".vb-titol span").textContent = item.subtitle || "";
    this.el.querySelector(".ant-tema").style.visibility = this.items.length > 1 && i > 0 ? "visible" : "hidden";
    this.el.querySelector(".audio").style.display = item.audio ? "" : "none";
    this.el.querySelector(".anota").style.display = item.ann ? "" : "none";
    this.ann = {};
    this.edits = [];
    this.annDirty = false;
    this.el.querySelector(".seg-tema").style.visibility = this.items.length > 1 && i < this.items.length - 1 ? "visible" : "hidden";
    try {
      const [blob, annJson] = await Promise.all([item.load(), item.ann ? item.ann.load().catch(() => null) : null]);
      if (this.index !== i) return;
      this.ann = parseAnnotations(annJson);
      if (/\.pdf$/i.test(item.name)) {
        const data = new Uint8Array(await blob.arrayBuffer());
        this.doc = await pdfjsLib.getDocument({ data, isEvalSupported: false, standardFontDataUrl: FONTS }).promise;
        this.pages = this.doc.numPages;
      } else {
        this.img = new Image();
        this.img.src = URL.createObjectURL(blob);
        await this.img.decode().catch(() => {});
        this.pages = 1;
      }
      this.page = page === -1 ? Math.max(1, this.pages - this.perView + 1) : Math.min(page, this.pages);
      this.offset = page === -1 ? Infinity : 0;
      await this.render();
      if (this.items.length > 1) this.say(`${i + 1}/${this.items.length} · ${item.title}`);
    } catch (e) {
      this.sheets.innerHTML = `<div class="visor-carrega">No s'ha pogut obrir: ${escapeHtml(e.message || String(e))}</div>`;
      this.showBar(0);
    }
  }

  /** Mou la pàgina ampla (apaïsat) fins a la posició y, dins dels límits. */
  scrollTo(y) {
    const c = this.sheets.firstElementChild;
    if (!c || !this.wide) return;
    const max = Math.max(0, this.pageH - this.el.clientHeight);
    this.offset = Math.min(Math.max(0, y), max);
    c.style.transform = `translateY(${-this.offset}px)`;
  }

  async next() {
    const H = this.el.clientHeight;
    if (this.wide && this.offset + H < this.pageH - 2) {
      this.scrollTo(this.offset + H * 0.88);
      return;
    }
    const step = this.perView;
    this.offset = 0;
    if (this.page + step <= this.pages) {
      this.page += step;
      await this.render();
    } else if (this.index < this.items.length - 1) {
      await this.goItem(this.index + 1, 1);
    } else {
      this.say(this.items.length > 1 ? "Final de la llista" : "Darrera pàgina");
    }
  }

  async prev() {
    if (this.wide && this.offset > 2) {
      this.scrollTo(this.offset - this.el.clientHeight * 0.88);
      return;
    }
    const step = this.perView;
    if (this.page > 1) {
      this.offset = Infinity; // la pàgina anterior es mostra pel final
      this.page = Math.max(1, this.page - step);
      await this.render();
    } else if (this.index > 0) {
      await this.goItem(this.index - 1, -1);
    } else {
      this.say("Primera pàgina");
    }
  }

  async render() {
    const per = this.perView;
    const W = this.el.clientWidth;
    const H = this.el.clientHeight;
    const last = Math.min(this.pages, this.page + per - 1);
    this.el.querySelector(".vb-pag").textContent =
      this.pages > 1 ? (last > this.page ? `${this.page}–${last} / ${this.pages}` : `${this.page} / ${this.pages}`) : "";
    if (this.img) {
      this.wide = false;
      this.sheets.classList.remove("ample");
      this.sheets.replaceChildren(this.sheet(1, this.imageCanvas(W, H)));
      return;
    }
    if (!this.doc) return;
    // Apaïsat amb una pàgina: ocupa tota l'amplada (com l'app Android) i es passa per trossos.
    this.wide = per === 1 && W > H;
    this.sheets.classList.toggle("ample", this.wide);
    if (this.wide) {
      const p = this.page;
      const c = await this.pageCanvas(p, W, Infinity);
      if (p !== this.page) return;
      this.pageH = parseFloat(c.style.height);
      this.sheets.replaceChildren(this.sheet(p, c));
      this.scrollTo(this.offset ?? 0);
      for (const q of [p + 1, p - 1]) if (q >= 1 && q <= this.pages) this.pageCanvas(q, W, Infinity).catch(() => {});
      return;
    }
    const wanted = [];
    for (let p = this.page; p <= last; p++) wanted.push(p);
    const slotW = W / per;
    const canvases = await Promise.all(wanted.map((p) => this.pageCanvas(p, slotW, H)));
    if (wanted[0] !== this.page) return;
    this.sheets.replaceChildren(...canvases.map((c, k) => this.sheet(wanted[k], c)));
    // Prepara les pàgines del costat perquè el canvi sigui immediat.
    const ahead = [last + 1, last + per, this.page - per].filter((p) => p >= 1 && p <= this.pages);
    for (const p of ahead) this.pageCanvas(p, slotW, H).catch(() => {});
    for (const k of [...this.cache.keys()]) {
      const p = parseInt(k, 10);
      if (p < this.page - 2 * per || p > last + 2 * per) this.cache.delete(k);
    }
  }

  pageCanvas(p, w, h) {
    const key = `${p}:${Math.round(w)}x${Math.round(h)}`;
    if (!this.cache.has(key)) {
      this.cache.set(
        key,
        (async () => {
          const page = await this.doc.getPage(p);
          const base = page.getViewport({ scale: 1 });
          const fit = Math.min(w / base.width, h / base.height);
          let dpr = window.devicePixelRatio || 1;
          if (base.width * base.height * fit * fit * dpr * dpr > MAX_PIXELS) {
            dpr = Math.sqrt(MAX_PIXELS / (base.width * base.height * fit * fit));
          }
          const vp = page.getViewport({ scale: fit * dpr });
          const c = document.createElement("canvas");
          c.width = Math.floor(vp.width);
          c.height = Math.floor(vp.height);
          c.style.width = Math.floor(vp.width / dpr) + "px";
          c.style.height = Math.floor(vp.height / dpr) + "px";
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          return c;
        })(),
      );
    }
    return this.cache.get(key);
  }

  /** Imatge ajustada a la pantalla, en un llenç (així s'hi pot dibuixar com en un PDF). */
  imageCanvas(w, h) {
    const iw = this.img.naturalWidth || 1;
    const ih = this.img.naturalHeight || 1;
    const fit = Math.min(w / iw, h / ih);
    let dpr = window.devicePixelRatio || 1;
    if (iw * ih * fit * fit * dpr * dpr > MAX_PIXELS) dpr = Math.sqrt(MAX_PIXELS / (iw * ih * fit * fit));
    const c = document.createElement("canvas");
    c.width = Math.floor(iw * fit * dpr);
    c.height = Math.floor(ih * fit * dpr);
    c.style.width = Math.floor(iw * fit) + "px";
    c.style.height = Math.floor(ih * fit) + "px";
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(this.img, 0, 0, c.width, c.height);
    return c;
  }

  /** Full: la pàgina i, a sobre, el llenç de les anotacions. p comença per 1. */
  sheet(p, c) {
    const wrap = document.createElement("div");
    wrap.className = "full-pag";
    wrap.dataset.pag = String(p - 1);
    wrap.style.width = c.style.width;
    wrap.style.height = c.style.height;
    const over = document.createElement("canvas");
    over.className = "anotacions";
    wrap.append(c, over);
    this.paint(wrap);
    return wrap;
  }

  /** Torna a dibuixar les anotacions d'un full. */
  paint(wrap) {
    const over = wrap.querySelector(".anotacions");
    const w = parseFloat(wrap.style.width);
    const h = parseFloat(wrap.style.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (over.width !== Math.round(w * dpr)) over.width = Math.round(w * dpr);
    if (over.height !== Math.round(h * dpr)) over.height = Math.round(h * dpr);
    const ctx = over.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const page = wrap.dataset.pag;
    const list = [...(this.ann[page] || [])];
    if (this.stroke && this.stroke.page === page) list.push(this.stroke.s);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const s of list) {
      const p = s.p;
      if (!p || p.length < 2) continue;
      ctx.strokeStyle = cssColor(s.c);
      ctx.lineWidth = Math.max(1.5, s.w * w);
      ctx.beginPath();
      ctx.moveTo(p[0] * w, p[1] * h);
      for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i] * w, p[i + 1] * h);
      if (p.length === 2) ctx.lineTo(p[0] * w + 0.5, p[1] * h);
      ctx.stroke();
    }
  }

  startDrawing() {
    const item = this.items[this.index];
    if (!item.ann) return;
    if (!item.ann.writable) return this.say(item.ann.readOnly || "Aquestes anotacions són només de lectura.");
    this.drawing = true;
    this.el.classList.add("dibuix");
    this.setTool(this.tool);
    this.showBar(0);
    this.say(item.ann.shared ? "Anotacions del grup: les veuran tots" : "Anotacions personals: només les veus tu");
  }

  async stopDrawing(save = true) {
    this.drawing = false;
    this.stroke = null;
    this.el.classList.remove("dibuix");
    if (save) await this.saveAnnotations();
  }

  setTool(id) {
    this.tool = id;
    this.tools.querySelectorAll("[data-eina]").forEach((b) => b.classList.toggle("activa", b.dataset.eina === id));
  }

  /** On cau el punter: {wrap, x, y} relatius a la pàgina (0–1), o null. */
  hit(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const wrap = t && t.closest && t.closest(".full-pag");
    if (!wrap) return null;
    const r = wrap.getBoundingClientRect();
    return { wrap, r, x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }

  /** Amb l'Apple Pencil, el dit serveix per moure's i passar pàgina; si no, el dit dibuixa. */
  drawsWith(e) {
    if (!this.drawing) return false;
    if (e.pointerType === "pen") this.penSeen = true;
    return !(this.penSeen && e.pointerType === "touch");
  }

  drawDown(e) {
    if (!this.drawsWith(e)) return false;
    const h = this.hit(e);
    if (!h) return true;
    if (this.tool === "goma") {
      this.erase(h);
      this.stroke = { erasing: true };
      return true;
    }
    const t = TOOLS.find((x) => x.id === this.tool);
    this.stroke = { page: h.wrap.dataset.pag, wrap: h.wrap, r: h.r, s: { c: t.c, w: t.w, p: [round4(h.x), round4(h.y)] } };
    this.paint(h.wrap);
    return true;
  }

  drawMove(e) {
    if (!this.drawsWith(e)) return false;
    const st = this.stroke;
    if (!st) return true;
    if (st.erasing) {
      const h = this.hit(e);
      if (h) this.erase(h);
      return true;
    }
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs.length ? evs : [e]) {
      st.s.p.push(round4(Math.min(1, Math.max(0, (ev.clientX - st.r.left) / st.r.width))), round4(Math.min(1, Math.max(0, (ev.clientY - st.r.top) / st.r.height))));
    }
    this.paint(st.wrap);
    return true;
  }

  drawUp(e) {
    if (!this.drawsWith(e)) return false;
    const st = this.stroke;
    this.stroke = null;
    if (st && !st.erasing) {
      (this.ann[st.page] = this.ann[st.page] || []).push(st.s);
      this.edits.push({ page: st.page, s: st.s, added: true });
      this.annDirty = true;
      this.paint(st.wrap);
    }
    return true;
  }

  /** Goma: treu el traç que passa a menys de 22 píxels del punt. */
  erase(h) {
    const list = this.ann[h.wrap.dataset.pag] || [];
    const R = 22;
    const idx = list.findIndex((s) => {
      for (let i = 0; i + 1 < s.p.length; i += 2) {
        if (Math.hypot((s.p[i] - h.x) * h.r.width, (s.p[i + 1] - h.y) * h.r.height) < R) return true;
      }
      return false;
    });
    if (idx < 0) return;
    const [s] = list.splice(idx, 1);
    this.edits.push({ page: h.wrap.dataset.pag, s, added: false, idx });
    this.annDirty = true;
    this.paint(h.wrap);
  }

  undo() {
    const ed = this.edits.pop();
    if (!ed) return this.say("No hi ha res per desfer");
    const list = (this.ann[ed.page] = this.ann[ed.page] || []);
    if (ed.added) {
      const k = list.lastIndexOf(ed.s);
      if (k >= 0) list.splice(k, 1);
    } else list.splice(Math.min(ed.idx, list.length), 0, ed.s);
    this.annDirty = true;
    this.sheets.querySelectorAll(".full-pag").forEach((w) => this.paint(w));
  }

  async saveAnnotations() {
    const item = this.items[this.index];
    if (!this.annDirty || !item || !item.ann || !item.ann.writable) return;
    this.annDirty = false;
    const pagines = {};
    for (const [k, v] of Object.entries(this.ann)) if (v.length) pagines[k] = v;
    try {
      await item.ann.save({ versio: 1, pagines });
    } catch (e) {
      this.say("Anotacions desades en aquest aparell; es pujaran en sincronitzar");
    }
  }

  close() {
    this.saveAnnotations();
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onRotate);
    document.removeEventListener("visibilitychange", this.onVisible);
    try {
      this.wakeLock?.release();
    } catch (e) {}
    if (this.doc) this.doc.destroy();
    if (this.img) URL.revokeObjectURL(this.img.src);
    this.el.remove();
    if (current === this) current = null;
    this.onClose();
  }
}

const round4 = (v) => Math.round(v * 10000) / 10000;

/** Anotacions en el format de l'Android: {versio, pagines: {"0": [{c, w, p: [x, y, …]}]}}. */
function parseAnnotations(o) {
  const out = {};
  const pages = (o && o.pagines) || {};
  for (const [k, list] of Object.entries(pages)) {
    if (!Array.isArray(list)) continue;
    out[k] = list.filter((s) => s && Array.isArray(s.p)).map((s) => ({ c: String(s.c || "#FFE53935"), w: Number(s.w) || 0.004, p: s.p.map(Number) }));
  }
  return out;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
