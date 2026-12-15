import { Children, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'

type Saved = { r: number; closed?: 'a' | 'b' }

const read = (key: string, fallback: number): Saved => {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { r: fallback }
    // 예전 형식(숫자만)도 읽는다
    const v = raw.startsWith('{') ? (JSON.parse(raw) as Saved) : { r: Number(raw) }
    return { r: v.r > 0 && v.r < 1 ? v.r : fallback, closed: v.closed === 'a' || v.closed === 'b' ? v.closed : undefined }
  } catch {
    return { r: fallback }
  }
}

/**
 * 두 칸 사이 경계를 끌어서 크기를 바꾼다 — dir 'row' = 좌우, 'col' = 위아래.
 * 끝까지 끌면(최소 크기를 넘어서) 그쪽 칸이 닫히고, 닫힌 자리의 얇은 막대를 누르면 다시 열린다. 더블클릭 = 처음 비율.
 * 비율·닫힘은 이 PC 에 기억한다. 아이가 하나뿐이면 그 하나를 꽉 채운다.
 */
export default function SplitPane({
  storageKey,
  dir = 'row',
  initial = 0.6,
  min = 0.25,
  max = 0.8,
  labels,
  children,
}: {
  storageKey: string
  dir?: 'row' | 'col'
  initial?: number
  min?: number
  max?: number
  /** 닫혔을 때 막대에 보일 이름 [첫 칸, 둘째 칸] */
  labels?: [string, string]
  children: ReactNode
}) {
  const parts = Children.toArray(children)
  const box = useRef<HTMLDivElement>(null)
  const [state, setStateRaw] = useState<Saved>(() => read(storageKey, initial))
  const latest = useRef(state)
  const setState = (v: Saved) => {
    latest.current = v
    setStateRaw(v)
  }
  const [drag, setDrag] = useState(false)
  const row = dir === 'row'
  const save = (v: Saved) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(v))
    } catch {
      /* 저장 못 해도 화면은 그대로 */
    }
  }
  if (parts.length < 2) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{parts[0]}</div>

  // 끌기: 최소·최대 안에서는 비율, 그 밖으로 6% 넘게 나가면 그쪽 칸을 닫는다 (닫기 전 비율은 남겨 둔다)
  const move = (clientX: number, clientY: number) => {
    const b = box.current?.getBoundingClientRect()
    if (!b?.width || !b.height) return
    const x = row ? (clientX - b.left) / b.width : (clientY - b.top) / b.height
    const keep = latest.current.closed ? (latest.current.r > 0 && latest.current.r < 1 ? latest.current.r : initial) : latest.current.r
    if (x < min - 0.06) setState({ r: keep, closed: 'a' })
    else if (x > max + 0.06) setState({ r: keep, closed: 'b' })
    else setState({ r: Math.min(max, Math.max(min, x)) })
  }
  const open = () => {
    const v = { r: state.r }
    setState(v)
    save(v)
  }
  const size = state.closed === 'a' ? 0 : state.closed === 'b' ? 1 : state.r
  const Grip = row ? (state.closed === 'a' ? ChevronRight : ChevronLeft) : state.closed === 'a' ? ChevronDown : ChevronUp
  const closedLabel = state.closed && labels ? labels[state.closed === 'a' ? 0 : 1] : null

  const handle = (
    <div
      data-testid="split-handle"
      data-closed={state.closed}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      title={state.closed ? '눌러서 다시 열기 · 끌어서 크기 조절' : '끌어서 크기 조절 · 끝까지 끌면 닫힘 · 더블클릭 = 처음대로'}
      onPointerDown={(e) => {
        e.preventDefault()
        const start = { x: e.clientX, y: e.clientY }
        let moved = false
        setDrag(true)
        // 창 전체에서 따라간다 — 손잡이 밖으로 빨리 움직여도 놓치지 않게
        const onMove = (ev: PointerEvent) => {
          if (!moved && Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) < 4) return
          moved = true
          move(ev.clientX, ev.clientY)
        }
        const onUp = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          setDrag(false)
          if (!moved && latest.current.closed) open()
          else save(latest.current)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
      }}
      onDoubleClick={() => {
        const v = { r: initial }
        setState(v)
        save(v)
      }}
      className={`group flex shrink-0 items-center justify-center ${row ? 'w-3 cursor-col-resize flex-col' : 'h-3 cursor-row-resize'} ${state.closed ? 'rounded bg-panel-2/70 hover:bg-accent/20' : ''}`}
    >
      {state.closed ? (
        <span className={`flex items-center gap-1 text-[10px] text-muted group-hover:text-ink ${row ? 'flex-col' : ''}`}>
          <Grip size={12} />
          {closedLabel && <span className={row ? '[writing-mode:vertical-rl]' : ''}>{closedLabel}</span>}
        </span>
      ) : (
        <div className={`rounded-full ${row ? 'h-12 w-1' : 'h-1 w-12'} ${drag ? 'bg-accent' : 'bg-line group-hover:bg-accent/70'}`} />
      )}
    </div>
  )

  return (
    <div ref={box} className={`flex min-h-0 min-w-0 flex-1 ${row ? '' : 'flex-col'} ${drag ? `select-none ${row ? 'cursor-col-resize' : 'cursor-row-resize'}` : ''}`} data-testid="split-pane" data-dir={dir}>
      <div
        className="flex min-h-0 min-w-0 flex-col"
        style={state.closed === 'a' ? { display: 'none' } : state.closed === 'b' ? { flex: '1 1 0%' } : row ? { width: `${size * 100}%` } : { height: `${size * 100}%` }}
      >
        {parts[0]}
      </div>
      {handle}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={size === 1 ? { display: 'none' } : undefined}>
        {parts[1]}
      </div>
    </div>
  )
}
