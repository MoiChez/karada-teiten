# 動画を重ねる（ローイング）

利用者から受け取った手順書（`video-overlay.md`、rowing-overlay 1.0.0）のツールを、アプリの中に組み込んだもの。画面は [MotionOverlay.tsx](../screens/MotionOverlay.tsx)。

## 元のまま使うファイル

`strokes.mjs`・`rtmpose.mjs`・`view.mjs`・`plan.mjs`・`render.mjs`・`player.mjs`・`dom.mjs`・`demo.mjs`・`demo-rower.mjs`。手順書の「変えない決定」（シークのずらし方、`mediaTime`、裏で組み立てて 1 回で写す、キャッチは腰と足首の距離、大きさは脚の長さ、B の切り抜きは 0.8 倍、採点しない、など）が入っているので、頼まれないかぎり変えない。型は JSDoc から読む（tsconfig の `allowJs`）。

## 変えた所

| ファイル | 変えた所 |
|---|---|
| `config.mjs` | 書き出すファイルの名前（`karada-kasane`）だけ |
| `pose-runner.mjs` | モデルはアプリの RTMPose-m（Halpe 26 点。先頭の 17 点が COCO の 17 点と同じ並び）、推論の部品は `public/vendor/ort-<版>/`（`scripts/copy-ort.mjs` が node_modules から置く）。画面を離れたときに手放す `disposeWorker` を足した |
| `public/overlay/rtm-worker.mjs` | 部品の場所（版は呼び出し側が `?ort=` で渡す） |
| 画面（`main.mjs`・`index.html`・`style.css`） | 使わず、アプリの部品で作り直した。再生の部品の見た目は `overlay.css` |

足したもの: `fromRecord.ts`（アプリのエルゴの記録を、推定し直さずに重ねる入力にする）。

## 検査

`tests/overlayCore.test.mjs` に、手順書の 18 件をそのまま移した（Vitest）。記録から入力を作る所は `tests/overlayRecord.test.ts`。
