/* 点の列 → キャッチ・フィニッシュ・脚の長さ・コマの組み合わせ（純関数だけ。DOM を使わない）。
   点は COCO の17点。座標は元の動画の px、y は下向き。 */

/** @typedef {[number, number, number]} KP  x, y, 点数 */
/** @typedef {{ t: number, kp: KP[] }} PoseFrame  t は動画の時刻（秒） */
/** @typedef {"shoulder"|"elbow"|"wrist"|"hip"|"knee"|"ankle"} JointName */
/** @typedef {0|1} SideIndex  0 = 左半身、1 = 右半身 */
/** @typedef {{ c0: number, f: number, c1: number }} Cycle  キャッチ・フィニッシュ・次のキャッチの時刻（秒） */

const J = { shoulder: [5, 6], elbow: [7, 8], wrist: [9, 10], hip: [11, 12], knee: [13, 14], ankle: [15, 16] };

/** その半身の点の番号 @param {JointName} name @param {SideIndex} side */
export const jointIndex = (name, side) => J[name][side];

/** @param {PoseFrame} f @param {JointName} name @param {SideIndex} side */
export function joint(f, name, side) {
  const k = f.kp[J[name][side]];
  return { x: k[0], y: k[1], s: k[2] };
}

/** 撮影側の半身。腰・ひざ・足首・手首・肩の点数の合計が大きい側 @param {PoseFrame[]} frames @returns {SideIndex} */
export function cameraSide(frames) {
  let s0 = 0;
  let s1 = 0;
  for (const f of frames)
    for (const j of [J.hip, J.knee, J.ankle, J.wrist, J.shoulder]) {
      s0 += f.kp[j[0]][2];
      s1 += f.kp[j[1]][2];
    }
  return s0 >= s1 ? 0 : 1;
}

/** 漕ぐ向き。+1 = 足が画面の右、-1 = 左 @param {PoseFrame[]} frames @param {SideIndex} side @returns {1|-1} */
export function facing(frames, side) {
  let r = 0;
  for (const f of frames) r += Math.sign(joint(f, "ankle", side).x - joint(f, "hip", side).x);
  return r >= 0 ? 1 : -1;
}

/** 窓 w（奇数）の移動中央値 → 移動平均。NaN は飛ばす @param {number[]} xs */
export function smooth(xs, w = 5) {
  const h = w >> 1;
  const med = xs.map((_, i) => {
    const a = xs.slice(Math.max(0, i - h), i + h + 1).filter(Number.isFinite).sort((p, q) => p - q);
    return a.length ? a[a.length >> 1] : NaN;
  });
  return med.map((_, i) => {
    let s = 0;
    let n = 0;
    for (let k = i - h; k <= i + h; k++)
      if (k >= 0 && k < med.length && Number.isFinite(med[k])) {
        s += med[k];
        n++;
      }
    return n ? s / n : NaN;
  });
}

/** もも＋すねの長さ（px）の中央値。腰・ひざ・足首の点数がどれも 0.4 以上のコマだけ。無ければ NaN
    @param {PoseFrame[]} frames @param {SideIndex} side */
export function legLength(frames, side) {
  const v = [];
  for (const f of frames) {
    const h = joint(f, "hip", side);
    const k = joint(f, "knee", side);
    const a = joint(f, "ankle", side);
    if (h.s < 0.4 || k.s < 0.4 || a.s < 0.4) continue;
    v.push(Math.hypot(h.x - k.x, h.y - k.y) + Math.hypot(k.x - a.x, k.y - a.y));
  }
  v.sort((p, q) => p - q);
  return v.length ? v[v.length >> 1] : NaN;
}

/** 前後 half 秒でいちばん小さく、かつ全体の振れ幅の下から level 以内にある点の番号
    @param {number[]} sig @param {number[]} t */
function minima(sig, t, half, level) {
  const fin = sig.filter(Number.isFinite);
  if (!fin.length) return [];
  const lo = Math.min(...fin);
  const th = lo + level * (Math.max(...fin) - lo);
  const out = [];
  for (let i = 0; i < sig.length; i++) {
    if (!Number.isFinite(sig[i]) || sig[i] > th) continue;
    let best = true;
    for (let k = i - 1; k >= 0 && t[i] - t[k] <= half && best; k--) if (sig[k] < sig[i]) best = false;
    for (let k = i + 1; k < sig.length && t[k] - t[i] <= half && best; k++) if (sig[k] <= sig[i]) best = false;
    if (best) out.push(i);
  }
  return out;
}

/**
 * キャッチ = シートがいちばん足に近づく所（腰と足首の前後の距離が最小）。
 * フィニッシュ = 手がいちばん体に近づく所（腰に対する手首の前後が最小）。
 * どちらも体の中の距離なので、カメラが動いても変わらない。脚の長さで割るので人の大きさにもよらない。
 * @param {PoseFrame[]} frames @param {SideIndex} side @param {number} leg
 */
export function strokeEvents(frames, side, leg, minGap = 0.9) {
  const dir = facing(frames, side);
  const t = frames.map((f) => f.t);
  const seat = smooth(frames.map((f) => Math.abs(joint(f, "hip", side).x - joint(f, "ankle", side).x) / leg), 5);
  const hands = smooth(frames.map((f) => (dir * (joint(f, "wrist", side).x - joint(f, "hip", side).x)) / leg), 5);
  return { catches: minima(seat, t, minGap / 2, 0.3), finishes: minima(hands, t, minGap / 2, 0.3), seat, hands };
}

/** キャッチ → フィニッシュ1つ → 次のキャッチ がそろった1本の列（0.9〜6秒のものだけ）
    @param {PoseFrame[]} frames @param {{ catches: number[], finishes: number[] }} ev @returns {Cycle[]} */
export function cycles(frames, ev) {
  const t = frames.map((f) => f.t);
  const out = [];
  for (let k = 0; k + 1 < ev.catches.length; k++) {
    const c0 = t[ev.catches[k]];
    const c1 = t[ev.catches[k + 1]];
    const fin = ev.finishes.map((i) => t[i]).filter((x) => x > c0 && x < c1);
    if (fin.length === 1 && c1 - c0 > 0.9 && c1 - c0 < 6) out.push({ c0, f: fin[0], c1 });
  }
  return out;
}

/** 時刻 → 1本の中の位相（0 = キャッチ、drive = フィニッシュ、1 = 次のキャッチ） @param {Cycle} c */
export function phaseAtTime(c, t, drive) {
  return t <= c.f ? (drive * (t - c.c0)) / (c.f - c.c0) : drive + ((1 - drive) * (t - c.f)) / (c.c1 - c.f);
}

/** 時刻にいちばん近いコマの番号 @param {PoseFrame[]} frames */
export function nearestFrame(frames, t) {
  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (frames[m].t < t) lo = m;
    else hi = m;
  }
  return Math.abs(frames[lo].t - t) <= Math.abs(frames[hi].t - t) ? lo : hi;
}

/**
 * A の各本の時刻を、B の本の同じ位相の時刻へ写す。B の本は順に使い回す。
 * A はそのままの速さで流れ、B はドライブとリカバリーを別々に伸び縮みさせる（キャッチとフィニッシュが必ず重なる）。
 * @param {Cycle[]} A @param {Cycle[]} B @param {number} fps
 * @returns {{ tA: number, tB: number, phase: number, stroke: number, drive: number }[]}
 */
export function pairFrames(A, B, fps) {
  const out = [];
  if (!A.length || !B.length) return out;
  A.forEach((a, k) => {
    const b = B[k % B.length];
    const drive = (a.f - a.c0) / (a.c1 - a.c0);
    for (let t = a.c0; t < a.c1; t += 1 / fps) {
      const phase = phaseAtTime(a, t, drive);
      const tB = phase <= drive ? b.c0 + ((b.f - b.c0) * phase) / drive : b.f + ((b.c1 - b.f) * (phase - drive)) / (1 - drive);
      out.push({ tA: t, tB, phase, stroke: k, drive });
    }
  });
  return out;
}

/**
 * 画面に止める点の位置の列（なめらかにしたもの）。点数 0.2 未満のコマは使わない。
 * 前後8コマほどまでの短い欠けは、ならすときに埋まる。それより長い欠けは NaN のまま返す（埋めるのは plan.mjs の fillGaps）。
 * @param {PoseFrame[]} frames @param {JointName} name @param {SideIndex} side
 */
export function jointTrack(frames, name, side) {
  const pick = (/** @type {"x"|"y"} */ key) => frames.map((f) => (joint(f, name, side).s >= 0.2 ? joint(f, name, side)[key] : NaN));
  return { x: smooth(smooth(pick("x"), 5), 5), y: smooth(smooth(pick("y"), 5), 5) };
}

/**
 * 骨格の線と体の形に使う点を軽くならす。点数 0.2 未満の点は使わず、元の値のまま残す（点数も元のまま）。
 * @param {PoseFrame[]} frames @returns {PoseFrame[]}
 */
export function smoothKeypoints(frames, w = 3) {
  const out = frames.map((f) => ({ t: f.t, kp: f.kp.map((q) => /** @type {KP} */ ([q[0], q[1], q[2]])) }));
  if (!frames.length) return out;
  for (let j = 0; j < frames[0].kp.length; j++) {
    const sx = smooth(frames.map((f) => (f.kp[j][2] >= 0.2 ? f.kp[j][0] : NaN)), w);
    const sy = smooth(frames.map((f) => (f.kp[j][2] >= 0.2 ? f.kp[j][1] : NaN)), w);
    for (let i = 0; i < frames.length; i++)
      if (frames[i].kp[j][2] >= 0.2 && Number.isFinite(sx[i]) && Number.isFinite(sy[i])) {
        out[i].kp[j][0] = sx[i];
        out[i].kp[j][1] = sy[i];
      }
  }
  return out;
}
