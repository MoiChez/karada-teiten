// 動画を重ねる画面の推論の部品（onnxruntime-web の WebGPU 版と WASM 版）を public/vendor/ort-<版>/ にコピーし、自サイトから配信できるようにする。
// フォルダの名前に版を入れ、部品どうし（mjs と wasm）の版が混ざらないようにする
import { mkdirSync, copyFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = join(root, 'node_modules', 'onnxruntime-web')
if (!existsSync(join(pkg, 'package.json'))) {
  console.error('[copy-ort] onnxruntime-web が見つかりません。npm install を実行してください。')
  process.exit(1)
}
const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
const vendor = join(root, 'public', 'vendor')
const dest = join(vendor, `ort-${version}`)
const files = [
  'ort.webgpu.min.mjs',
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort.wasm.min.mjs',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
]
mkdirSync(dest, { recursive: true })
// 前の版の部品は消す
for (const d of readdirSync(vendor)) if (d.startsWith('ort-') && d !== `ort-${version}`) rmSync(join(vendor, d), { recursive: true })
for (const f of files) {
  const from = join(pkg, 'dist', f)
  const to = join(dest, f)
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue
  copyFileSync(from, to)
}
console.log(`[copy-ort] onnxruntime-web ${version} を public/vendor/ort-${version} に用意しました`)
