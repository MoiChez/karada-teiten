/* RTMPose-m（256×192・COCO 17点）の前処理と後処理（純関数だけ）。
   - 入力: 1×3×256×192、RGB、下の平均と標準偏差で正規化。人を囲む箱を 1.25 倍に広げ、縦横比 192:256 にそろえて切り出す。
   - 出力: SimCC（x は 384 刻み、y は 512 刻み＝入力の2倍の細かさ）。いちばん大きい位置 ÷ 2 が切り出しの中の座標。 */

/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** @typedef {{ cx: number, cy: number, sw: number, sh: number }} CropFrame  中心と大きさ（元の画像の px） */

export const INPUT_W = 192;
export const INPUT_H = 256;
export const KEYPOINTS = 17;
const MEAN = [123.675, 116.28, 103.53];
const STD = [58.395, 57.12, 57.375];

/** 箱 → 切り出す枠（1.25 倍・縦横比 192:256） @param {Box} b @returns {CropFrame} */
export function cropFromBox(b, padding = 1.25) {
  let sw = b.w * padding;
  let sh = b.h * padding;
  const aspect = INPUT_W / INPUT_H;
  if (sw > sh * aspect) sh = sw / aspect;
  else sw = sh * aspect;
  return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, sw, sh };
}

/**
 * 画像から切り出して、入力のテンソル（NCHW・正規化済み）にする（両線形補間。画像の外は黒）。
 * @param {{ w: number, h: number, data: Uint8Array | Uint8ClampedArray, ch: number }} img @param {CropFrame} c
 */
export function makeInput(img, c) {
  const W = INPUT_W;
  const H = INPUT_H;
  const out = new Float32Array(3 * W * H);
  const sx = c.sw / W;
  const sy = c.sh / H;
  const x0 = c.cx - c.sw / 2;
  const y0 = c.cy - c.sh / 2;
  for (let v = 0; v < H; v++) {
    const y = y0 + (v + 0.5) * sy - 0.5;
    for (let u = 0; u < W; u++) {
      const x = x0 + (u + 0.5) * sx - 0.5;
      const o = v * W + u;
      if (x < 0 || y < 0 || x > img.w - 1 || y > img.h - 1) {
        for (let k = 0; k < 3; k++) out[k * W * H + o] = (0 - MEAN[k]) / STD[k];
        continue;
      }
      const xi = Math.min(img.w - 2, x | 0);
      const yi = Math.min(img.h - 2, y | 0);
      const fx = x - xi;
      const fy = y - yi;
      const i00 = (yi * img.w + xi) * img.ch;
      const i01 = i00 + img.ch;
      const i10 = i00 + img.w * img.ch;
      const i11 = i10 + img.ch;
      for (let k = 0; k < 3; k++) {
        const p = (img.data[i00 + k] * (1 - fx) + img.data[i01 + k] * fx) * (1 - fy) + (img.data[i10 + k] * (1 - fx) + img.data[i11 + k] * fx) * fy;
        out[k * W * H + o] = (p - MEAN[k]) / STD[k];
      }
    }
  }
  return out;
}

/** いちばん大きい位置と、その両隣に放物線を当てたサブピクセルの位置 @param {Float32Array} arr */
function peak(arr, base, n) {
  let b = 0;
  let v = -Infinity;
  for (let i = 0; i < n; i++)
    if (arr[base + i] > v) {
      v = arr[base + i];
      b = i;
    }
  if (b <= 0 || b >= n - 1) return { pos: b, v };
  const a = arr[base + b - 1];
  const d = arr[base + b + 1];
  const den = a - 2 * v + d;
  return { pos: den < 0 ? b + Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / den)) : b, v };
}

/**
 * SimCC の出力（x: K×384、y: K×512）→ 元の画像の座標の点。点数は x と y の最大値の小さい方。
 * @param {Float32Array} simx @param {Float32Array} simy @param {CropFrame} c
 * @returns {import("./strokes.mjs").KP[]}
 */
export function decodeSimcc(simx, simy, c, K = KEYPOINTS) {
  const nx = simx.length / K;
  const ny = simy.length / K;
  /** @type {import("./strokes.mjs").KP[]} */
  const out = [];
  for (let k = 0; k < K; k++) {
    const px = peak(simx, k * nx, nx);
    const py = peak(simy, k * ny, ny);
    out.push([
      c.cx - c.sw / 2 + ((px.pos / (nx / INPUT_W) + 0.5) * c.sw) / INPUT_W - 0.5,
      c.cy - c.sh / 2 + ((py.pos / (ny / INPUT_H) + 0.5) * c.sh) / INPUT_H - 0.5,
      Math.min(px.v, py.v),
    ]);
  }
  return out;
}

/** 点から次のコマの人の箱を作る（点の外接矩形を少し広げる。はっきり写る点が6つ未満なら null）
    @param {import("./strokes.mjs").KP[]} kp @returns {Box | null} */
export function boxFromKeypoints(kp, minScore = 0.3, margin = 0.12) {
  const g = kp.filter((p) => p[2] >= minScore);
  if (g.length < 6) return null;
  const xs = g.map((p) => p[0]);
  const ys = g.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0;
  const h = Math.max(...ys) - y0;
  return { x: x0 - w * margin, y: y0 - h * margin, w: w * (1 + 2 * margin), h: h * (1 + 2 * margin) };
}

/**
 * 再生用に取っておく範囲: 追っている箱の長い辺の 1.7 倍の正方形。画面の端では内側へずらす。
 * @param {Box} box @returns {Box}
 */
export function cropRect(box, W, H) {
  const side = Math.max(box.w, box.h) * 1.7;
  const w = Math.min(W, side);
  const h = Math.min(H, side);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return { x: Math.max(0, Math.min(W - w, cx - w / 2)), y: Math.max(0, Math.min(H - h, cy - h / 2)), w, h };
}
