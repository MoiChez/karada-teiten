import { describe, expect, it } from 'vitest'
import { packLandmarks } from '../src/domain/motion'
import { COCO_FROM_MP, recordSource } from '../src/overlay/fromRecord'
import { buildPlan } from '../src/overlay/plan.mjs'
import { jointIndex } from '../src/overlay/strokes.mjs'
import { rowerFrames } from '../src/overlay/demo-rower.mjs'
import type { Landmark } from '../src/domain/types'

const W = 1280
const H = 720

/** 正解の分かる漕手（17 点）から、アプリの記録の形（33 点・ミリ秒）を作る */
function record(dir: 1 | -1) {
  const r = rowerFrames({ leg: 220, dir, ankle: { x: dir === 1 ? 860 : 420, y: 520 }, strokes: [{ drive: 0.9, rec: 1.7 }, { drive: 0.9, rec: 1.6 }, { drive: 0.95, rec: 1.7 }], noise: 0.003, seed: 2 })
  const frames = r.frames.map((f) => {
    const lm: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
    COCO_FROM_MP.forEach((m, j) => (lm[m] = { x: f.kp[j][0] / W, y: f.kp[j][1] / H, z: 0, visibility: f.kp[j][2] }))
    return { t: Math.round(f.t * 1000), p: packLandmarks(lm) }
  })
  return { rec: { frames, edits: undefined }, catches: r.catches }
}
const videoOf = (ts: number[]) => ({ width: W, height: H, images: ts.map((t) => ({ t, blob: new Blob([String(t)]) })) })

describe('エルゴの記録から、重ねる入力を作る', () => {
  it('COCO の番号と MediaPipe の番号の対応（左右・関節）が合う', () => {
    expect(COCO_FROM_MP).toHaveLength(17)
    const mp = { shoulder: [11, 12], elbow: [13, 14], wrist: [15, 16], hip: [23, 24], knee: [25, 26], ankle: [27, 28] } as const
    for (const [name, [l, r]] of Object.entries(mp)) {
      expect(COCO_FROM_MP[jointIndex(name as keyof typeof mp, 0)]).toBe(l)
      expect(COCO_FROM_MP[jointIndex(name as keyof typeof mp, 1)]).toBe(r)
    }
  })

  it('点はピクセルに、時刻は秒にし、コマの画像と同じ並び・同じ数にする（画像のないコマは使わない）', () => {
    const { rec } = record(1)
    const ts = rec.frames.map((f) => f.t).filter((_, i) => i % 10 !== 3)
    const s = recordSource(rec, videoOf(ts))
    expect(s.frames).toHaveLength(ts.length)
    expect(s.crops).toHaveLength(ts.length)
    expect(s.frames.map((f) => Math.round(f.t * 1000))).toEqual(ts)
    expect(s.crops[0]).toMatchObject({ x: 0, y: 0, w: W, h: H })
    const span = recordSource(rec, videoOf(ts), { start: 1, end: 3 })
    expect(span.frames.every((f) => f.t >= 1 && f.t <= 3)).toBe(true)
  })

  it('手で直した点は、直した位置（点数 1）にする', () => {
    const { rec } = record(1)
    const t = rec.frames[20].t
    const s = recordSource({ ...rec, edits: [{ t, i: 25, x: 0.5, y: 0.25 }] }, videoOf(rec.frames.map((f) => f.t)))
    expect(s.frames[20].kp[jointIndex('knee', 0)]).toEqual([W / 2, H / 4, 1])
    expect(s.frames[21].kp[jointIndex('knee', 0)]).not.toEqual([W / 2, H / 4, 1])
  })

  it('記録どうしを、向きが逆でも重ねられ、キャッチが正解の時刻に見つかる', () => {
    const a = record(1)
    const b = record(-1)
    const sa = recordSource(a.rec, videoOf(a.rec.frames.map((f) => f.t)))
    const sb = recordSource(b.rec, videoOf(b.rec.frames.map((f) => f.t)))
    const p = buildPlan({ ...sa, heightCm: 0 }, { ...sb, heightCm: 0 })
    expect(p.ok).toBe(true)
    if (!p.ok) return
    expect(p.flip).toBe(-1)
    expect(p.pa.cyc).toHaveLength(3)
    p.pa.cyc.forEach((c, i) => expect(Math.abs(c.c0 - a.catches[i])).toBeLessThan(0.1))
    expect(p.pairs.length).toBeGreaterThan(200)
  })
})
