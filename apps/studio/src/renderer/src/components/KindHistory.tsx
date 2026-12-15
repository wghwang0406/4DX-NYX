import { useState } from 'react'
import type { Shot } from '@conti/domain'
import { fileUrl } from '../data/adapters'
import ImageLightbox from './ImageLightbox'

/**
 * 다른 종류의 그림 기록 — 컷을 보드 ↔ 이미지로 옮겨도 이전 그림은 지워지지 않는다.
 * 이미지 화면에선 스토리보드 스케치들을, 스토리보드 화면에선 이미지들을 작게 보여 준다 (눌러서 크게, 보기만).
 */
export default function KindHistory({ shot, of }: { shot: Pick<Shot, 'no' | 'panels'>; of: 'conti' | 'image' }) {
  const [zoom, setZoom] = useState<string | null>(null)
  const list = shot.panels.flatMap((p) => p.versions[of]).sort((a, b) => b.n - a.n)
  if (!list.length) return null
  const label = of === 'conti' ? '보드 기록' : '이미지 기록'
  return (
    <div data-testid={`kind-history-${of}`} className="flex h-full shrink-0 items-center gap-1 border-l border-line pl-2">
      <span className="text-[10.5px] text-muted" title={of === 'conti' ? '이 컷의 스토리보드 스케치 (이미지는 이 구도를 따라 그립니다)' : '이 컷의 이미지 (이미지 탭으로 옮기면 다시 씁니다)'}>
        {label}
      </span>
      {list.slice(0, 4).map((v) => (
        <button key={v.id} onClick={() => setZoom(v.file)} title={`${label} v${v.n} — 눌러서 크게`} className="relative h-10 shrink-0 overflow-hidden rounded border border-dashed border-line opacity-80 hover:opacity-100">
          <img src={fileUrl(v.file)} alt="" className="h-full w-auto object-contain" draggable={false} />
          <span className="absolute left-0.5 top-0.5 rounded bg-black/60 px-1 text-[9px] text-white">v{v.n}</span>
        </button>
      ))}
      {zoom && <ImageLightbox src={fileUrl(zoom)} caption={`${shot.no} ${label}`} onClose={() => setZoom(null)} />}
    </div>
  )
}
