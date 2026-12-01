/* 見本の漕手（純関数だけ）。正解の分かる点の列を作り、計算と描き方を、動画もモデルも使わずに確かめる。 */

/** @typedef {import("./strokes.mjs").PoseFrame} PoseFrame */

const ease = (/** @type {number} */ x) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};
const rad = (/** @type {number} */ d) => (d * Math.PI) / 180;

/** 2点から長さ la・lb で届く関節（bend の符号で曲がる側を選ぶ） */
function twoBone(a, b, la, lb, bend) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  const d = Math.min(l, la + lb - 1e-6);
  const p = (la * la - lb * lb + d * d) / (2 * d);
  const q = Math.sqrt(Math.max(0, la * la - p * p)) * bend;
  return { x: a.x + (dx / l) * p - (dy / l) * q, y: a.y + (dy / l) * p + (dx / l) * q };
}

/** 1本の中の姿勢。ドライブなら u（0〜1）、リカバリーなら v（0〜1）を渡す。足首が原点・足の向きが +x・脚の長さが 1・y は下向き
    @param {number | null} u @param {number | null} v @param {number} catchLean キャッチの上体の前傾（度） @param {number} swing 上体を振る大きさ（度） */
function pose(u, v, catchLean, swing) {
  const seat = v === null ? ease((u ?? 0) / 0.8) : 1 - ease((v - 0.4) / 0.6);
  const body = v === null ? ease(((u ?? 0) - 0.25) / 0.75) : 1 - ease((v - 0.15) / 0.45);
  const arms = v === null ? ease(((u ?? 0) - 0.45) / 0.55) : 1 - ease(v / 0.35);
  const hip = { x: -(0.34 + 0.58 * seat), y: -0.1 };
  const lean = rad(catchLean - swing * body);
  const shoulder = { x: hip.x + 0.72 * Math.sin(lean), y: hip.y - 0.72 * Math.cos(lean) };
  const reach = 0.74 - 0.38 * arms;
  const down = rad(20 + 30 * arms);
  const wrist = { x: shoulder.x + reach * Math.cos(down), y: shoulder.y + reach * Math.sin(down) };
  const ankle = { x: 0, y: 0 };
  return {
    hip,
    shoulder,
    wrist,
    ankle,
    knee: twoBone(hip, ankle, 0.5, 0.5, -1),
    elbow: twoBone(shoulder, wrist, 0.4, 0.4, 1),
    head: { x: shoulder.x + 0.3 * Math.sin(lean) + 0.03, y: shoulder.y - 0.3 * Math.cos(lean) },
  };
}

/** 繰り返せる乱数 @param {number} seed */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * @param {object} o
 * @param {number} o.leg 脚の長さ（px）
 * @param {1|-1} o.dir 漕ぐ向き（+1 = 足が右）
 * @param {{ x: number, y: number }} o.ankle 足首の位置（px）
 * @param {{ drive: number, rec: number }[]} o.strokes 1本ごとのドライブとリカバリー（秒）
 * @param {number} [o.catchLean] キャッチの上体の前傾（度）
 * @param {number} [o.swing] 上体を振る大きさ（度）
 * @param {number} [o.fps]
 * @param {number} [o.sway] カメラの揺れ（px）
 * @param {number} [o.noise] 点の震え（脚の長さに対する割合）
 * @param {number} [o.outliers] 外れる点の割合
 * @param {number} [o.hideAnkle] 足首が隠れるコマの割合
 * @param {number} [o.seed]
 * @returns {{ frames: PoseFrame[], catches: number[], finishes: number[] }} catches・finishes は正解の時刻（秒）
 */
export function rowerFrames(o) {
  const fps = o.fps ?? 30;
  const r = rng(o.seed ?? 1);
  const at = (/** @type {number | null} */ u, /** @type {number | null} */ v) => pose(u, v, o.catchLean ?? 28, o.swing ?? 50);
  const lead = 0.8;
  /** @type {number[]} */
  const catches = [];
  /** @type {number[]} */
  const finishes = [];
  let t = lead;
  for (const s of o.strokes) {
    catches.push(t);
    finishes.push(t + s.drive);
    t += s.drive + s.rec;
  }
  catches.push(t);
  const last = o.strokes[o.strokes.length - 1];
  const near = o.dir === 1 ? 1 : 0;
  /** @type {PoseFrame[]} */
  const frames = [];
  for (let i = 0; i / fps < t + 0.5; i++) {
    const time = i / fps;
    let p;
    if (time < lead) p = at(null, 1 - (lead - time) / o.strokes[0].rec);
    else if (time >= t) p = at((time - t) / last.drive, null);
    else {
      const k = catches.findLastIndex((c) => c <= time);
      const s = o.strokes[k];
      const e = time - catches[k];
      p = e <= s.drive ? at(e / s.drive, null) : at(null, (e - s.drive) / s.rec);
    }
    const sx = (o.sway ?? 0) * (Math.sin(time * 2.1) + 0.6 * Math.sin(time * 5.3));
    const sy = (o.sway ?? 0) * 0.7 * Math.sin(time * 3.4 + 1);
    /** @type {import("./strokes.mjs").KP[]} */
    const kp = Array.from({ length: 17 }, () => [0, 0, 0]);
    const put = (/** @type {number} */ j, /** @type {{ x: number, y: number }} */ q, /** @type {number} */ far, /** @type {number} */ score) => {
      let x = o.ankle.x + sx + o.dir * (q.x + far * 0.04) * o.leg;
      const y = o.ankle.y + sy + (q.y - far * 0.03) * o.leg + (r() - 0.5) * 2 * (o.noise ?? 0) * o.leg;
      x += (r() - 0.5) * 2 * (o.noise ?? 0) * o.leg;
      if (r() < (o.outliers ?? 0)) x += (r() - 0.5) * o.leg;
      kp[j] = [x, y, score];
    };
    for (const s of [0, 1]) {
      const far = s === near ? 0 : 1;
      const sc = far ? 0.5 : 0.85;
      put(1 + s, { x: p.head.x + 0.09, y: p.head.y - 0.02 }, far, sc);
      put(3 + s, { x: p.head.x - 0.02, y: p.head.y }, far, sc);
      put(5 + s, p.shoulder, far, sc);
      put(7 + s, p.elbow, far, sc);
      put(9 + s, p.wrist, far, sc);
      put(11 + s, p.hip, far, sc);
      put(13 + s, p.knee, far, sc);
      put(15 + s, p.ankle, far, r() < (o.hideAnkle ?? 0) ? 0.05 : sc);
    }
    put(0, { x: p.head.x + 0.12, y: p.head.y + 0.02 }, 0, 0.85);
    frames.push({ t: time, kp });
  }
  return { frames, catches, finishes };
}
