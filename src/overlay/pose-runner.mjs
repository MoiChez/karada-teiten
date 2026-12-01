/* 動画の読み出しと姿勢推定（ブラウザ専用）。動画も点も端末の外へ出さない。
   元のツールから変えた所: モデルと推論の部品の場所（アプリに入っているものを使う）、点の数（Halpe 26 点の先頭の 17 点が COCO の 17 点と同じ並び）、
   画面を離れたときに手放す disposeWorker。ほかは元のまま（src/overlay/README.md） */

import { KEYPOINTS, boxFromKeypoints, cropFromBox, cropRect, decodeSimcc, makeInput } from "./rtmpose.mjs";

/** @typedef {{ blob: Blob, x: number, y: number, w: number, h: number }} PersonCrop  漕手のまわりの絵と、元の画像での範囲 */
/** @typedef {{ x: Float32Array, y: Float32Array }} SimccOut */

const asset = (/** @type {string} */ path) => new URL(`${import.meta.env.BASE_URL}${path}`, window.location.href);
/* 推論の部品（onnxruntime-web）の版を渡す。部品は public/vendor/ort-<版>/ に置く（scripts/copy-ort.mjs） */
const workerUrl = () => asset(`overlay/rtm-worker.mjs?ort=${__ORT_VERSION__}`);
const modelUrl = () => asset("models/rtmpose-m-halpe26.onnx");
/** モデルが出す点の数（Halpe 26）。使うのは先頭の KEYPOINTS（COCO 17）だけ */
const MODEL_POINTS = 26;

/* ---------------- モデルと推論のワーカー ---------------- */

/** @type {Promise<ArrayBuffer> | null} */
let modelBytes = null;
/** @type {Worker | null} */
let worker = null;
/** @type {Promise<void> | null} */
let ready = null;
let backend = "";
let nextId = 0;
let gpuGaveUp = false;
/** @type {Map<number, { resolve: (v: SimccOut) => void, reject: (e: Error) => void }>} */
const pending = new Map();
/** @type {(text: string) => void} */
let onStage = () => {};

/** いま使っている推論の方式（「GPU」か「CPU×スレッド数」） */
export const backendName = () => backend;
/** 準備の段階を知らせる先 @param {(text: string) => void} f */
export const setStageListener = (f) => {
  onStage = f;
};

/** モデル（約54MB）を、進み具合を出しながら1回だけ読む */
function loadModel() {
  modelBytes ??= (async () => {
    const r = await fetch(modelUrl());
    if (!r.ok || !r.body) throw new Error("姿勢推定のモデルを読めませんでした。通信を確かめて、もう一度お試しください。");
    const total = Number(r.headers.get("content-length")) || 55700000;
    const reader = r.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      onStage(`モデルを読み込んでいます ${Math.min(100, Math.round((got / total) * 100))}%（約${Math.round(total / 1e6)}MB・最初の1回だけ）`);
    }
    const all = new Uint8Array(got);
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.length;
    }
    return all.buffer;
  })();
  modelBytes.catch(() => {
    modelBytes = null;
  });
  return modelBytes;
}

/** @param {"auto"|"wasm"} force @returns {Promise<void>} */
async function startWorker(force) {
  const model = await loadModel();
  onStage("推論の部品を読み込んでいます");
  await new Promise((resolve, reject) => {
    const wk = new Worker(workerUrl(), { type: "module" });
    worker = wk;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    wk.onmessage = (e) => {
      const m = e.data;
      if (m.type === "stage") {
        onStage("推論の準備をしています");
        /* 部品を読み終えてから数える。遅い回線で読み込んでいる間は時間切れにしない */
        if (force === "auto") {
          clearTimeout(timer);
          timer = setTimeout(() => reject(new Error("timeout")), 25000);
        }
      } else if (m.type === "ready") {
        clearTimeout(timer);
        backend = m.backend;
        onStage("");
        resolve(undefined);
      } else if (m.type === "result") {
        pending.get(m.id)?.resolve({ x: m.x, y: m.y });
        pending.delete(m.id);
      } else if (m.type === "error") {
        if (m.id === undefined) {
          clearTimeout(timer);
          reject(new Error(m.message));
        } else {
          pending.get(m.id)?.reject(new Error(m.message));
          pending.delete(m.id);
        }
      }
    };
    wk.onerror = (e) => reject(new Error(e.message || "worker error"));
    wk.postMessage({ type: "init", model, force });
  });
}

/** ワーカーを用意する。GPU 版の準備が返らなければ CPU 版で作り直す（?backend=cpu を付けて開くと、最初から CPU 版） */
export function getWorker() {
  const force = new URLSearchParams(location.search).get("backend") === "cpu" ? "wasm" : "auto";
  if (force === "wasm") gpuGaveUp = true;
  ready ??= startWorker(force).catch((e) => {
    worker?.terminate();
    if (!modelBytes || force === "wasm") throw e;
    gpuGaveUp = true;
    return startWorker("wasm");
  });
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/** @param {Float32Array} input @returns {Promise<SimccOut>} */
function runOnce(input, batch, limitMs) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("timeout"));
    }, limitMs);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    /** @type {Worker} */ (worker).postMessage({ type: "run", id, input, batch }, [input.buffer]);
  });
}

/**
 * 推論する。返り値の x は batch×26×384、y は batch×26×512。
 * GPU 版が途中で返らなくなったら、その場で CPU 版に作り直し、同じ入力をもう一度推論する。
 * @param {Float32Array} input
 */
export async function runPose(input, batch = 1) {
  await getWorker();
  const copy = gpuGaveUp ? null : input.slice();
  const factor = Math.max(1, Math.ceil(batch / 2));
  try {
    return await runOnce(input, batch, (gpuGaveUp ? 30000 : 8000) * factor);
  } catch (e) {
    if (!copy) throw e;
    if (!gpuGaveUp) {
      gpuGaveUp = true;
      worker?.terminate();
      for (const p of pending.values()) p.reject(new Error("restart"));
      pending.clear();
      ready = startWorker("wasm");
    }
    await ready;
    return runOnce(copy, batch, 30000 * factor);
  }
}

/** 画面を離れたら、推論のワーカーとモデルを手放す（モデルと部品でメモリーを 100MB ほど使うため） */
export function disposeWorker() {
  worker?.terminate();
  worker = null;
  ready = null;
  modelBytes = null;
  backend = "";
  gpuGaveUp = false;
  for (const p of pending.values()) p.reject(new Error("disposed"));
  pending.clear();
}

/* ---------------- 動画 ---------------- */

/** 動画を開く（使い終わったら release する） @param {string} url @returns {Promise<HTMLVideoElement>} */
export function openVideo(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.addEventListener("loadedmetadata", () => resolve(v), { once: true });
    v.addEventListener("error", () => reject(new Error("この形式の動画は読めませんでした。MP4（H.264）に変えてから選び直してください。")), { once: true });
    v.src = url;
  });
}

/** 使い終わった動画の要素を手放す（同時に扱える動画の数に上限があるため必ず呼ぶ） @param {HTMLVideoElement} v */
export function release(v) {
  v.pause();
  v.removeAttribute("src");
  v.load();
}

/**
 * 狙うコマの頭ちょうどではなく、1/4 コマ（1/120 秒）だけ後ろへシークする。
 * 頭ちょうどだと小数の誤差で1つ前のコマが出る（毎秒30コマの動画で、60回中19回が前のコマだった）。
 */
export const SEEK_NUDGE = 0.25 / 30;
export const ANALYSIS_FPS = 30;

/** requestVideoFrameCallback がシークのあとに呼ばれるか（null = まだ分からない） @type {boolean | null} */
let rvfcWorks = null;
let rvfcMisses = 0;

/**
 * シークして、出たコマの本当の時刻（mediaTime）を返す。分からなければ null。
 * 完了の知らせが来ないことがあるので、2秒で打ち切って先へ進む。
 * @param {HTMLVideoElement} v @returns {Promise<number | null>}
 */
export function seekFrame(v, t) {
  return new Promise((resolve) => {
    const useRv = typeof v.requestVideoFrameCallback === "function" && rvfcWorks !== false;
    /** @type {number | null} */
    let media = null;
    let seeked = false;
    let done = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let late;
    const fin = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(late);
      v.removeEventListener("seeked", onSeeked);
      if (useRv && media === null && rvfcWorks === null && ++rvfcMisses >= 4) rvfcWorks = false;
      resolve(media);
    };
    const onSeeked = () => {
      seeked = true;
      if (media !== null || !useRv) fin();
      else late = setTimeout(fin, 150);
    };
    if (useRv)
      v.requestVideoFrameCallback((_now, meta) => {
        media = meta.mediaTime;
        rvfcWorks = true;
        if (seeked) fin();
      });
    v.addEventListener("seeked", onSeeked);
    const timer = setTimeout(fin, 2000);
    v.currentTime = Math.min(Math.max(0, t), Math.max(0, v.duration - 0.01));
  });
}

/**
 * 1人の漕手を、なぞった箱から追って姿勢を取り、漕手のまわりの絵も取っておく。
 * 1コマ先読みする（コマ k の推論を待たずに k+1 をシークして切り出す）。箱は2コマ前の点から作り直す。
 * @param {string} url
 * @param {{ start: number, end: number, box: import("./rtmpose.mjs").Box, maxSide?: number, quality?: number, signal?: AbortSignal }} o
 * @param {(p: number, msPerFrame: number) => void} onProgress
 * @returns {Promise<{ frames: import("./strokes.mjs").PoseFrame[], crops: PersonCrop[], vw: number, vh: number }>}
 */
export async function analyseSingle(url, o, onProgress) {
  if (!(o.end - o.start >= 1)) throw new Error("区間は1秒以上にしてください。");
  await getWorker();
  const v = await openVideo(url);
  const W = v.videoWidth;
  const H = v.videoHeight;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = /** @type {CanvasRenderingContext2D} */ (cv.getContext("2d", { willReadFrequently: true }));
  const ccv = document.createElement("canvas");
  const cctx = /** @type {CanvasRenderingContext2D} */ (ccv.getContext("2d"));
  const maxSide = o.maxSide ?? 880;
  const quality = o.quality ?? 0.88;
  let box = o.box;
  /** @type {import("./strokes.mjs").PoseFrame[]} */
  const frames = [];
  /** @type {PersonCrop[]} */
  const crops = [];
  const n = Math.max(1, Math.floor((o.end - o.start) * ANALYSIS_FPS));
  const t0 = performance.now();
  let kNow = 0;
  /** @type {number | null} */
  let lastMedia = null;
  /** @type {{ t: number, crop: import("./rtmpose.mjs").CropFrame, job: Promise<SimccOut> } | null} */
  let inflight = null;

  const finish = async () => {
    if (!inflight) return;
    const { t, crop, job } = inflight;
    inflight = null;
    /** @type {import("./strokes.mjs").KP[]} */
    let kp;
    try {
      const out = await job;
      kp = decodeSimcc(out.x, out.y, crop, MODEL_POINTS).slice(0, KEYPOINTS);
    } catch {
      kp = Array.from({ length: KEYPOINTS }, () => /** @type {import("./strokes.mjs").KP} */ ([0, 0, 0]));
    }
    frames.push({ t, kp });
    const nb = boxFromKeypoints(kp);
    if (nb) box = { x: 0.6 * nb.x + 0.4 * box.x, y: 0.6 * nb.y + 0.4 * box.y, w: 0.6 * nb.w + 0.4 * box.w, h: 0.6 * nb.h + 0.4 * box.h };
    onProgress(Math.min(1, (kNow + 1) / n), (performance.now() - t0) / frames.length);
  };

  try {
    for (let k = 0; k < n; k++) {
      if (o.signal?.aborted) throw new DOMException("中止しました", "AbortError");
      kNow = k;
      const target = o.start + k / ANALYSIS_FPS;
      const media = await seekFrame(v, target + SEEK_NUDGE);
      /* 前と同じコマ（元の動画が毎秒30コマより少ない）は解析しない */
      if (media !== null && lastMedia !== null && Math.abs(media - lastMedia) < 1e-4) continue;
      lastMedia = media;
      const t = media ?? target;
      ctx.drawImage(v, 0, 0);

      /* 再生用の絵: 漕手のまわりを元の細かさのまま（長い辺 maxSide px まで） */
      const rect = cropRect(box, W, H);
      const s = Math.min(1, maxSide / Math.max(rect.w, rect.h));
      const cw = Math.max(1, Math.round(rect.w * s));
      const ch = Math.max(1, Math.round(rect.h * s));
      if (ccv.width !== cw || ccv.height !== ch) {
        ccv.width = cw;
        ccv.height = ch;
      }
      cctx.imageSmoothingQuality = "high";
      cctx.drawImage(cv, rect.x, rect.y, rect.w, rect.h, 0, 0, cw, ch);
      /** @type {Promise<Blob | null>} */
      const picture = new Promise((r) => ccv.toBlob((b) => r(b), "image/jpeg", quality));

      /* 推論の入力: 必要な範囲だけ読み出す */
      const crop = cropFromBox(box);
      const x0 = Math.max(0, Math.floor(crop.cx - crop.sw / 2) - 2);
      const y0 = Math.max(0, Math.floor(crop.cy - crop.sh / 2) - 2);
      const x1 = Math.min(W, Math.ceil(crop.cx + crop.sw / 2) + 2);
      const y1 = Math.min(H, Math.ceil(crop.cy + crop.sh / 2) + 2);
      /** @type {Promise<SimccOut>} */
      let job;
      if (x1 - x0 > 8 && y1 - y0 > 8) {
        const id = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
        job = runPose(makeInput({ w: id.width, h: id.height, data: id.data, ch: 4 }, { ...crop, cx: crop.cx - x0, cy: crop.cy - y0 }));
      } else job = Promise.reject(new Error("box outside"));
      job.catch(() => undefined);
      await finish();
      inflight = { t, crop, job };
      const blob = await picture;
      if (!blob) throw new Error("動画のコマを画像にできませんでした。");
      crops.push({ blob, ...rect });
    }
    await finish();
  } finally {
    release(v);
  }
  return { frames, crops, vw: W, vh: H };
}
