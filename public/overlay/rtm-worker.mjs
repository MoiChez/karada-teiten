/* 姿勢推定の推論ワーカー（onnxruntime-web 1.31.1）。画面を止めずに推論する。
   - GPU（WebGPU）が使えれば GPU 版、使えなければ CPU（WASM）版。GPU 版の部品は約29MB、CPU 版は約15MB なので、使う方だけ読む。
   - 受け取る: { type: "init", model: ArrayBuffer, force: "auto" | "wasm" } / { type: "run", id, input: Float32Array, batch }
   - 返す:     { type: "stage", stage: "create" }（部品を読み終えた）/ { type: "ready", backend }
               / { type: "result", id, x, y } / { type: "error", id?, message } */

/* 部品は ../vendor/ort-<版>/（scripts/copy-ort.mjs が node_modules から置く）。版は呼び出し側が ?ort= で渡す */
const VERSION = new URL(import.meta.url).searchParams.get("ort") ?? "";
const ORT = new URL(`../vendor/ort-${VERSION}/`, import.meta.url).href;

let ort = null;
let session = null;
let backend = "";

/** 部品（wasm）を先に読み切る。読み込みの時間と、GPU の準備の時間を分けて数えるため */
async function runtime(entry, wasm) {
  const mod = await import(ORT + entry);
  mod.env.logLevel = "error";
  mod.env.wasm.wasmPaths = ORT;
  const r = await fetch(ORT + wasm);
  if (!r.ok) throw new Error(`${wasm} を読めませんでした（${r.status}）`);
  mod.env.wasm.wasmBinary = await r.arrayBuffer();
  self.postMessage({ type: "stage", stage: "create" });
  return mod;
}

/** 試しに1回推論する。GPU が使えるように見えて実際には返らない環境があり、そのときは呼び出し側が時間切れで CPU 版に作り直す */
async function warmup() {
  await session.run({ input: new ort.Tensor("float32", new Float32Array(3 * 256 * 192), [1, 3, 256, 192]) });
}

async function load(model, force) {
  if (force !== "wasm" && navigator.gpu) {
    try {
      ort = await runtime("ort.webgpu.min.mjs", "ort-wasm-simd-threaded.asyncify.wasm");
      session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["webgpu"], logSeverityLevel: 3 });
      await warmup();
      backend = "GPU";
      return;
    } catch {
      session = null;
    }
  }
  ort = await runtime("ort.wasm.min.mjs", "ort-wasm-simd-threaded.wasm");
  /* 複数スレッドは SharedArrayBuffer が使えるとき（COOP・COEP のヘッダーが付いた配信）だけ */
  const threads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.numThreads = threads;
  session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"], logSeverityLevel: 3 });
  await warmup();
  backend = `CPU×${threads}`;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      await load(m.model, m.force);
      self.postMessage({ type: "ready", backend });
    } else if (m.type === "run") {
      if (!session) throw new Error("not initialized");
      const batch = m.batch || 1;
      const r = await session.run({ input: new ort.Tensor("float32", m.input, [batch, 3, 256, 192]) });
      const x = r.simcc_x.data;
      const y = r.simcc_y.data;
      self.postMessage({ type: "result", id: m.id, x, y }, [x.buffer, y.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: m.id, message: String(err?.message ?? err) });
  }
};
