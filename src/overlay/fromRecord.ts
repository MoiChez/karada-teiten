// アプリで撮ったエルゴの記録（推定した点とコマの画像）を、動画を重ねる画面の入力にする。推定し直さない。
// 点は、記録の点（MediaPipe の 33 点。2D は RTMPose で細かくしたもの）から COCO の 17 点を取り、画像のピクセルにする。
// 手で直した点は、直した位置（点数 1）にする。絵は、コマの画像をそのまま使う
import { unpackLandmarks, type MotionRecord } from '../domain/motion'
import type { MotionVideoData } from '../state/motionMedia'
import type { PoseFrame, KP } from './strokes.mjs'
import type { PersonCrop } from './pose-runner.mjs'

/** COCO の 17 点（鼻・目・耳・肩・ひじ・手首・腰・ひざ・足首。奇数が左）に当たる、MediaPipe の点の番号 */
export const COCO_FROM_MP = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]

export interface OverlaySource {
  frames: PoseFrame[]
  crops: PersonCrop[]
}

/** frames と crops は同じ並び（画像のあるコマだけ）。span は秒 */
export function recordSource(
  rec: Pick<MotionRecord, 'frames' | 'edits'>,
  video: MotionVideoData,
  span?: { start: number; end: number },
): OverlaySource {
  const blobs = new Map(video.images.map((f) => [f.t, f.blob]))
  const edits = new Map((rec.edits ?? []).map((e) => [`${e.t}:${e.i}`, e]))
  const frames: PoseFrame[] = []
  const crops: PersonCrop[] = []
  for (const f of [...rec.frames].sort((a, b) => a.t - b.t)) {
    const blob = blobs.get(f.t)
    const t = f.t / 1000
    if (!blob || (span && (t < span.start || t > span.end))) continue
    const lm = unpackLandmarks(f.p)
    if (lm.length < 33) continue
    frames.push({
      t,
      kp: COCO_FROM_MP.map((m): KP => {
        const e = edits.get(`${f.t}:${m}`)
        return e ? [e.x * video.width, e.y * video.height, 1] : [lm[m].x * video.width, lm[m].y * video.height, lm[m].visibility ?? 1]
      }),
    })
    crops.push({ blob, x: 0, y: 0, w: video.width, h: video.height })
  }
  return { frames, crops }
}
