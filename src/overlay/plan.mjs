/* 2本の解析結果 → 重ねるコマの組・大きさ・向き・止める点（純関数だけ）。 */

import { cameraSide, cycles, facing, jointIndex, jointTrack, legLength, nearestFrame, pairFrames, smoothKeypoints, strokeEvents } from "./strokes.mjs";
import { fitView } from "./view.mjs";
import { MAX_STROKES } from "./config.mjs";

/** @typedef {import("./strokes.mjs").PoseFrame} PoseFrame */
/** @typedef {"hip"|"shoulder"|"knee"|"ankle"} Anchor  画面に止める点 */
/** @typedef {{ kA: number, kB: number, phase: number, drive: number, stroke: number }} PlayPair  A と B のコマの番号 */
/** @typedef {{ frames: PoseFrame[], heightCm: number }} Source  heightCm が 0 なら身長を使わない */

/** 再生の細かさ（毎秒のコマ数） */
export const FPS = 30;
/** @type {Anchor[]} */
export const ANCHORS = ["hip", "shoulder", "knee", "ankle"];
/** @type {Record<Anchor, string>} */
export const ANCHOR_LABEL = { hip: "腰", shoulder: "肩", knee: "ひざ", ankle: "足首" };

export const ERROR_LEG = "脚（腰・ひざ・足首）がはっきり写るコマが少なく、大きさをそろえられませんでした。漕手を囲む四角や区間を選び直してください。";

/** @param {PoseFrame[]} frames */
export function prepare(frames) {
  const side = cameraSide(frames);
  const leg = legLength(frames, side);
  const events = strokeEvents(frames, side, leg);
  const pins = /** @type {Record<Anchor, { x: number[], y: number[] }>} */ (Object.fromEntries(ANCHORS.map((a) => [a, jointTrack(frames, a, side)])));
  return { side, leg, events, cyc: cycles(frames, events), pins, dir: facing(frames, side) };
}

/** その点が取れたコマの割合（重ねるコマのうち） */
function coverage(pin, ks) {
  if (!ks.length) return 0;
  return ks.filter((k) => Number.isFinite(pin.x[k]) && Number.isFinite(pin.y[k])).length / ks.length;
}

/** 重ね方を決める @param {Source} a @param {Source} b */
export function buildPlan(a, b) {
  const pa = prepare(a.frames);
  const pb = prepare(b.frames);
  if (!Number.isFinite(pa.leg) || !Number.isFinite(pb.leg)) return { ok: /** @type {const} */ (false), error: ERROR_LEG };
  const byHeight = a.heightCm > 0 && b.heightCm > 0;
  /** @type {PlayPair[]} */
  const pairs = pairFrames(pa.cyc.slice(0, MAX_STROKES), pb.cyc, FPS).map((p) => ({
    kA: nearestFrame(a.frames, p.tA),
    kB: nearestFrame(b.frames, p.tB),
    phase: p.phase,
    drive: p.drive,
    stroke: p.stroke,
  }));
  /* 止める点に選べるのは、重ねるコマの8割以上で A・B とも取れた点だけ（腰はいつでも選べる） */
  const usable = ANCHORS.filter((n) => n === "hip" || (coverage(pa.pins[n], pairs.map((p) => p.kA)) >= 0.8 && coverage(pb.pins[n], pairs.map((p) => p.kB)) >= 0.8));
  return {
    ok: /** @type {const} */ (true),
    pa,
    pb,
    pairs,
    /* 実寸: 同じ人なら脚の長さをそろえる。両方に身長が入っていれば、身長の比で B の大きさを変える */
    unitA: pa.leg,
    unitB: pb.leg * (byHeight ? a.heightCm / b.heightCm : 1),
    flip: /** @type {1|-1} */ (pa.dir === pb.dir ? 1 : -1),
    byHeight,
    usable,
  };
}

/** 取れなかったコマを、前後のコマの値で埋める（重ねる位置が飛ばないように） @param {number[]} a */
export function fillGaps(a) {
  const out = a.slice();
  for (let i = 1; i < out.length; i++) if (!Number.isFinite(out[i])) out[i] = out[i - 1];
  for (let i = out.length - 2; i >= 0; i--) if (!Number.isFinite(out[i])) out[i] = out[i + 1];
  return out;
}

/**
 * 描くための値。止める点は、固定に使う列と同じ値にそろえる（線と印がずれないように）。
 * @param {PoseFrame[]} src @param {ReturnType<typeof prepare>} p @param {Anchor} anchor @param {number} unit @param {1|-1} flip
 * @returns {import("./view.mjs").Layer}
 */
export function layerOf(src, p, anchor, unit, flip) {
  const frames = smoothKeypoints(src, 3);
  const pin = p.pins[anchor];
  const j = jointIndex(anchor, p.side);
  frames.forEach((f, i) => {
    if (Number.isFinite(pin.x[i]) && Number.isFinite(pin.y[i])) {
      f.kp[j][0] = pin.x[i];
      f.kp[j][1] = pin.y[i];
    }
  });
  return { frames, pin: { x: fillGaps(pin.x), y: fillGaps(pin.y) }, unit, flip, side: p.side };
}

/** 止める点に合わせた描く値と、表示の範囲。選べない点なら腰にする */
export function buildLayers(plan, a, b, /** @type {Anchor} */ anchor) {
  const use = plan.usable.includes(anchor) ? anchor : "hip";
  const A = layerOf(a.frames, plan.pa, use, plan.unitA, 1);
  const B = layerOf(b.frames, plan.pb, use, plan.unitB, plan.flip);
  return { anchor: use, A, B, view: fitView(plan.pairs, A, B) };
}
