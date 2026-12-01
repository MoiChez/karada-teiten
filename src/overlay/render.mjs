/* 1コマを描く（ブラウザ専用）。
   絵（ImageBitmap）は呼び出し側で2枚そろえてから渡す。裏のキャンバスで組み立て、最後に1回で写す
   （画面を消してから1枚ずつ読んで描くと、描きかけのコマが4割ほど画面に出て、ちらつく）。 */

import { STACK_GAP, mapper } from "./view.mjs";

/** @typedef {import("./view.mjs").Layer} Layer */
/** @typedef {import("./view.mjs").View} View */
/** @typedef {{ x: number, y: number, s: number }} P */
/** @typedef {{ layer: Layer, k: number, crop: import("./pose-runner.mjs").PersonCrop, bm: ImageBitmap }} Side */
/** @typedef {{ dim: boolean, skeleton: boolean, alphaB: number }} DrawOptions  alphaB = B の映像の濃さ（0 なら出さない） */
/** @typedef {{ a: string, b: string, note?: string }} StackLabels */

export const COLOR_A = "#4a9cf0";
export const COLOR_B = "#ff8f4a";
export const BG = "#0d121b";

/* COCO 17点の番号（[左, 右]） */
const NOSE = 0;
const EAR = [3, 4];
const SH = [5, 6];
const EL = [7, 8];
const WR = [9, 10];
const HIP = [11, 12];
const KN = [13, 14];
const AN = [15, 16];

/** @param {Layer} l @returns {P} */
const pt = (l, k, j) => {
  const q = l.frames[k].kp[j];
  return { x: q[0], y: q[1], s: q[2] };
};

/* ---------------- 体の形（骨格の点から作る） ---------------- */

/** 体の太さ（脚の単位）。横から見た体の厚みに少し余白を足した値。
    A（明るく残す範囲）は 1.0 倍、B（切り抜く範囲）は 0.8 倍で使う。B を 0.9 倍以上にすると、背景が体のまわりに白い縁で残る */
const WIDTH = { torso: 0.36, neck: 0.16, upperArm: 0.135, forearm: 0.115, thigh: 0.22, shank: 0.15, head: 0.145, hip: 0.19, foot: 0.105 };
const GROW_A = 1.0;
const GROW_B = 0.8;

/**
 * 体の形を白で塗る。点数の低い点は使わない。奥の手足も描く（手前の手足と重なって見えるため）。
 * @param {CanvasRenderingContext2D} ctx @param {Layer} l
 * @param {(p: { x: number, y: number }) => { x: number, y: number }} toPx @param {number} u 脚の単位 1 の px
 */
function paintBody(ctx, l, k, toPx, u) {
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const ok = (/** @type {P} */ p) => p.s >= 0.2;
  const seg = (/** @type {P} */ a, /** @type {P} */ b, /** @type {number} */ w) => {
    if (!ok(a) || !ok(b)) return;
    const A = toPx(a);
    const B = toPx(b);
    ctx.lineWidth = w * u;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
  };
  const dot = (/** @type {P} */ a, /** @type {number} */ r) => {
    if (!ok(a)) return;
    const A = toPx(a);
    ctx.beginPath();
    ctx.arc(A.x, A.y, r * u, 0, Math.PI * 2);
    ctx.fill();
  };
  /** @returns {P} */
  const mid = (/** @type {P} */ a, /** @type {P} */ b) => (ok(a) && ok(b) ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, s: Math.min(a.s, b.s) } : ok(a) ? a : b);
  const sh = mid(pt(l, k, SH[0]), pt(l, k, SH[1]));
  const hp = mid(pt(l, k, HIP[0]), pt(l, k, HIP[1]));
  seg(sh, hp, WIDTH.torso);
  dot(hp, WIDTH.hip);
  const head = mid(mid(pt(l, k, EAR[0]), pt(l, k, EAR[1])), pt(l, k, NOSE));
  seg(sh, head, WIDTH.neck);
  dot(head, WIDTH.head);
  for (const s of [0, 1]) {
    const S = pt(l, k, SH[s]);
    const E = pt(l, k, EL[s]);
    const W = pt(l, k, WR[s]);
    const H = pt(l, k, HIP[s]);
    const K = pt(l, k, KN[s]);
    const A = pt(l, k, AN[s]);
    seg(S, E, WIDTH.upperArm);
    seg(E, W, WIDTH.forearm);
    /* 手: 手首から前腕の向きに少し延ばす */
    if (ok(E) && ok(W)) {
      const ext = (0.11 * l.unit) / (Math.hypot(W.x - E.x, W.y - E.y) || 1);
      seg(W, { x: W.x + (W.x - E.x) * ext, y: W.y + (W.y - E.y) * ext, s: W.s }, WIDTH.forearm);
    }
    seg(H, K, WIDTH.thigh);
    seg(K, A, WIDTH.shank);
    /* 足: 足首から、つま先側（腰から遠い向き）へ少し延ばす */
    if (ok(K) && ok(A)) {
      const fx = Math.sign(A.x - (ok(H) ? H.x : K.x)) || 1;
      seg(A, { x: A.x + fx * 0.16 * l.unit, y: A.y - 0.04 * l.unit, s: A.s }, WIDTH.foot);
    }
  }
}

/* ---------------- 骨格の線 ---------------- */

const LIMBS = [
  [SH, EL],
  [EL, WR],
  [SH, HIP],
  [HIP, KN],
  [KN, AN],
  [SH, EAR],
];

/** 撮影側の半身だけを、黒い縁取り付きの線で描く
    @param {CanvasRenderingContext2D} ctx @param {Layer} l @param {(p: { x: number, y: number }) => { x: number, y: number }} toPx */
function drawSkeleton(ctx, l, k, toPx, color, lw) {
  const s = l.side;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const lines = LIMBS.map(([a, b]) => [pt(l, k, a[s]), pt(l, k, b[s])]).filter(([a, b]) => a.s >= 0.25 && b.s >= 0.25);
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass === 0 ? "rgba(5,8,14,0.7)" : color;
    ctx.lineWidth = pass === 0 ? lw + Math.max(2, lw * 0.7) : lw;
    for (const [a, b] of lines) {
      const A = toPx(a);
      const B = toPx(b);
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
    }
  }
  for (const j of [SH[s], EL[s], WR[s], KN[s], AN[s]]) {
    const p = pt(l, k, j);
    if (p.s < 0.25) continue;
    const q = toPx(p);
    for (const [r, c] of /** @type {[number, string][]} */ ([
      [0.95, "rgba(5,8,14,0.7)"],
      [0.6, color],
    ])) {
      ctx.beginPath();
      ctx.arc(q.x, q.y, lw * r, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
  }
}

/* ---------------- 部品 ---------------- */

/** @param {number} w @param {number} h @param {HTMLCanvasElement | null} [c] */
function canvasOf(w, h, c) {
  const cv = c ?? document.createElement("canvas");
  if (cv.width !== w) cv.width = w;
  if (cv.height !== h) cv.height = h;
  return cv;
}
const ctx2d = (/** @type {HTMLCanvasElement} */ c) => /** @type {CanvasRenderingContext2D} */ (c.getContext("2d"));

/** 切り出しの縁をぼかすための絵（四辺が透明へ溶ける正方形）。1回だけ作る @type {HTMLCanvasElement | null} */
let feather = null;
function featherImage() {
  if (feather) return feather;
  const n = 64;
  const c = canvasOf(n, n);
  const x = ctx2d(c);
  const img = x.createImageData(n, n);
  const ramp = (/** @type {number} */ i) => Math.min(1, Math.min(i + 0.5, n - i - 0.5) / (n * 0.1));
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = ramp(i) * ramp(j);
      const q = (j * n + i) * 4;
      img.data[q] = img.data[q + 1] = img.data[q + 2] = 255;
      img.data[q + 3] = Math.round(255 * a * a * (3 - 2 * a));
    }
  x.putImageData(img, 0, 0);
  feather = c;
  return c;
}

/** 黒い帯の上に色の文字を並べる。alignRight のときは x が帯の右端
    @param {CanvasRenderingContext2D} g @param {[string, string][]} items [色, 文字] */
export function chip(g, x, y, fs, items, alignRight = false) {
  g.font = `600 ${fs}px sans-serif`;
  g.textBaseline = "alphabetic";
  const pad = fs * 0.5;
  const sep = fs * 0.9;
  const widths = items.map(([, t]) => g.measureText(t).width);
  const w = widths.reduce((m, v) => m + v, 0) + sep * (items.length - 1) + pad * 2;
  const x0 = alignRight ? x - w : x;
  g.fillStyle = "rgba(9,13,21,0.72)";
  g.fillRect(x0, y, w, fs + pad * 1.2);
  let cx = x0 + pad;
  items.forEach(([c, t], i) => {
    g.fillStyle = c;
    g.fillText(t, cx, y + fs * 0.95 + pad * 0.25);
    cx += widths[i] + sep;
  });
}

/** 書き出した動画の右下に名前を入れる @param {CanvasRenderingContext2D} g @param {{ name: string, url: string }} mark */
export function drawMark(g, W, H, mark) {
  const fs = Math.round(Math.max(18, W * 0.025));
  const m = Math.round(fs * 0.5);
  /** @type {[string, string][]} */
  const items = [["#ffffff", mark.name]];
  if (mark.url) items.push(["#c9d5de", mark.url]);
  chip(g, W - m, H - m - Math.round(fs * 1.6), fs, items, true);
}

/* ---------------- 組み立て ---------------- */

/** 裏のキャンバスは使い回す。再生用と書き出し用は別のインスタンスにする（大きさが違うため） */
export class Compositor {
  /** @type {HTMLCanvasElement | null} */ #work = null;
  /** @type {HTMLCanvasElement | null} */ #layer = null;
  /** @type {HTMLCanvasElement | null} */ #dim = null;
  /** @type {HTMLCanvasElement | null} */ #mask = null;
  /** @type {HTMLCanvasElement | null} */ #stack = null;

  /** 重ねて描く @param {HTMLCanvasElement} out @param {View} view @param {Side} a @param {Side} b @param {DrawOptions} o */
  draw(out, view, a, b, o, dpr = 1) {
    copyTo(out, this.#compose(out.width, out.height, view, a, b, o, dpr, COLOR_A));
  }

  /**
   * 上下2段で描く（上が A、下が B）。どちらも映像そのままで、骨格はその人の色だけ。
   * 2段は同じ View（同じ大きさ・止める点が同じ位置）なので、縦の線で前後の位置を比べられる。
   * @param {HTMLCanvasElement} out @param {View} view @param {Side} a @param {Side} b @param {DrawOptions} o @param {StackLabels} [labels]
   */
  drawStacked(out, view, a, b, o, dpr = 1, labels) {
    const W = out.width;
    const H = out.height;
    const ph = Math.floor((H - Math.round(STACK_GAP * dpr)) / 2);
    const st = (this.#stack = canvasOf(W, H, this.#stack));
    const g = ctx2d(st);
    reset(g);
    g.fillStyle = "#05080e";
    g.fillRect(0, 0, W, H);
    const solo = { ...o, alphaB: 0 };
    g.drawImage(this.#compose(W, ph, view, a, null, solo, dpr, COLOR_A), 0, 0);
    g.drawImage(this.#compose(W, ph, view, b, null, solo, dpr, COLOR_B), 0, H - ph);

    /* 止めている点を通る縦の線（2段を通す）。骨格の線を消したときは出さない */
    if (o.skeleton) {
      const x = Math.round((-view.x0 * W) / (view.x1 - view.x0)) + 0.5;
      const lw = Math.max(1.5 * dpr, W * 0.002);
      for (const [w, c, dash] of /** @type {[number, string, number[]][]} */ ([
        [lw + Math.max(2, lw), "rgba(5,8,14,0.6)", []],
        [lw, "rgba(255,255,255,0.85)", [lw * 5, lw * 4]],
      ])) {
        g.setLineDash(dash);
        g.lineWidth = w;
        g.strokeStyle = c;
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x, H);
        g.stroke();
      }
      g.setLineDash([]);
    }
    if (labels) {
      const fs = Math.round(Math.max(12 * dpr, W * 0.026));
      const m = Math.round(fs * 0.5);
      chip(g, m, m, fs, [[COLOR_A, labels.a]]);
      chip(g, m, H - ph + m, fs, [[COLOR_B, labels.b]]);
      if (labels.note) chip(g, W - m, m, fs, [["#ffffff", labels.note]], true);
    }
    copyTo(out, st);
  }

  /** 1段ぶんを裏のキャンバスに組み立てて返す @param {View} view @param {Side} a @param {Side | null} b @param {DrawOptions} o */
  #compose(W, H, view, a, b, o, dpr, color) {
    const work = (this.#work = canvasOf(W, H, this.#work));
    const g = ctx2d(work);
    const S = W / (view.x1 - view.x0);
    const pin = { x: -view.x0 * S, y: -view.y0 * S };
    reset(g);
    g.fillStyle = BG;
    g.fillRect(0, 0, W, H);
    const layer = (this.#layer = canvasOf(W, H, this.#layer));
    const lc = ctx2d(layer);
    reset(lc);

    /** 切り出しの絵を、縁をぼかして layer に描く */
    const paintCrop = (/** @type {Side} */ sd) => {
      const l = sd.layer;
      const m = S / l.unit;
      const c = sd.crop;
      lc.clearRect(0, 0, W, H);
      lc.setTransform(l.flip * m, 0, 0, m, pin.x + l.flip * (c.x - l.pin.x[sd.k]) * m, pin.y + (c.y - l.pin.y[sd.k]) * m);
      lc.imageSmoothingEnabled = true;
      lc.imageSmoothingQuality = "high";
      lc.drawImage(sd.bm, 0, 0, c.w, c.h);
      lc.globalCompositeOperation = "destination-in";
      lc.drawImage(featherImage(), 0, 0, c.w, c.h);
      reset(lc);
    };
    /** 体の形を低い解像度（1/R）で塗る。広げて使うと縁がやわらかくなる（暗くする境目は R=12、B の切り抜きは R=8） */
    const bodyMask = (/** @type {Side} */ sd, /** @type {number} */ grow, /** @type {number} */ R) => {
      const mk = (this.#mask = canvasOf(Math.max(8, Math.ceil(W / R)), Math.max(8, Math.ceil(H / R)), this.#mask));
      const mc = ctx2d(mk);
      reset(mc);
      mc.clearRect(0, 0, mk.width, mk.height);
      const to = mapper(sd.layer, sd.k, view, W);
      paintBody(
        mc,
        sd.layer,
        sd.k,
        (p) => {
          const q = to(p);
          return { x: q.x / R, y: q.y / R };
        },
        (S / R) * grow,
      );
      return mk;
    };

    /* A: 映像そのまま */
    paintCrop(a);
    g.drawImage(layer, 0, 0);

    /* 体のまわり以外を暗くする（A の体の形だけ明るいまま） */
    if (o.dim) {
      const dm = (this.#dim = canvasOf(W, H, this.#dim));
      const dc = ctx2d(dm);
      reset(dc);
      dc.clearRect(0, 0, W, H);
      dc.fillStyle = "rgba(9,13,21,0.7)";
      dc.fillRect(0, 0, W, H);
      dc.globalCompositeOperation = "destination-out";
      dc.imageSmoothingQuality = "high";
      dc.drawImage(bodyMask(a, GROW_A, 12), 0, 0, W, H);
      g.drawImage(dm, 0, 0);
    }

    /* B: 体の部分だけを半透明で */
    if (b && o.alphaB > 0) {
      paintCrop(b);
      lc.globalCompositeOperation = "destination-in";
      lc.imageSmoothingQuality = "high";
      lc.drawImage(bodyMask(b, GROW_B, 8), 0, 0, W, H);
      reset(lc);
      g.globalAlpha = o.alphaB;
      g.drawImage(layer, 0, 0);
      g.globalAlpha = 1;
    }

    /* 骨格の線と、止めている点の印（白い丸） */
    if (o.skeleton) {
      const lw = Math.max(2.5 * dpr, S * 0.02);
      if (b) drawSkeleton(g, b.layer, b.k, mapper(b.layer, b.k, view, W), COLOR_B, lw);
      drawSkeleton(g, a.layer, a.k, mapper(a.layer, a.k, view, W), color, lw);
      const r = Math.max(7 * dpr, S * 0.045);
      g.lineWidth = Math.max(2 * dpr, lw * 0.7);
      g.strokeStyle = "rgba(5,8,14,0.75)";
      g.beginPath();
      g.arc(pin.x, pin.y, r + g.lineWidth * 0.8, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = "#ffffff";
      g.beginPath();
      g.arc(pin.x, pin.y, r, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.arc(pin.x, pin.y, Math.max(1.5 * dpr, r * 0.22), 0, Math.PI * 2);
      g.fill();
    }
    return work;
  }
}

/** @param {CanvasRenderingContext2D} g */
function reset(g) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

/** 組み立てた絵を1回で写す @param {HTMLCanvasElement} out @param {HTMLCanvasElement} src */
function copyTo(out, src) {
  const oc = ctx2d(out);
  reset(oc);
  oc.globalCompositeOperation = "copy";
  oc.drawImage(src, 0, 0);
  oc.globalCompositeOperation = "source-over";
}
