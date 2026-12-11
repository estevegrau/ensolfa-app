// Gravació i retall d'àudios al navegador (equivalent a ScoreAudio.record i AudioTrim.kt de l'app Android).
// Es grava amb MediaRecorder (Safari dona MP4/AAC → .m4a). Si no es retalla, es desa tal com s'ha gravat;
// si es retalla, el tros triat es desa en WAV (mono, 32 kHz), que el navegador sap fer sense biblioteques.

let ctx = null;
export function audioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!ctx || ctx.state === "closed") ctx = new AC();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

export const canRecord = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

/** Extensió del fitxer segons el tipus que dona el gravador. */
export function extForMime(mime) {
  const m = (mime || "").toLowerCase();
  if (m.includes("mp4") || m.includes("aac") || m.includes("m4a")) return "m4a";
  if (m.includes("ogg")) return "ogg";
  if (m.includes("wav")) return "wav";
  return ""; // webm i altres: no és un format que el grup accepti, es convertirà a WAV
}

/**
 * Comença a gravar. Torna {stop(): Promise<Blob>, cancel(), level(): 0..1, mime}.
 * level() dona el volum actual (per al vúmetre).
 */
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const prefer = ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/aac", "audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm"];
  const mime = prefer.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
  const ac = audioContext();
  const srcNode = ac.createMediaStreamSource(stream);
  const an = ac.createAnalyser();
  an.fftSize = 1024;
  srcNode.connect(an);
  const buf = new Float32Array(an.fftSize);
  const end = () => {
    stream.getTracks().forEach((t) => t.stop());
    try {
      srcNode.disconnect();
    } catch {}
  };
  rec.start(1000);
  return {
    mime: rec.mimeType || mime,
    level() {
      an.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]));
      return Math.min(1, m);
    },
    stop: () =>
      new Promise((resolve) => {
        rec.onstop = () => {
          end();
          resolve(new Blob(chunks, { type: rec.mimeType || mime || "audio/mp4" }));
        };
        rec.stop();
      }),
    cancel() {
      rec.onstop = null;
      try {
        rec.stop();
      } catch {}
      end();
    },
  };
}

/** Descodifica un àudio (Blob) a AudioBuffer. */
export async function decode(blob) {
  const data = await blob.arrayBuffer();
  const ac = audioContext();
  return await new Promise((resolve, reject) => {
    // Safari antic només accepta la forma amb callbacks.
    const p = ac.decodeAudioData(data, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
}

/** Volums (0..1) de [n] trossos iguals de l'àudio, per dibuixar l'ona. */
export function peaks(buffer, n) {
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / n));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const from = i * step;
    const to = Math.min(ch.length, from + step);
    for (let j = from; j < to; j += 4) {
      const v = Math.abs(ch[j]);
      if (v > m) m = v;
    }
    out[i] = m;
  }
  return out;
}

/** Tros [from, to] (segons) en WAV mono de 16 bits. */
export async function sliceToWav(buffer, from, to, rate = 32000) {
  const sr = buffer.sampleRate;
  const a = Math.max(0, Math.floor(from * sr));
  const b = Math.min(buffer.length, Math.ceil(to * sr));
  const len = Math.max(1, b - a);
  // Barreja a mono.
  const mono = new Float32Array(len);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += d[a + i] / buffer.numberOfChannels;
  }
  let samples = mono;
  let outRate = sr;
  if (sr > rate) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const outLen = Math.ceil((len * rate) / sr);
    try {
      const off = new OAC(1, outLen, rate);
      const src = off.createBufferSource();
      const tmp = off.createBuffer(1, len, sr);
      tmp.getChannelData(0).set(mono);
      src.buffer = tmp;
      src.connect(off.destination);
      src.start();
      const r = await off.startRendering();
      samples = r.getChannelData(0);
      outRate = rate;
    } catch {
      samples = mono;
      outRate = sr;
    }
  }
  // Fosa curta (10 ms) a l'inici i al final perquè no faci «clic».
  const fade = Math.min(Math.floor(outRate / 100), Math.floor(samples.length / 2));
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    samples[i] *= k;
    samples[samples.length - 1 - i] *= k;
  }
  return wav(samples, outRate);
}

function wav(samples, rate) {
  const n = samples.length;
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  out.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  str(36, "data");
  out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([out.buffer], { type: "audio/wav" });
}
