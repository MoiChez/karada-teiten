/* 重ねた動きの再生・コマ送り・上下の表示・全画面・動画への書き出し（ブラウザ専用）。 */

import { EXPORT_MARK, EXPORT_NAME } from "./config.mjs";
import { ANCHORS, ANCHOR_LABEL, FPS } from "./plan.mjs";
import { COLOR_A, COLOR_B, Compositor, chip, drawMark } from "./render.mjs";
import { STACK_GAP, stackedHeight } from "./view.mjs";
import { h, replace } from "./dom.mjs";

/** @typedef {import("./pose-runner.mjs").PersonCrop} PersonCrop */
/** @typedef {import("./plan.mjs").Anchor} Anchor */
/** @typedef {import("./plan.mjs").PlayPair} PlayPair */

/** 切り出しの絵（JPEG）を ImageBitmap にして、新しいものから cap 枚だけ持っておく */
export class FrameStore {
  /** @type {Map<number, ImageBitmap>} */ #cache = new Map();
  /** @type {Map<number, Promise<ImageBitmap>>} */ #pending = new Map();
  #disposed = false;
  /** いま描こうとしているコマ（手放さない） */
  pin = -1;
  /** @param {PersonCrop[]} crops @param {number} cap */
  constructor(crops, cap) {
    this.crops = crops;
    this.cap = cap;
  }
  /** @param {number} k */
  get(k) {
    const b = this.#cache.get(k);
    if (b) {
      this.#cache.delete(k);
      this.#cache.set(k, b);
    }
    return b;
  }
  /** @param {number} k @returns {Promise<ImageBitmap>} */
  load(k) {
    const b = this.get(k);
    if (b) return Promise.resolve(b);
    let p = this.#pending.get(k);
    if (!p) {
      p = createImageBitmap(this.crops[k].blob).then((bm) => {
        this.#pending.delete(k);
        if (this.#disposed) {
          bm.close();
          throw new Error("disposed");
        }
        this.#cache.set(k, bm);
        for (const key of this.#cache.keys()) {
          if (this.#cache.size <= this.cap) break;
          if (key === this.pin) continue;
          this.#cache.get(key)?.close();
          this.#cache.delete(key);
        }
        return bm;
      });
      p.catch(() => this.#pending.delete(k));
      this.#pending.set(k, p);
    }
    return p;
  }
  dispose() {
    this.#disposed = true;
    for (const b of this.#cache.values()) b.close();
    this.#cache.clear();
  }
}

/** @param {PlayPair} p @param {number} n */
const frameLabel = (p, n) => {
  const part = p.phase <= p.drive ? `ドライブ ${Math.round((p.phase / p.drive) * 100)}%` : `リカバリー ${Math.round(((p.phase - p.drive) / (1 - p.drive)) * 100)}%`;
  return `${p.stroke + 1}本目　${part}　（${n + 1}コマ目）`;
};

const swatch = (/** @type {string} */ color, dashed = false) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("width", "28");
  s.setAttribute("height", "12");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<line x1="2" y1="6" x2="26" y2="6" stroke="#0d121b" stroke-width="6" stroke-linecap="round"/><line x1="2" y1="6" x2="26" y2="6" stroke="${color}" stroke-width="3.5" stroke-linecap="round"${dashed ? ' stroke-dasharray="4 4"' : ""}/>`;
  return s;
};

export class OverlayPlayer {
  #comp = new Compositor();
  #want = 0;
  #pos = 0;
  #idx = 0;
  #playing = false;
  #layout = /** @type {"overlay"|"stacked"} */ ("overlay");
  #speed = 0.5;
  #opts = { dim: true, skeleton: true, alphaB: 0.6 };
  #mark = EXPORT_MARK !== null;
  #dpr = 1;
  #raf = 0;
  /** @type {number | null} */ #exporting = null;
  /** @type {{ url: string, name: string, blob: Blob } | null} */ video = null;
  #abort = new AbortController();

  /**
   * @param {HTMLElement} root
   * @param {{ pairs: PlayPair[], cropsA: PersonCrop[], cropsB: PersonCrop[], nameA: string, nameB: string, usable: Anchor[], onAnchor: (a: Anchor) => void }} d
   * @param {{ anchor: Anchor, A: import("./view.mjs").Layer, B: import("./view.mjs").Layer, view: import("./view.mjs").View }} layers
   */
  constructor(root, d, layers) {
    this.d = d;
    this.layers = layers;
    this.N = d.pairs.length;
    /* メモリーの少ない端末では、持っておく絵を減らす */
    const memory = /** @type {{ deviceMemory?: number }} */ (/** @type {unknown} */ (navigator)).deviceMemory;
    const cap = memory !== undefined && memory <= 4 ? 16 : 28;
    this.stores = { a: new FrameStore(d.cropsA, cap), b: new FrameStore(d.cropsB, cap) };
    this.#build(root);
    this.#fit();
    this.#sync();
  }

  get #stacked() {
    return this.#layout === "stacked";
  }
  get #aspect() {
    const v = this.layers.view;
    return (v.x1 - v.x0) / (v.y1 - v.y0);
  }
  get #pinName() {
    return ANCHOR_LABEL[this.layers.anchor];
  }

  /* ---------------- 描く ---------------- */

  /** @param {Compositor} c @param {HTMLCanvasElement} cv @param {ImageBitmap} a @param {ImageBitmap} b @param {import("./render.mjs").StackLabels} [labels] */
  #paint(c, cv, n, a, b, k, labels) {
    const p = this.d.pairs[n];
    const sa = { layer: this.layers.A, k: p.kA, crop: this.d.cropsA[p.kA], bm: a };
    const sb = { layer: this.layers.B, k: p.kB, crop: this.d.cropsB[p.kB], bm: b };
    if (this.#stacked) c.drawStacked(cv, this.layers.view, sa, sb, this.#opts, k, labels);
    else c.draw(cv, this.layers.view, sa, sb, this.#opts, k);
  }

  #render(n, /** @type {ImageBitmap} */ a, /** @type {ImageBitmap} */ b) {
    if (!this.canvas.width) return;
    this.#paint(this.#comp, this.canvas, n, a, b, this.#dpr, this.#stacked ? { a: `A ${this.d.nameA}`, b: `B ${this.d.nameB}` } : undefined);
  }

  /** コマ n を出す。2枚の絵がそろってから1回で描く。間に合わなければ前のコマを出したままにする */
  #show(n) {
    const { a: sa, b: sb } = this.stores;
    this.#want = n;
    const p = this.d.pairs[n];
    sa.pin = p.kA;
    sb.pin = p.kB;
    const a = sa.get(p.kA);
    const b = sb.get(p.kB);
    if (a && b) this.#render(n, a, b);
    else
      Promise.all([sa.load(p.kA), sb.load(p.kB)])
        .then(() => {
          if (this.#want !== n) return;
          const a2 = sa.get(p.kA);
          const b2 = sb.get(p.kB);
          if (a2 && b2) this.#render(n, a2, b2);
        })
        .catch(() => undefined);
    /* 先読み: この先6コマ */
    for (let i = 1; i <= 6; i++) {
      const q = this.d.pairs[(n + i) % this.N];
      sa.load(q.kA).catch(() => undefined);
      sb.load(q.kB).catch(() => undefined);
    }
  }

  /* ---------------- 大きさ ---------------- */

  /** 横幅いっぱい。全画面では画面に収め、上下の表示では2段が画面の高さに収まるまで縮める。px は端末の細かさに合わせる（約260万 px まで） */
  #fit() {
    const full = document.fullscreenElement === this.wrap;
    const aspect = this.#aspect;
    const heightOf = (/** @type {number} */ w) => (this.#stacked ? (w / aspect) * 2 + STACK_GAP : w / aspect);
    let cssW = this.wrap.clientWidth;
    if (!cssW) return;
    let cssH = heightOf(cssW);
    const maxH = full ? window.innerHeight - 120 : this.#stacked ? Math.max(320, window.innerHeight - 140) : Infinity;
    if (cssH > maxH) {
      cssW = this.#stacked ? ((maxH - STACK_GAP) / 2) * aspect : maxH * aspect;
      cssH = heightOf(cssW);
    }
    let k = Math.min(window.devicePixelRatio || 1, 2.5);
    while (cssW * k * (cssH * k) > 2.6e6 && k > 1) k -= 0.25;
    const w = Math.round(cssW * k);
    const hh = this.#stacked ? stackedHeight(w, aspect, k) : Math.round(cssH * k);
    this.canvas.style.width = `${Math.round(cssW)}px`;
    this.canvas.style.height = `${Math.round(hh / k)}px`;
    this.#dpr = k;
    if (this.canvas.width !== w || this.canvas.height !== hh) {
      this.canvas.width = w;
      this.canvas.height = hh;
      /* 大きさを変えると絵が消えるので、いまのコマを描き直す */
      requestAnimationFrame(() => this.#show(this.#want));
    }
  }

  /* ---------------- 再生 ---------------- */

  #setPlaying(on) {
    this.#playing = on;
    cancelAnimationFrame(this.#raf);
    if (on) {
      let last = performance.now();
      let shown = -1;
      const tick = (/** @type {number} */ now) => {
        this.#pos = (this.#pos + ((now - last) / 1000) * FPS * this.#speed) % this.N;
        last = now;
        const n = Math.floor(this.#pos);
        if (n !== shown) {
          shown = n;
          this.#idx = n;
          this.#show(n);
          this.#syncPosition();
        }
        this.#raf = requestAnimationFrame(tick);
      };
      this.#raf = requestAnimationFrame(tick);
    }
    this.#sync();
  }

  goto(n) {
    if (this.#playing) this.#setPlaying(false);
    this.#idx = ((n % this.N) + this.N) % this.N;
    this.#pos = this.#idx;
    this.#show(this.#idx);
    this.#syncPosition();
  }

  async #toggleFull() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else {
        await this.wrap.requestFullscreen();
        /* 重ねる表示だけ横向きに固定する（上下の表示は縦長なので縦のまま。固定できない端末では何もしない） */
        const o = /** @type {{ lock?: (o: string) => Promise<void> }} */ (/** @type {unknown} */ (screen.orientation));
        if (!this.#stacked) await o?.lock?.("landscape").catch(() => undefined);
      }
    } catch {
      /* 全画面にできない端末では何もしない */
    }
  }

  /* ---------------- 書き出し ---------------- */

  /** いまの表示・いまの速さで、1コマずつ描いて録る。重ねる表示は横 1280px、上下は横 1080px */
  async exportVideo() {
    if (this.#exporting !== null || typeof MediaRecorder === "undefined") return;
    this.#setPlaying(false);
    const W = this.#stacked ? 1080 : 1280;
    const ek = 1.6;
    const H = this.#stacked ? stackedHeight(W, this.#aspect, ek) : Math.round(W / this.#aspect / 2) * 2;
    const ex = document.createElement("canvas");
    ex.width = W;
    ex.height = H;
    const ec = /** @type {CanvasRenderingContext2D} */ (ex.getContext("2d"));
    const comp = new Compositor();
    const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    /* 1コマ描くごとに自分で合図する。合図の置き場所はブラウザで違う（track か stream）。どちらも無ければ一定間隔で取り込む */
    let stream = ex.captureStream(0);
    let track = /** @type {MediaStreamTrack & { requestFrame?: () => void }} */ (stream.getVideoTracks()[0]);
    const onStream = /** @type {MediaStream & { requestFrame?: () => void }} */ (stream);
    if (!track.requestFrame && !onStream.requestFrame) {
      stream = ex.captureStream(FPS);
      track = stream.getVideoTracks()[0];
    }
    const mark = () => (track.requestFrame ? track.requestFrame() : onStream.requestFrame?.());
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined);
    /** @type {Blob[]} */
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = () => r(undefined)));
    rec.start();
    const step = 1000 / (FPS * this.#speed);
    const t0 = performance.now();
    const note = `○ ${this.#pinName}（ここに固定）`;
    this.#exporting = 0;
    this.#sync();
    try {
      for (let n = 0; n < this.N; n++) {
        const p = this.d.pairs[n];
        const [a, b] = await Promise.all([this.stores.a.load(p.kA), this.stores.b.load(p.kB)]);
        if (this.#stacked) this.#paint(comp, ex, n, a, b, ek, { a: `A ${this.d.nameA}`, b: `B ${this.d.nameB}`, note });
        else {
          this.#paint(comp, ex, n, a, b, ek);
          chip(ec, 8, 8, 32, [
            [COLOR_A, `A ${this.d.nameA}`],
            [COLOR_B, `B ${this.d.nameB}（体だけ）`],
            ["#ffffff", note],
          ]);
        }
        if (EXPORT_MARK && this.#mark) drawMark(ec, W, H, EXPORT_MARK);
        mark();
        this.#exporting = (n + 1) / this.N;
        this.exportBtn.textContent = `書き出し中 ${Math.round(this.#exporting * 100)}%`;
        const due = t0 + (n + 1) * step;
        await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
      }
    } finally {
      rec.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      this.#exporting = null;
      this.#sync();
    }
    const blob = new Blob(chunks, { type: rec.mimeType || "video/webm" });
    if (this.video) URL.revokeObjectURL(this.video.url);
    this.video = { blob, url: URL.createObjectURL(blob), name: `${EXPORT_NAME}.${blob.type.includes("webm") ? "webm" : "mp4"}` };
    this.saveLink.href = this.video.url;
    this.saveLink.download = this.video.name;
    this.saveLink.hidden = false;
  }

  /* ---------------- 画面 ---------------- */

  /** @param {HTMLElement} root */
  #build(root) {
    const d = this.d;
    const btn = (/** @type {string} */ text, /** @type {() => void} */ on, cls = "btn") => h("button", { type: "button", class: cls, onclick: on }, text);

    this.overlayBtn = btn("重ねる", () => this.#setLayout("overlay"));
    this.stackedBtn = btn("上下に並べる", () => this.#setLayout("stacked"));
    this.anchorSelect = h(
      "select",
      { onchange: () => d.onAnchor(/** @type {Anchor} */ (this.anchorSelect.value)) },
      d.usable.map((a) => h("option", { value: a }, ANCHOR_LABEL[a])),
    );
    const unusable = ANCHORS.filter((a) => !d.usable.includes(a));

    this.canvas = h("canvas", { role: "img" });
    this.fullBar = h("div", { class: "row fullbar", hidden: true });
    this.wrap = h(
      "div",
      {
        class: "stage",
        tabindex: "0",
        onkeydown: (/** @type {KeyboardEvent} */ e) => {
          const act = /** @type {Record<string, () => void>} */ ({ " ": () => this.#setPlaying(!this.#playing), ArrowRight: () => this.goto(this.#idx + 1), ArrowLeft: () => this.goto(this.#idx - 1) })[e.key];
          if (!act || e.target !== this.wrap) return;
          e.preventDefault();
          act();
        },
      },
      this.canvas,
      this.fullBar,
    );
    this.fullPlay = btn("再生", () => this.#setPlaying(!this.#playing), "btn onDark");
    this.fullLabel = h("span", { class: "num" });
    this.fullBar.append(
      this.fullPlay,
      btn("1コマ戻る", () => this.goto(this.#idx - 1), "btn onDark"),
      btn("1コマ進む", () => this.goto(this.#idx + 1), "btn onDark"),
      this.fullLabel,
      btn("元の大きさに戻す", () => void this.#toggleFull(), "btn onDark"),
    );

    this.legend = h("div", { class: "row legend" });
    this.range = h("input", { type: "range", "aria-label": "再生の位置", min: "0", max: String(this.N - 1), step: "1", value: "0", class: "seek", oninput: () => this.goto(Number(this.range.value)) });
    this.posLabel = h("p", { class: "num muted" });
    this.playBtn = btn("再生", () => this.#setPlaying(!this.#playing), "btn primary");
    const speed = h(
      "select",
      { onchange: () => (this.#speed = Number(speed.value)) },
      [1, 0.5, 0.25].map((s) => h("option", { value: String(s), selected: s === this.#speed }, `${s}倍`)),
    );
    this.fullBtn = btn("大きく表示", () => void this.#toggleFull());
    this.fullBtn.hidden = !(document.fullscreenEnabled && typeof this.wrap.requestFullscreen === "function");

    const check = (/** @type {string} */ text, /** @type {boolean} */ value, /** @type {(v: boolean) => void} */ on) => {
      const box = h("input", { type: "checkbox", checked: value, onchange: () => on(box.checked) });
      const span = h("span", {}, text);
      return { label: h("label", { class: "inline" }, box, span), span };
    };
    const redraw = () => this.#show(this.#playing ? this.#want : this.#idx);
    const dim = check("体のまわり以外を暗くする", this.#opts.dim, (v) => {
      this.#opts = { ...this.#opts, dim: v };
      redraw();
    });
    const skel = check("", this.#opts.skeleton, (v) => {
      this.#opts = { ...this.#opts, skeleton: v };
      redraw();
    });
    this.skelText = skel.span;
    const alphaOut = h("span", { class: "num" }, `${Math.round(this.#opts.alphaB * 100)}%`);
    const alpha = h("input", {
      type: "range",
      min: "0",
      max: "1",
      step: "0.05",
      value: String(this.#opts.alphaB),
      oninput: () => {
        this.#opts = { ...this.#opts, alphaB: Number(alpha.value) };
        alphaOut.textContent = `${Math.round(this.#opts.alphaB * 100)}%`;
        redraw();
      },
    });
    this.alphaLabel = h("label", { class: "inline" }, "B の映像の濃さ", alpha, alphaOut);

    this.exportBtn = btn("", () => void this.exportVideo());
    this.saveLink = h("a", { hidden: true }, "書き出した動画を保存");
    const canExport = typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";

    replace(
      root,
      h("div", { class: "row", role: "group", "aria-label": "表示の形と止める点" }, h("span", {}, "表示"), this.overlayBtn, this.stackedBtn, h("label", { class: "inline" }, "止める点", this.anchorSelect)),
      unusable.length > 0 && h("p", { class: "muted small" }, `${unusable.map((a) => ANCHOR_LABEL[a]).join("・")}は、写っているコマが足りないので止める点に選べません。`),
      this.wrap,
      this.legend,
      this.range,
      this.posLabel,
      h("div", { class: "row" }, this.playBtn, btn("1コマ戻る", () => this.goto(this.#idx - 1)), btn("1コマ進む", () => this.goto(this.#idx + 1)), h("label", { class: "inline" }, "速さ", speed), this.fullBtn),
      h("div", { class: "row" }, dim.label, skel.label, this.alphaLabel),
      EXPORT_MARK && h("div", { class: "row" }, check(`書き出す動画の右下に「${[EXPORT_MARK.name, EXPORT_MARK.url].filter(Boolean).join(" ")}」を入れる`, this.#mark, (v) => (this.#mark = v)).label),
      canExport ? h("div", { class: "row" }, this.exportBtn, this.saveLink) : h("p", { class: "muted small" }, "このブラウザは動画への書き出しに対応していません。"),
    );

    const on = { signal: this.#abort.signal };
    window.addEventListener("resize", () => this.#fit(), on);
    document.addEventListener(
      "fullscreenchange",
      () => {
        const full = document.fullscreenElement === this.wrap;
        this.wrap.classList.toggle("full", full);
        this.fullBar.hidden = !full;
        this.#fit();
      },
      on,
    );
    this.observer = new ResizeObserver(() => this.#fit());
    this.observer.observe(this.wrap);
    this.#show(0);
  }

  #setLayout(/** @type {"overlay"|"stacked"} */ l) {
    this.#layout = l;
    this.#fit();
    this.#show(this.#playing ? this.#want : this.#idx);
    this.#sync();
  }

  /** 止める点を変えたとき（位置・速さ・表示の形はそのまま） @param {OverlayPlayer["layers"]} layers */
  setLayers(layers) {
    this.layers = layers;
    this.#fit();
    this.#show(this.#playing ? this.#want : this.#idx);
    this.#sync();
  }

  #syncPosition() {
    this.range.value = String(this.#idx);
    const text = frameLabel(this.d.pairs[this.#idx], this.#idx);
    this.posLabel.textContent = text;
    this.fullLabel.textContent = text;
  }

  #sync() {
    const st = this.#stacked;
    const pin = this.#pinName;
    this.overlayBtn.setAttribute("aria-pressed", String(!st));
    this.stackedBtn.setAttribute("aria-pressed", String(st));
    this.anchorSelect.value = this.layers.anchor;
    this.playBtn.textContent = this.fullPlay.textContent = this.#playing ? "止める" : "再生";
    this.playBtn.setAttribute("aria-pressed", String(this.#playing));
    this.wrap.setAttribute("aria-label", `${st ? "上下に並べた" : "重ね合わせの"}再生。スペースで再生と停止、左右の矢印で1コマずつ動かせます`);
    this.canvas.setAttribute("aria-label", st ? `${pin}の位置をそろえて、上に A、下に B を並べた2人の動き` : `${pin}をそろえて重ねた2人の動き`);
    this.skelText.textContent = st ? `骨格の線・${pin}の印・縦の線` : `骨格の線と${pin}の印`;
    this.alphaLabel.hidden = st;
    this.exportBtn.disabled = this.#exporting !== null;
    this.exportBtn.textContent = this.#exporting !== null ? `書き出し中 ${Math.round(this.#exporting * 100)}%` : `いまの速さで動画に書き出す（${st ? "上下" : "重ねる"}）`;
    replace(
      this.legend,
      h("span", { class: "inline" }, swatch(COLOR_A), st ? `上：A（${this.d.nameA}）` : `A（${this.d.nameA}）映像そのまま`),
      h("span", { class: "inline" }, swatch(COLOR_B), st ? `下：B（${this.d.nameB}）` : `B（${this.d.nameB}）体の部分だけ`),
      h("span", { class: "inline" }, h("span", { class: "pin", "aria-hidden": "true" }), `${pin}（ここに止めています）`),
      st && h("span", { class: "inline" }, swatch("#ffffff", true), `縦の線は${pin}の位置（上下で同じ）`),
    );
    this.#syncPosition();
  }

  /** 作り直す前に必ず呼ぶ */
  destroy() {
    cancelAnimationFrame(this.#raf);
    this.#abort.abort();
    this.observer.disconnect();
    this.stores.a.dispose();
    this.stores.b.dispose();
    if (this.video) URL.revokeObjectURL(this.video.url);
  }
}
