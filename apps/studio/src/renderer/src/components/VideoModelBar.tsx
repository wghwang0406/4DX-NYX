import { useMemo, useState } from 'react'
import { Clapperboard } from 'lucide-react'
import { VIDEO_MODELS, videoUnits, type Sequence, type VideoModel } from '@conti/domain'
import { useProject } from '../state/project'

/**
 * Images 화면 — 이 이미지로 만들 영상의 모델. 고른 컷(또는 그 컷이 든 멀티샷 묶음)의 모델과 프로젝트 기본 모델.
 * Video 화면의 같은 설정과 같은 값이다 (영상 단위의 첫 컷 videoPlan / project.defaults.videoModel).
 */
export default function VideoModelBar({ sequence, shotNo }: { sequence: Sequence; shotNo: string | null }) {
  const { project, refresh } = useProject()
  const [err, setErr] = useState<string | null>(null)
  const aspect = project?.defaults.aspect ?? '16:9'
  const def = project?.defaults.videoModel
  const units = useMemo(() => videoUnits(sequence, aspect, def), [sequence, aspect, def])
  const u = units.find((x) => x.shots.some((s) => s.no === shotNo))
  const options = (Object.keys(VIDEO_MODELS) as VideoModel[]).map((m) => (
    <option key={m} value={m}>
      {VIDEO_MODELS[m].label}
    </option>
  ))
  const sel = 'rounded border border-line bg-bg px-1.5 py-0.5 text-[11.5px] text-ink outline-none focus:border-accent'
  const fail = (e: unknown) => setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
  return (
    <div data-testid="video-model-bar" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted">
      <Clapperboard size={12} />
      {u && (
        <label className="flex items-center gap-1.5" title={`${VIDEO_MODELS[u.model].label}${u.autoReason ? ` — ${u.autoReason}` : ''} · ${VIDEO_MODELS[u.model].note ?? ''}`}>
          영상 <span className="font-mono text-ink">{u.shots.length > 1 ? `${u.shots[0].no}–${u.shots[u.shots.length - 1].no}` : u.shots[0].no}</span>
          {u.shots.length > 1 ? `(멀티샷 ${u.shots.length}컷)` : ''} 모델
          <select
            data-testid="image-video-model"
            value={u.plan.model ?? ''}
            onChange={(e) => window.conti.api.sequence.setVideoPlan(sequence.seq, u.id, { model: e.target.value || null }).catch(fail)}
            className={sel}
          >
            <option value="">{def ? `기본 (${VIDEO_MODELS[def].label})` : `자동 (${VIDEO_MODELS[u.model].label})`}</option>
            {options}
          </select>
        </label>
      )}
      <label className="flex items-center gap-1.5" title="영상마다 따로 고르지 않으면 이 모델 (자동 = Kling 3.0 기본, 키프레임 3장+·레퍼런스·21:9 면 Seedance 2.0)">
        기본 영상 모델
        <select
          data-testid="image-video-default"
          value={def ?? ''}
          onChange={(e) =>
            window.conti.api.project
              .setDefaults({ videoModel: e.target.value || null })
              .then(() => refresh())
              .catch(fail)
          }
          className={sel}
        >
          <option value="">자동 (규칙)</option>
          {options}
        </select>
      </label>
      <span className="text-[11px]">길이·프레임·레퍼런스는 Video 에서</span>
      {err && <span className="text-warn">{err}</span>}
    </div>
  )
}
