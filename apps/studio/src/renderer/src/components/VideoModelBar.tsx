import { useMemo, useState } from 'react'
import { Clapperboard } from 'lucide-react'
import { VIDEO_GEN_READY, VIDEO_MODELS, videoUnits, type Sequence, type VideoModel } from '@conti/domain'
import { useProject } from '../state/project'

/**
 * Storyboard 화면 — 이 이미지들로 만들 영상의 모델 (프로젝트 영상 모델 하나). 자동 = 규칙(Kling 3.0 기본, 키프레임 3장+·레퍼런스·21:9 면 Seedance 2.0).
 * 고른 컷의 영상만 Video 에서 따로 정해 두었으면 그걸 알려 주고 [기본으로] 되돌릴 수 있다.
 */
export default function VideoModelBar({ sequence, shotNo }: { sequence: Sequence; shotNo: string | null }) {
  const { project, refresh } = useProject()
  const [err, setErr] = useState<string | null>(null)
  const aspect = project?.defaults.aspect ?? '16:9'
  const def = project?.defaults.videoModel
  const units = useMemo(() => videoUnits(sequence, aspect, def), [sequence, aspect, def])
  const u = units.find((x) => x.shots.some((s) => s.no === shotNo))
  const fail = (e: unknown) => setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
  const label = u ? (u.shots.length > 1 ? `${u.shots[0].no}–${u.shots[u.shots.length - 1].no}` : u.shots[0].no) : ''
  return (
    <div data-testid="video-model-bar" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted">
      <label className="flex items-center gap-1.5" title="이 이미지들로 만들 영상의 모델 — 자동 = Kling 3.0 기본, 키프레임 3장+·레퍼런스·21:9 면 Seedance 2.0">
        <Clapperboard size={12} />
        영상 모델
        <select
          data-testid="image-video-default"
          value={def ?? ''}
          onChange={(e) =>
            window.conti.api.project
              .setDefaults({ videoModel: e.target.value || null })
              .then(() => refresh())
              .catch(fail)
          }
          className="rounded border border-line bg-bg px-1.5 py-0.5 text-[11.5px] text-ink outline-none focus:border-accent"
        >
          <option value="">자동</option>
          {(Object.keys(VIDEO_MODELS) as VideoModel[]).map((m) => (
            <option key={m} value={m}>
              {VIDEO_MODELS[m].label}
              {VIDEO_GEN_READY.has(m) ? '' : ' (아직 생성 안 됨)'}
            </option>
          ))}
        </select>
      </label>
      {u?.plan.model && (
        <span data-testid="image-video-override">
          · <span className="font-mono text-ink">{label}</span> 은 {VIDEO_MODELS[u.plan.model].label} 로 따로 정해져 있음{' '}
          <button
            onClick={() => window.conti.api.sequence.setVideoPlan(sequence.seq, u.id, { model: null }).catch(fail)}
            className="rounded border border-line px-1.5 py-0.5 text-[10.5px] hover:text-ink"
          >
            기본으로
          </button>
        </span>
      )}
      {err && <span className="text-warn">{err}</span>}
    </div>
  )
}
