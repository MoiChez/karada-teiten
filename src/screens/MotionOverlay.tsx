// 動画を重ねる（ローイング）。2 つの動画（水上・エルゴのどの組み合わせでも）の漕手を、止める点の位置・脚の長さ・キャッチとフィニッシュの瞬間を
// そろえて重ねる（上下に並べることもできる）。計算・描き方・再生は src/overlay の手順書どおりのもので、ここは動画を選ぶ所だけを作る。
// 採点・良し悪しの判定はしない。動画も点も保存せず、端末の外へ出さない
import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Layers, Loader2 } from 'lucide-react'
import type { MotionRecord } from '../domain/motion'
import { fmtDate } from '../domain/format'
import { useMotions } from '../data/hooks'
import { memoryMotionVideo } from '../state/motionMedia'
import { Button, Details, Notice, Screen, SectionTitle, Segmented, cx, inputClass } from '../components/ui'
import { DEFAULT_SPAN, MAX_STROKES } from '../overlay/config.mjs'
import { buildLayers, buildPlan, type Anchor } from '../overlay/plan.mjs'
import { OverlayPlayer } from '../overlay/player.mjs'
import { analyseSingle, backendName, disposeWorker, openVideo, release, seekFrame, setStageListener } from '../overlay/pose-runner.mjs'
import type { Box } from '../overlay/rtmpose.mjs'
import { recordSource, type OverlaySource } from '../overlay/fromRecord'
import { useMotionVideo } from './MotionResult'
import '../overlay/overlay.css'

type BoatKind = 'water' | 'erg'
const KIND_LABEL: Record<BoatKind, string> = { water: '水上', erg: 'エルゴ' }

interface SlotResult extends OverlaySource {
  kind: BoatKind
  heightCm: number
}

export function MotionOverlay() {
  const [params] = useSearchParams()
  const motions = useMotions()
  const [a, setA] = useState<SlotResult | null>(null)
  const [b, setB] = useState<SlotResult | null>(null)
  const [demo, setDemo] = useState<{ a: SlotResult; b: SlotResult } | null>(null)
  const [demoBusy, setDemoBusy] = useState(false)
  const [stage, setStage] = useState('')
  useEffect(() => {
    setStageListener(setStage)
    return () => {
      setStageListener(() => undefined)
      disposeWorker()
    }
  }, [])
  if (motions === undefined) return <Screen title="動画を重ねる" back="/motion">{null}</Screen>
  const records = motions.filter((m) => m.kind === 'erg' && (m.videoSaved || memoryMotionVideo(m.id)))

  const showDemo = async () => {
    setDemoBusy(true)
    try {
      const { makeDemo } = await import('../overlay/demo.mjs')
      const d = await makeDemo()
      setDemo({
        a: { frames: d.a.frames, crops: d.a.crops, kind: 'erg', heightCm: 0 },
        b: { frames: d.b.frames, crops: d.b.crops, kind: 'water', heightCm: 0 },
      })
    } finally {
      setDemoBusy(false)
    }
  }

  return (
    <Screen title="動画を重ねる" back="/motion">
      <div className="ovl">
        <p className="mt-1 text-ink-2">
          ローイングの 2 つの動画を、腰を画面の同じ点に止め、大きさとキャッチ・フィニッシュの瞬間をそろえて重ねます。上下に並べて見ることもできます。採点はしません。
        </p>
        <p className="mt-2 text-sm text-ink-3">動画は端末の中だけで処理し、どこにも送りません。この画面を離れると、取った姿勢は消えます。</p>
        <div className="mt-2">
          <Details summary="動画の選び方と使い方">
            <ol className="list-decimal space-y-1 pl-5">
              <li>A（基準）と B（重ねる側）に、動画かエルゴの記録を 1 つずつ選びます。</li>
              <li>動画は、キャッチからキャッチまでが 2 本以上入る区間を、開始と終わりの秒数で選びます。</li>
              <li>開始のコマで、漕手を囲むように四角をなぞり、「この動画の姿勢を取る」を押します。</li>
              <li>別の人どうしを比べるときは、両方に身長を入れます。同じ人どうしなら空けたままにします。</li>
            </ol>
            <p className="mt-2">
              漕手を真横に近い向きから撮り、腰・ひざ・足首がはっきり写っている動画が向いています。並走する艇から撮った揺れる動画でも重ねられます。写っている人・撮った人の了承を取ってから使ってください。
            </p>
          </Details>
        </div>

        {demo ? (
          <div className="mt-3">
            <Notice tone="info" title="見本を表示しています">
              <p>絵に描いた漕手 2 人（A は右向き、B は左向きで揺れるカメラ）です。</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => setDemo(null)}>
                見本をやめる
              </Button>
            </Notice>
          </div>
        ) : (
          <>
            {!a && !b && (
              <div className="mt-2">
                <Button variant="quiet" loading={demoBusy} onClick={() => void showDemo()}>
                  見本で試す
                </Button>
              </div>
            )}
            <Slot label="A（基準・映像そのまま）" initialKind="water" records={records} initialRecord={params.get('a') ?? undefined} stage={stage} onResult={setA} />
            <Slot label="B（重ねる・体の部分だけ）" initialKind="erg" records={records} initialRecord={params.get('b') ?? undefined} stage={stage} onResult={setB} />
          </>
        )}

        {demo ? <Result key="demo" a={demo.a} b={demo.b} /> : a && b && <Result a={a} b={b} />}

        <div className="mt-6">
          <Details summary="この画面の限界">
            <ul className="list-disc space-y-1 pl-5">
              <li>採点も、良し悪しの判定もしません。重ねた映像と、2 人の骨格の線（A は青、B は橙）を見せるだけです。</li>
              <li>
                キャッチはシートがいちばん足に近づいた所、フィニッシュは手がいちばん体に近づいた所として、骨格の点から見つけています（エルゴの記録の画面は手の位置で決めるので、瞬間が少し違うことがあります）。見つけ方を誤ると重なりもずれるので、元の動画と見比べてください。
              </li>
              <li>斜めから撮った動画では脚が短く写るので、その人が実際より大きく重なります。身長を入れても直りません。</li>
              <li>B の時間は、ドライブとリカバリーを別々に伸び縮みさせて、A に合わせています。B の速さやレートは、この画面からは分かりません。</li>
              <li>体の痛みや故障に関わる判断には使えません。</li>
            </ul>
          </Details>
          <p className="mt-2 text-sm text-ink-3">姿勢の推定: OpenMMLab RTMPose（MMPose、Apache License 2.0）／ブラウザの中での推論: onnxruntime-web（MIT License）</p>
        </div>
      </div>
    </Screen>
  )
}

// ---------- A・B の 1 つ ----------

function Slot({
  label,
  initialKind,
  records,
  initialRecord,
  stage,
  onResult,
}: {
  label: string
  initialKind: BoatKind
  records: MotionRecord[]
  initialRecord?: string
  stage: string
  onResult: (r: SlotResult | null) => void
}) {
  const [from, setFrom] = useState<'file' | 'record'>(initialRecord && records.some((r) => r.id === initialRecord) ? 'record' : 'file')
  return (
    <section aria-label={label} className="mt-6 border-t border-line pt-4">
      <h2 className="mb-3 text-[17px] font-bold">{label}</h2>
      {records.length > 0 && (
        <Segmented
          legend="どこから選ぶか"
          columns={2}
          value={from}
          onChange={(v) => {
            onResult(null)
            setFrom(v)
          }}
          options={[
            { value: 'file', label: '動画' },
            { value: 'record', label: 'エルゴの記録' },
          ]}
        />
      )}
      {from === 'record' ? (
        <RecordSlot records={records} initial={initialRecord} onResult={onResult} />
      ) : (
        <FileSlot label={label} initialKind={initialKind} stage={stage} onResult={onResult} />
      )}
    </section>
  )
}

const num = (s: string) => {
  const v = Number(s)
  return Number.isFinite(v) ? v : 0
}

function NumField({ label, value, onChange, onBlur, step = '0.5' }: { label: string; value: string; onChange: (v: string) => void; onBlur?: () => void; step?: string }) {
  const id = useId()
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input id={id} type="number" inputMode="decimal" min="0" step={step} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} className={cx(inputClass, 'num')} />
    </div>
  )
}

/** アプリで撮ったエルゴの記録から（推定し直さない） */
function RecordSlot({ records, initial, onResult }: { records: MotionRecord[]; initial?: string; onResult: (r: SlotResult | null) => void }) {
  const [id, setId] = useState(records.some((r) => r.id === initial) ? initial! : '')
  const [height, setHeight] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const rec = records.find((r) => r.id === id)
  const video = useMotionVideo(rec?.id)
  const selectId = useId()
  const source = useMemo(
    () => (rec && video ? recordSource(rec, video, { start: num(start), end: end === '' ? Infinity : num(end) }) : null),
    [rec, video, start, end],
  )
  useEffect(() => {
    onResult(source && source.frames.length ? { ...source, kind: 'erg', heightCm: num(height) } : null)
  }, [source, height, onResult])
  return (
    <div className="grid gap-3">
      <div>
        <label htmlFor={selectId} className="mb-1 block text-sm font-medium">
          エルゴの記録（動画のあるもの）
        </label>
        <select id={selectId} className={inputClass} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">選んでください</option>
          {records.map((m) => (
            <option key={m.id} value={m.id}>
              {fmtDate(m.createdAt, true)}（{m.analysis.cycles.length} 本）
            </option>
          ))}
        </select>
      </div>
      {rec && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <NumField label="開始（秒・任意）" value={start} onChange={setStart} />
            <NumField label="終わり（秒・任意）" value={end} onChange={setEnd} />
          </div>
          <NumField label="身長（cm・別の人と比べるとき）" value={height} onChange={setHeight} step="1" />
          <p role="status" className="text-sm text-ink-2 num">
            {video === undefined ? '動画を読み込んでいます' : !video ? 'この記録の動画は残っていません。' : `${source?.frames.length ?? 0} コマ（記録の点を使います）`}
          </p>
        </>
      )}
    </div>
  )
}

/** 動画のファイルから（漕手を囲んで、姿勢を取る） */
function FileSlot({ label, initialKind, stage, onResult }: { label: string; initialKind: BoatKind; stage: string; onResult: (r: SlotResult | null) => void }) {
  const [kind, setKind] = useState(initialKind)
  const [height, setHeight] = useState('')
  const [video, setVideo] = useState<{ url: string; duration: number; w: number; h: number } | null>(null)
  const [start, setStart] = useState('0')
  const [end, setEnd] = useState('')
  const [box, setBox] = useState<Box | null>(null)
  const [still, setStill] = useState<HTMLCanvasElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [got, setGot] = useState<OverlaySource | null>(null)
  const run = useRef<AbortController | null>(null)
  const loadId = useRef(0)
  const fileId = useId()

  const fail = useCallback((e: unknown) => setError(`うまくいきませんでした。${e instanceof Error ? e.message : String(e)}`), [])

  useEffect(() => {
    onResult(got && { ...got, kind, heightCm: num(height) })
  }, [got, kind, height, onResult])

  const url = video?.url
  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [url])
  useEffect(() => {
    return () => run.current?.abort()
  }, [])

  /** 開始のコマを出す */
  const preview = useCallback(async (src: string, at: number, id: number) => {
    const v = await openVideo(src)
    try {
      await seekFrame(v, at)
      const c = document.createElement('canvas')
      c.width = v.videoWidth
      c.height = v.videoHeight
      c.getContext('2d')?.drawImage(v, 0, 0)
      if (id === loadId.current) setStill(c)
    } finally {
      release(v)
    }
  }, [])

  const pick = async (file: File | undefined) => {
    if (!file) return
    const id = ++loadId.current
    run.current?.abort()
    run.current = null
    setBusy(false)
    setGot(null)
    setBox(null)
    setStill(null)
    setError('')
    setMessage('')
    const src = URL.createObjectURL(file)
    try {
      const v = await openVideo(src)
      // 長さと寸法は、要素を手放す前に読む（手放したあとは NaN・0 になる）
      const { duration, videoWidth: w, videoHeight: h } = v
      release(v)
      if (id !== loadId.current) return URL.revokeObjectURL(src)
      setVideo({ url: src, duration, w, h })
      setStart('0')
      setEnd(String(Math.round(Math.min(duration, DEFAULT_SPAN) * 10) / 10))
      await preview(src, 0, id)
    } catch (e) {
      if (id !== loadId.current) return
      setVideo(null)
      fail(e)
    }
  }

  const changeStart = () => {
    setBox(null)
    if (video) preview(video.url, num(start), loadId.current).catch(fail)
  }

  const analyse = async () => {
    if (!video || !box || busy) return
    const ctl = (run.current = new AbortController())
    setBusy(true)
    setError('')
    setGot(null)
    setMessage('準備しています')
    try {
      const r = await analyseSingle(video.url, { start: num(start), end: Math.min(num(end), video.duration), box, signal: ctl.signal }, (p, ms) => {
        if (run.current === ctl) setMessage(`${Math.round(p * 100)}%　1 コマ ${Math.round(ms)} ミリ秒（${backendName()}）`)
      })
      if (run.current !== ctl || ctl.signal.aborted) return
      setGot({ frames: r.frames, crops: r.crops })
      setMessage(`${r.frames.length} コマ取れました（${backendName()}）`)
    } catch (e) {
      if (run.current !== ctl) return
      setMessage('')
      fail(e)
    } finally {
      if (run.current === ctl) {
        run.current = null
        setBusy(false)
      }
    }
  }

  /** 押した瞬間に止める（推論が返らないのを待たない。遅れて届いた結果は使わない） */
  const stop = () => {
    run.current?.abort()
    run.current = null
    setBusy(false)
    setMessage('中止しました')
  }

  const ready = !!video && !!box && box.w >= 20 && num(end) - num(start) >= 1
  return (
    <div className="grid gap-3">
      <div>
        <label htmlFor={fileId} className="mb-1 block text-sm font-medium">
          動画
        </label>
        <input id={fileId} type="file" accept="video/*" aria-label={`${label}の動画を選ぶ`} className="block min-h-11 w-full text-[15px]" onChange={(e) => void pick(e.target.files?.[0])} />
      </div>
      <Segmented
        legend="種類"
        columns={2}
        value={kind}
        onChange={setKind}
        options={[
          { value: 'water', label: '水上' },
          { value: 'erg', label: 'エルゴ' },
        ]}
      />
      {video && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <NumField label="開始（秒）" value={start} onChange={setStart} onBlur={changeStart} />
            <NumField label="終わり（秒）" value={end} onChange={setEnd} />
          </div>
          <NumField label="身長（cm・別の人と比べるとき）" value={height} onChange={setHeight} step="1" />
          <div>
            <p className="mb-1 text-sm font-medium">開始のコマで、漕手を囲むように四角をなぞってください。</p>
            {still && <BoxPicker still={still} box={box} onBox={setBox} />}
            <Details summary="四角を数字で入れる">
              <div className="grid grid-cols-2 gap-3">
                {(['x', 'y', 'w', 'h'] as const).map((k, i) => (
                  <NumField
                    key={k}
                    label={`${['左', '上', '幅', '高さ'][i]}（px）`}
                    step="1"
                    value={box ? String(Math.round(box[k])) : ''}
                    onChange={(v) => setBox({ x: 0, y: 0, w: 0, h: 0, ...box, [k]: num(v) })}
                  />
                ))}
              </div>
            </Details>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled={!ready || busy} onClick={() => void analyse()}>
              この動画の姿勢を取る
            </Button>
            {busy && (
              <Button variant="secondary" onClick={stop}>
                中止
              </Button>
            )}
          </div>
          {!got && !busy && <p className="text-sm text-ink-3">初めてのときは、モデルと推論の部品（約 70〜85MB）を読み込みます。Wi-Fi のある場所で試してください。</p>}
        </>
      )}
      <p role="status" className="flex items-center gap-2 text-sm text-ink-2 num">
        {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
        {busy ? stage || message : message}
      </p>
      {error && (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** 開始のコマの絵の上で、漕手を囲む四角をなぞる（box は元の動画の px） */
function BoxPicker({ still, box, onBox }: { still: HTMLCanvasElement; box: Box | null; onBox: (b: Box) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const from = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    cv.width = Math.min(960, still.width)
    cv.height = Math.round((still.height * cv.width) / still.width)
    const g = cv.getContext('2d')!
    g.drawImage(still, 0, 0, cv.width, cv.height)
    if (!box) return
    const s = cv.width / still.width
    g.lineWidth = 3
    g.strokeStyle = '#ffffff'
    g.strokeRect(box.x * s, box.y * s, box.w * s, box.h * s)
    g.setLineDash([6, 6])
    g.strokeStyle = '#10282f'
    g.strokeRect(box.x * s, box.y * s, box.w * s, box.h * s)
  }, [still, box])
  const at = (e: ReactPointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const s = still.width / r.width
    return { x: (e.clientX - r.left) * s, y: (e.clientY - r.top) * s }
  }
  return (
    <canvas
      ref={ref}
      className="pick"
      role="img"
      aria-label="開始のコマ。漕手を囲むように四角をなぞる"
      onPointerDown={(e) => {
        from.current = at(e)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const f = from.current
        if (!f) return
        const p = at(e)
        onBox({ x: Math.min(f.x, p.x), y: Math.min(f.y, p.y), w: Math.abs(p.x - f.x), h: Math.abs(p.y - f.y) })
      }}
      onPointerUp={() => (from.current = null)}
      onPointerCancel={() => (from.current = null)}
    />
  )
}

// ---------- 2 本がそろったら重ねる ----------

function Result({ a, b }: { a: SlotResult; b: SlotResult }) {
  const plan = useMemo(() => buildPlan(a, b), [a, b])
  const root = useRef<HTMLDivElement>(null)
  const anchor = useRef<Anchor>('hip')
  const ok = plan.ok && plan.pairs.length > 0
  useEffect(() => {
    if (!plan.ok || !plan.pairs.length || !root.current) return
    const player = new OverlayPlayer(
      root.current,
      {
        pairs: plan.pairs,
        cropsA: a.crops,
        cropsB: b.crops,
        nameA: KIND_LABEL[a.kind],
        nameB: KIND_LABEL[b.kind],
        usable: plan.usable,
        onAnchor: (next: Anchor) => {
          anchor.current = next
          player.setLayers(buildLayers(plan, a, b, next))
        },
      },
      buildLayers(plan, a, b, anchor.current),
    )
    return () => player.destroy()
  }, [plan, a, b])
  return (
    <section aria-label="重ねた動き" className="mt-2">
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <Layers aria-hidden className="size-5 text-measure" />
          重ねた動き
        </span>
      </SectionTitle>
      {!plan.ok ? (
        <Notice tone="warn" title="重ねられませんでした">
          {plan.error}
        </Notice>
      ) : !plan.pairs.length ? (
        <Notice tone="warn" title="重ねられませんでした">
          キャッチからキャッチまでが見つかりませんでした。2 本以上写る範囲を選んでください。
        </Notice>
      ) : (
        <>
          <p className="text-[15px] text-ink-2">
            A は {plan.pa.cyc.length} 本、B は {plan.pb.cyc.length} 本が見つかりました。A の最初の {Math.min(MAX_STROKES, plan.pa.cyc.length)} 本に B を重ねます。
          </p>
          {(plan.flip < 0 || plan.byHeight) && (
            <p className="mt-1 text-sm text-ink-3">
              {plan.flip < 0 && 'B は A と漕ぐ向きが逆なので、左右を返して重ねています。'}
              {plan.byHeight && '身長が両方に入っているので、B の大きさを身長の比で変えています。'}
            </p>
          )}
        </>
      )}
      <div ref={root} hidden={!ok} className="ovl-player mt-3" />
    </section>
  )
}
