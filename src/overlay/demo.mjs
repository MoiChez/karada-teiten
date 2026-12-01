/* 見本（?demo=1）。正解の分かる漕手を2人描き、動画もモデルも使わずに、重ねる・並べる・書き出すまでを確かめる。
   A は右向き・固定カメラ。B は左向き・小さめ・カメラが大きく揺れる（並走する艇から撮った動画のつもり）。 */

import { boxFromKeypoints, cropRect } from "./rtmpose.mjs";
import { rowerFrames } from "./demo-rower.mjs";

const W = 1280;
const H = 720;

/** @typedef {{ wall: string, line: string, rail: string, skin: string, skinFar: string, cloth: string, clothFar: string }} Look */

/** @param {CanvasRenderingContext2D} g @param {import("./strokes.mjs").PoseFrame} f @param {number} leg @param {0|1} near @param {{ x: number, y: number }} home @param {Look} look */
function drawScene(g, f, leg, near, home, look) {
  g.fillStyle = look.wall;
  g.fillRect(0, 0, W, H);
  /* 景色は足首と一緒に動かす（カメラの揺れ） */
  const ox = f.kp[15 + near][0] - home.x;
  const oy = f.kp[15 + near][1] - home.y;
  g.strokeStyle = look.line;
  g.lineWidth = 2;
  for (let x = -400; x < W + 400; x += 80) {
    g.beginPath();
    g.moveTo(x + ox, 0);
    g.lineTo(x + ox, H);
    g.stroke();
  }
  g.fillStyle = look.rail;
  g.fillRect(-400 + ox, home.y + oy + leg * 0.1, W + 800, leg * 0.06);
  const seg = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ w, /** @type {string} */ c) => {
    g.strokeStyle = c;
    g.lineWidth = w * leg;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(f.kp[a][0], f.kp[a][1]);
    g.lineTo(f.kp[b][0], f.kp[b][1]);
    g.stroke();
  };
  for (const s of [1 - near, near]) {
    const skin = s === near ? look.skin : look.skinFar;
    const cloth = s === near ? look.cloth : look.clothFar;
    seg(5 + s, 11 + s, 0.26, cloth);
    seg(11 + s, 13 + s, 0.16, cloth);
    seg(13 + s, 15 + s, 0.1, skin);
    seg(5 + s, 7 + s, 0.09, skin);
    seg(7 + s, 9 + s, 0.075, skin);
  }
  g.fillStyle = look.skin;
  g.beginPath();
  g.arc(f.kp[3 + near][0], f.kp[3 + near][1], leg * 0.12, 0, Math.PI * 2);
  g.fill();
}

/** @param {Parameters<typeof rowerFrames>[0]} o @param {Look} look */
async function build(o, look) {
  const r = rowerFrames(o);
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = /** @type {CanvasRenderingContext2D} */ (cv.getContext("2d"));
  const cc = document.createElement("canvas");
  const cg = /** @type {CanvasRenderingContext2D} */ (cc.getContext("2d"));
  /** @type {import("./pose-runner.mjs").PersonCrop[]} */
  const crops = [];
  for (const f of r.frames) {
    drawScene(g, f, o.leg, o.dir === 1 ? 1 : 0, o.ankle, look);
    const rect = cropRect(boxFromKeypoints(f.kp) ?? { x: 0, y: 0, w: W, h: H }, W, H);
    cc.width = Math.round(Math.min(880, rect.w));
    cc.height = Math.round((cc.width * rect.h) / rect.w);
    cg.drawImage(cv, rect.x, rect.y, rect.w, rect.h, 0, 0, cc.width, cc.height);
    const blob = /** @type {Blob} */ (await new Promise((res) => cc.toBlob((b) => res(b), "image/jpeg", 0.88)));
    crops.push({ blob, ...rect });
  }
  return { ...r, crops };
}

export async function makeDemo() {
  const a = await build(
    {
      leg: 230,
      dir: 1,
      ankle: { x: 860, y: 520 },
      strokes: [
        { drive: 0.9, rec: 1.7 },
        { drive: 0.9, rec: 1.6 },
        { drive: 0.95, rec: 1.7 },
      ],
      noise: 0.004,
      seed: 3,
    },
    { wall: "#e9e4d8", line: "#d6cfbf", rail: "#50555f", skin: "#c98f6b", skinFar: "#a87656", cloth: "#1f3f77", clothFar: "#182f58" },
  );
  const b = await build(
    {
      leg: 150,
      dir: -1,
      ankle: { x: 480, y: 470 },
      strokes: [
        { drive: 1.1, rec: 2.0 },
        { drive: 1.05, rec: 2.1 },
      ],
      catchLean: 14,
      swing: 46,
      sway: 24,
      noise: 0.004,
      seed: 9,
    },
    { wall: "#bcd3dd", line: "#a4c0cc", rail: "#e8e8e8", skin: "#d9a27e", skinFar: "#b98765", cloth: "#9a2f2f", clothFar: "#722323" },
  );
  return { a, b };
}
