/* 座標（純関数だけ）。
   「脚の単位」= 止める点を原点、脚の長さ（もも＋すね）を 1 とする。x は A の向き（B が逆向きなら左右を返す）、y は下向き。
   View はこの単位での表示範囲。キャンバスの px =（単位 − View の左上）× 倍率、倍率 = キャンバスの横 ÷（x1 − x0）。 */

/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} View */
/**
 * @typedef {object} Layer 1本の動画を、重ね合わせの座標へ写すための値
 * @property {import("./strokes.mjs").PoseFrame[]} frames 骨格と体の形に使う点（軽くならしたもの。元の画像の px）
 * @property {{ x: number[], y: number[] }} pin 止める点の位置（なめらかにし、欠けを埋めたもの。元の画像の px）
 * @property {number} unit 脚の単位 1 が元の画像の何 px か
 * @property {1|-1} flip -1 = 左右を返す
 * @property {import("./strokes.mjs").SideIndex} side 撮影側の半身
 */

/** 元の画像の px → 脚の単位 @param {Layer} l */
export function toUnits(l, k, x, y) {
  return { x: (l.flip * (x - l.pin.x[k])) / l.unit, y: (y - l.pin.y[k]) / l.unit };
}

/** 元の画像の px → キャンバスの px @param {Layer} l @param {View} view */
export function mapper(l, k, view, W) {
  const S = W / (view.x1 - view.x0);
  return (/** @type {{ x: number, y: number }} */ p) => {
    const u = toUnits(l, k, p.x, p.y);
    return { x: (u.x - view.x0) * S, y: (u.y - view.y0) * S };
  };
}

/**
 * 2人の体がほぼ全部入る範囲。重ねる全コマの点（点数 0.3 以上）の 1〜99% の外側に余白を足し、縦横比を 1.25〜2 に収める。
 * 上（頭のてっぺん）と下（シートの下）は、点より外に体があるので余白を多めに取る。
 * @param {{ kA: number, kB: number }[]} pairs @param {Layer} A @param {Layer} B @returns {View}
 */
export function fitView(pairs, A, B) {
  const xs = [];
  const ys = [];
  const add = (/** @type {Layer} */ l, k) => {
    for (const q of l.frames[k].kp) {
      if (q[2] < 0.3) continue;
      const u = toUnits(l, k, q[0], q[1]);
      if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;
      xs.push(u.x);
      ys.push(u.y);
    }
  };
  for (const p of pairs) {
    add(A, p.kA);
    add(B, p.kB);
  }
  if (xs.length < 10) return { x0: -1.2, y0: -1.3, x1: 1.6, y1: 0.6 };
  xs.sort((m, n) => m - n);
  ys.sort((m, n) => m - n);
  const q = (/** @type {number[]} */ s, f) => s[Math.max(0, Math.min(s.length - 1, Math.floor(s.length * f)))];
  let x0 = q(xs, 0.01) - 0.14;
  let x1 = q(xs, 0.99) + 0.14;
  let y0 = q(ys, 0.01) - 0.24;
  let y1 = q(ys, 0.99) + 0.22;
  const w = x1 - x0;
  const h = y1 - y0;
  if (w / h > 2) {
    const d = (w / 2 - h) / 2;
    y0 -= d;
    y1 += d;
  } else if (w / h < 1.25) {
    const d = (h * 1.25 - w) / 2;
    x0 -= d;
    x1 += d;
  }
  return { x0, y0, x1, y1 };
}

/** 上下の表示で、2段のあいだに空ける幅（CSS の px） */
export const STACK_GAP = 4;

/** 上下の表示のキャンバスの高さ（段の縦横比 aspect、横幅 w、すき間込み）。段の高さは偶数にそろえる */
export function stackedHeight(w, aspect, dpr = 1) {
  return Math.round(w / aspect / 2) * 2 * 2 + Math.round(STACK_GAP * dpr);
}
