// 手順書（video-overlay.md）の計算の検査 18 件を、そのまま Vitest で動かす（動画もモデルもブラウザも使わない）
import { test } from "vitest";
import assert from "node:assert/strict";
import { cycles, cameraSide, facing, joint, jointIndex, legLength, nearestFrame, pairFrames, smooth, strokeEvents } from "../src/overlay/strokes.mjs";
import { INPUT_H, INPUT_W, boxFromKeypoints, cropFromBox, cropRect, decodeSimcc, makeInput } from "../src/overlay/rtmpose.mjs";
import { ERROR_LEG, buildLayers, buildPlan, fillGaps, prepare } from "../src/overlay/plan.mjs";
import { mapper, stackedHeight } from "../src/overlay/view.mjs";
import { rowerFrames } from "../src/overlay/demo-rower.mjs";

const STROKES = [
  { drive: 0.9, rec: 1.7 },
  { drive: 0.9, rec: 1.6 },
  { drive: 0.95, rec: 1.7 },
];
const base = { leg: 220, dir: /** @type {1|-1} */ (1), ankle: { x: 800, y: 500 }, strokes: STROKES };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} ${a} と ${b} の差が ${tol} を超えました`);

function checkEvents(o, tol) {
  const r = rowerFrames(o);
  const p = prepare(r.frames);
  const c = p.events.catches.map((i) => r.frames[i].t);
  const f = p.events.finishes.map((i) => r.frames[i].t);
  for (const t of r.catches) assert.ok(c.some((x) => Math.abs(x - t) <= tol), `キャッチ ${t} 秒が見つかりません（${c.map((x) => x.toFixed(2))}）`);
  for (const t of r.finishes) assert.ok(f.some((x) => Math.abs(x - t) <= tol), `フィニッシュ ${t} 秒が見つかりません（${f.map((x) => x.toFixed(2))}）`);
  assert.equal(p.cyc.length, o.strokes.length, "本数");
  return { r, p };
}

test("キャッチとフィニッシュ: 右向き・左向き・大きさ・揺れ・震えによらず 0.1 秒以内で見つかる", () => {
  checkEvents(base, 0.1);
  checkEvents({ ...base, dir: -1 }, 0.1);
  checkEvents({ ...base, leg: 96 }, 0.1);
  checkEvents({ ...base, sway: 60 }, 0.1);
  checkEvents({ ...base, noise: 0.006, seed: 7 }, 0.1);
  checkEvents({ ...base, noise: 0.004, outliers: 0.01, seed: 5 }, 0.1);
});

test("カメラの揺れは、時刻を変えない", () => {
  const still = prepare(rowerFrames(base).frames).events;
  const moving = prepare(rowerFrames({ ...base, sway: 80 }).frames).events;
  assert.deepEqual(moving.catches, still.catches);
  assert.deepEqual(moving.finishes, still.finishes);
});

test("撮影側の半身・向き・脚の長さ", () => {
  const r = rowerFrames(base).frames;
  const l = rowerFrames({ ...base, dir: -1 }).frames;
  assert.equal(cameraSide(r), 1);
  assert.equal(cameraSide(l), 0);
  assert.equal(facing(r, 1), 1);
  assert.equal(facing(l, 0), -1);
  near(legLength(r, 1), 220, 1, "脚の長さ");
  assert.ok(Number.isNaN(legLength(rowerFrames({ ...base, hideAnkle: 1 }).frames, 1)));
});

test("1本の列: キャッチの間にフィニッシュがちょうど1つのときだけ数える", () => {
  const frames = Array.from({ length: 200 }, (_, i) => ({ t: i / 30, kp: [] }));
  assert.equal(cycles(frames, { catches: [0, 80, 160], finishes: [30, 110] }).length, 2);
  assert.equal(cycles(frames, { catches: [0, 80], finishes: [20, 40] }).length, 0);
  assert.equal(cycles(frames, { catches: [0, 20], finishes: [10] }).length, 0, "0.9秒より短い");
});

test("時間合わせ: A のキャッチとフィニッシュの瞬間は、B のキャッチとフィニッシュの瞬間になる", () => {
  const A = [{ c0: 1, f: 1.9, c1: 3.6 }];
  const B = [{ c0: 10, f: 11.2, c1: 13.1 }];
  const ps = pairFrames(A, B, 1000);
  near(ps[0].tB, 10, 1e-9);
  const atF = ps.reduce((m, p) => (Math.abs(p.tA - 1.9) < Math.abs(m.tA - 1.9) ? p : m));
  near(atF.tB, 11.2, 0.003);
  near(ps[ps.length - 1].tB, 13.1, 0.003);
  for (let i = 1; i < ps.length; i++) assert.ok(ps[i].tB > ps[i - 1].tB, "B の時刻は戻らない");
  assert.equal(pairFrames([...A, { c0: 3.6, f: 4.5, c1: 6.2 }], B, 30).at(-1)?.stroke, 1, "B の本は使い回す");
});

test("ならし: 外れた1コマを消し、NaN をまたぐ", () => {
  const xs = Array(21).fill(5);
  xs[10] = 100;
  assert.ok(smooth(xs, 5).every((v) => v === 5));
  const ys = Array(21).fill(5);
  ys[3] = NaN;
  assert.ok(smooth(ys, 5).every((v) => v === 5));
  assert.deepEqual(fillGaps([NaN, 1, NaN, 3, NaN]), [1, 1, 1, 3, 3]);
  assert.equal(nearestFrame([{ t: 0, kp: [] }, { t: 1, kp: [] }, { t: 2, kp: [] }], 1.4), 1);
});

test("RTMPose の前処理: 1.25 倍・192:256 で切り出し、画像の外は黒", () => {
  const c = cropFromBox({ x: 100, y: 50, w: 100, h: 100 });
  near(c.sw / c.sh, 192 / 256, 1e-9);
  near(c.sh, (100 * 1.25) / (192 / 256), 1e-9);
  assert.deepEqual([c.cx, c.cy], [150, 100]);
  const img = { w: 400, h: 400, ch: 4, data: new Uint8ClampedArray(400 * 400 * 4).fill(200) };
  const t = makeInput(img, { cx: 200, cy: 200, sw: 192, sh: 256 });
  assert.equal(t.length, 3 * INPUT_W * INPUT_H);
  near(t[0], (200 - 123.675) / 58.395, 1e-5);
  near(t[INPUT_W * INPUT_H], (200 - 116.28) / 57.12, 1e-5);
  near(makeInput(img, { cx: -500, cy: -500, sw: 192, sh: 256 })[0], (0 - 123.675) / 58.395, 1e-5);
});

test("RTMPose の後処理: いちばん大きい位置を、サブピクセルで元の画像の座標に戻す", () => {
  const X = new Float32Array(17 * 384);
  const Y = new Float32Array(17 * 512);
  for (let k = 0; k < 17; k++) {
    X.set([0.5, 1, 0.5], k * 384 + 199);
    Y.set([0.4, 0.9, 0.8], k * 512 + 299);
  }
  const kp = decodeSimcc(X, Y, { cx: 300, cy: 400, sw: 192, sh: 256 });
  assert.equal(kp.length, 17);
  near(kp[0][0], 300 - 96 + 100, 1e-6, "x");
  assert.ok(kp[0][1] > 400 - 128 + 150 && kp[0][1] < 400 - 128 + 150.5, "y は大きい隣の側へ寄る");
  near(kp[0][2], 0.9, 1e-6, "点数は小さい方");
});

test("追う箱と、再生用に取っておく範囲", () => {
  const f = rowerFrames(base).frames[0];
  const b = boxFromKeypoints(f.kp);
  assert.ok(b && b.w > 0 && b.h > 0);
  assert.equal(boxFromKeypoints(f.kp.map((q) => [q[0], q[1], 0.1])), null);
  const r = cropRect({ x: 1200, y: 600, w: 200, h: 100 }, 1280, 720);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1280 && r.y + r.h <= 720);
});

const pair = (oa = {}, ob = {}) => {
  const a = { frames: rowerFrames({ ...base, noise: 0.004, ...oa }).frames, heightCm: 0 };
  const b = { frames: rowerFrames({ ...base, leg: 150, dir: -1, sway: 40, noise: 0.004, seed: 11, ...ob }).frames, heightCm: 0 };
  return { a, b };
};

test("重ね方: 向きが逆なら左右を返し、大きさは脚の長さ、身長が両方あれば身長の比", () => {
  const { a, b } = pair();
  const p = buildPlan(a, b);
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.equal(p.flip, -1);
  near(p.unitB, 150, 2);
  assert.deepEqual(p.usable, ["hip", "shoulder", "knee", "ankle"]);
  const q = buildPlan({ ...a, heightCm: 180 }, { ...b, heightCm: 160 });
  assert.ok(q.ok && q.byHeight);
  if (q.ok) near(q.unitB, (150 * 180) / 160, 2.5, "背の低い B は小さく映る");
  const only = buildPlan({ ...a, heightCm: 180 }, b);
  assert.ok(only.ok && !only.byHeight, "片方だけの身長は使わない");
});

test("脚が写らない動画は、断る文を返す", () => {
  const { a, b } = pair({}, { hideAnkle: 1 });
  const p = buildPlan(a, b);
  assert.deepEqual(p.ok ? null : p.error, ERROR_LEG);
});

test("写りの足りない点は、止める点に選べない（腰はいつでも選べる）", () => {
  const { a, b } = pair();
  for (const f of b.frames) if (f.t % 2 < 1.6) f.kp[jointIndex("shoulder", 0)] = [0, 0, 0];
  const p = buildPlan(a, b);
  assert.ok(p.ok);
  if (p.ok) {
    assert.deepEqual(p.usable, ["hip", "knee", "ankle"]);
    assert.equal(buildLayers(p, a, b, "shoulder").anchor, "hip", "選べない点なら腰にする");
  }
});

for (const anchor of /** @type {const} */ (["hip", "shoulder", "knee", "ankle"]))
  test(`止める点（${anchor}）は、全コマで2人とも画面の同じ点にある`, () => {
    const { a, b } = pair();
    const p = buildPlan(a, b);
    assert.ok(p.ok);
    if (!p.ok) return;
    const { A, B, view } = buildLayers(p, a, b, anchor);
    const W = 1280;
    const S = W / (view.x1 - view.x0);
    for (const q of p.pairs)
      for (const [l, k, side] of /** @type {const} */ ([
        [A, q.kA, p.pa.side],
        [B, q.kB, p.pb.side],
      ])) {
        const at = mapper(l, k, view, W)(joint(l.frames[k], anchor, side));
        near(at.x, -view.x0 * S, 1e-6, "x");
        near(at.y, -view.y0 * S, 1e-6, "y");
      }
    assert.equal(jointIndex("hip", 1), 12);
  });

test("向きを返したあとは、2人の足が同じ側にある", () => {
  const { a, b } = pair();
  const p = buildPlan(a, b);
  assert.ok(p.ok);
  if (!p.ok) return;
  const { A, B, view } = buildLayers(p, a, b, "hip");
  const q = p.pairs[0];
  const ax = mapper(A, q.kA, view, 1000)(joint(A.frames[q.kA], "ankle", p.pa.side)).x;
  const bx = mapper(B, q.kB, view, 1000)(joint(B.frames[q.kB], "ankle", p.pb.side)).x;
  const pin = (-view.x0 * 1000) / (view.x1 - view.x0);
  assert.ok(ax > pin && bx > pin);
});

test("表示の範囲は縦横比 1.25〜2 に収まり、2段の高さはそろう", () => {
  const { a, b } = pair();
  const p = buildPlan(a, b);
  assert.ok(p.ok);
  if (!p.ok) return;
  const v = buildLayers(p, a, b, "hip").view;
  const r = (v.x1 - v.x0) / (v.y1 - v.y0);
  assert.ok(r >= 1.25 - 1e-9 && r <= 2 + 1e-9, `縦横比 ${r}`);
  for (const w of [390, 777, 1080]) assert.equal((stackedHeight(w, r, 2) - 8) % 4, 0, "段の高さは偶数");
});
