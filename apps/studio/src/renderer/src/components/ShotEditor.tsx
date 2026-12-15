import { useEffect, useState } from 'react'
import { Code2, Loader2, Plus, X } from 'lucide-react'
import type { Asset, Sequence, Shot } from '@conti/domain'
import { ANGLES, CAMERAS, SIZE_EN, SIZE_KO } from '../data/shotVocab'
import type { ShotEditPatch } from '../../../shared/ipc'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
const SLOT_LABEL: Record<string, string> = { expressionEn: '표정', compositionEn: '구도', countsEn: '인원·소품 수', lightingEn: '조명' }
type Preview = Awaited<ReturnType<typeof window.conti.api.sequence.promptPreview>>

/**
 * 샷 표에서 고른 컷 펼침 — 한글로 고친다 (묘사·샷사이즈·앵글·카메라·화각·길이·인물·장소·소품·대사).
 * [EN] 으로 바꾸면 실제로 프롬프트에 들어가는 영문 값, [프롬프트 보기] 는 지금 설정으로 넘어갈 프롬프트 전체.
 * 묘사를 고치면 AI 가 Action 영문을 다시 쓰고, 사이즈·앵글·인물·소품을 고치면 그 영문 덮어쓰기를 지워 표 값이 들어가게 한다.
 */
export default function ShotEditor({ shot, sequence }: { shot: Shot; sequence: Sequence }) {
  const [lang, setLang] = useState<'ko' | 'en'>('ko')
  const [assets, setAssets] = useState<Asset[]>([])
  const [editAction, setEditAction] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [showPrompt, setShowPrompt] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [customAngle, setCustomAngle] = useState(false)
  const [customCam, setCustomCam] = useState(false)
  // 프롬프트 보기 KR — 영문 프롬프트의 한국어 번역 (보기용)
  const [ko, setKo] = useState<Record<string, string>>({})

  useEffect(() => {
    void window.conti.api.assets.list(sequence.ep).then(setAssets).catch(() => setAssets([]))
  }, [sequence.ep])
  useEffect(() => {
    setEditAction(null)
    setCustomAngle(false)
    setCustomCam(false)
    setMsg(null)
  }, [shot.id])
  useEffect(() => {
    if (!showPrompt) return
    let live = true
    void window.conti.api.sequence.promptPreview(sequence.seq, shot.no).then((p) => live && setPreview(p))
    return () => {
      live = false
    }
  }, [showPrompt, shot, sequence.seq])

  useEffect(() => {
    if (!showPrompt || lang !== 'ko' || !preview) return
    let live = true
    for (const text of [preview.conti?.prompt, preview.image?.prompt]) {
      if (!text || ko[text]) continue
      void window.conti.api.sequence
        .promptToKo(text)
        .then((t) => live && setKo((m) => ({ ...m, [text]: t })))
        .catch((e) => live && setKo((m) => ({ ...m, [text]: `번역하지 못했습니다 — ${clean(e)}` })))
    }
    return () => {
      live = false
    }
  }, [showPrompt, lang, preview]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (en: string) => (lang === 'en' ? en : (ko[en] ?? '한국어로 옮기는 중…'))

  const save = async (key: string, patch: ShotEditPatch) => {
    setBusy(key)
    setMsg(null)
    try {
      const r = await window.conti.api.sequence.editShot(sequence.seq, shot.id, patch)
      setMsg([r.warn, r.actionEn ? `영문: ${r.actionEn}` : '', r.stale ? '이미 그린 그림은 재생성 필요로 표시했습니다' : ''].filter(Boolean).join(' · ') || '저장했습니다')
    } catch (e) {
      setMsg(clean(e))
    } finally {
      setBusy(null)
    }
  }

  const byTag = new Map(assets.map((a) => [a.tag, a]))
  const name = (t: string) => byTag.get(t)?.nameKo ?? t.replace(/^@(loc_|prop_)?/, '')
  const slots = shot.promptSlots ?? {}
  const sel = 'rounded border border-line bg-bg px-1.5 py-0.5 text-[12px] outline-none focus:border-accent'
  const label = 'pt-0.5 text-[10.5px] text-muted'

  const chips = (kind: 'char' | 'prop', field: 'characters' | 'props') => {
    const cur = shot[field]
    const options = assets.filter((a) => a.kind === kind && !cur.includes(a.tag))
    return (
      <div className="flex flex-wrap items-center gap-1">
        {cur.map((t) => (
          <span key={t} className="flex items-center gap-0.5 rounded border border-line bg-panel px-1.5 py-0.5 text-[11.5px]" title={t}>
            {lang === 'ko' ? name(t) : t}
            <button onClick={() => void save(field, { [field]: cur.filter((x) => x !== t) })} className="text-muted hover:text-ink" title="빼기">
              <X size={10} />
            </button>
          </span>
        ))}
        {options.length > 0 && (
          <select data-testid={`edit-${field}-add`} value="" onChange={(e) => e.target.value && void save(field, { [field]: [...cur, e.target.value] })} className={`${sel} text-muted`}>
            <option value="">+ 추가</option>
            {options.map((a) => (
              <option key={a.id} value={a.tag}>
                {a.nameKo} ({a.tag})
              </option>
            ))}
          </select>
        )}
        {!cur.length && !options.length && <span className="text-muted">—</span>}
      </div>
    )
  }

  return (
    <div data-testid="shot-editor" className="space-y-2 rounded-md border border-line/70 bg-bg/70 p-2.5 text-[12px] leading-relaxed" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-line p-0.5 text-[11px]">
          {(['ko', 'en'] as const).map((l) => (
            <button key={l} data-testid={`edit-lang-${l}`} onClick={() => setLang(l)} className={`rounded px-2 py-0.5 ${lang === l ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}>
              {l === 'ko' ? 'KR' : 'EN'}
            </button>
          ))}
        </div>
        <button data-testid="edit-prompt-toggle" onClick={() => setShowPrompt((v) => !v)} className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${showPrompt ? 'border-accent text-ink' : 'border-line text-muted hover:text-ink'}`}>
          <Code2 size={11} /> 프롬프트 보기
        </button>
        {busy && <Loader2 size={12} className="animate-spin text-muted" />}
        {msg && (
          <span data-testid="edit-msg" className="min-w-0 flex-1 truncate text-[11px] text-accent" title={msg}>
            {msg}
          </span>
        )}
      </div>

      <div className="grid grid-cols-[44px_1fr] gap-x-2 gap-y-1.5">
        <span className={label}>묘사</span>
        {lang === 'ko' ? (
          editAction != null ? (
            <textarea
              data-testid="edit-action"
              autoFocus
              value={editAction}
              rows={Math.max(2, Math.ceil(editAction.length / 40))}
              onChange={(e) => setEditAction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditAction(null)
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.target as HTMLTextAreaElement).blur()
              }}
              onBlur={() => {
                const v = editAction
                setEditAction(null)
                if (v.trim() !== shot.actionKo.trim()) void save('action', { actionKo: v.trim() })
              }}
              className="w-full rounded border border-accent bg-bg px-2 py-1 outline-none"
            />
          ) : (
            <button data-testid="edit-action-text" onClick={() => setEditAction(shot.actionKo)} className="whitespace-pre-wrap rounded px-1 text-left hover:bg-panel-2" title="눌러서 고치기 (⌘Enter 저장 · Esc 취소)">
              {shot.actionKo || <span className="text-muted">— 눌러서 쓰기</span>}
            </button>
          )
        ) : (
          <div className="font-mono text-[11.5px]">{slots.actionStateEn || <span className="font-sans text-amber-400">영문 없음 — 한글 묘사가 그대로 들어갑니다 (KR 에서 묘사를 고치면 영문이 생깁니다)</span>}</div>
        )}

        <span className={label}>샷</span>
        {lang === 'ko' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <select data-testid="edit-size" value={shot.sizeCode ?? ''} onChange={(e) => void save('size', { sizeCode: e.target.value || null })} className={sel} title="샷 사이즈">
              <option value="">사이즈 —</option>
              {Object.keys(SIZE_KO).map((k) => (
                <option key={k} value={k}>
                  {k} {SIZE_KO[k]}
                </option>
              ))}
            </select>
            {customAngle ? (
              <input autoFocus defaultValue={shot.angle ?? ''} placeholder="앵글 (영문 값)" onBlur={(e) => (setCustomAngle(false), void save('angle', { angle: e.target.value.trim() || null }))} className={`${sel} w-32`} />
            ) : (
              <select data-testid="edit-angle" value={shot.angle ?? ''} onChange={(e) => (e.target.value === '__custom' ? setCustomAngle(true) : void save('angle', { angle: e.target.value || null }))} className={sel} title="앵글">
                <option value="">앵글 —</option>
                {ANGLES.map((a) => (
                  <option key={a.en} value={a.en}>
                    {a.ko}
                  </option>
                ))}
                {shot.angle && !ANGLES.some((a) => a.en === shot.angle) && <option value={shot.angle}>{shot.angle}</option>}
                <option value="__custom">직접 쓰기…</option>
              </select>
            )}
            {customCam ? (
              <input autoFocus defaultValue={shot.cameraMove ?? ''} placeholder="카메라 (영문 값)" onBlur={(e) => (setCustomCam(false), void save('camera', { cameraMove: e.target.value.trim() || null }))} className={`${sel} w-36`} />
            ) : (
              <select data-testid="edit-camera" value={shot.cameraMove ?? ''} onChange={(e) => (e.target.value === '__custom' ? setCustomCam(true) : void save('camera', { cameraMove: e.target.value || null }))} className={sel} title="카메라 움직임">
                <option value="">카메라 —</option>
                {CAMERAS.map((a) => (
                  <option key={a.en} value={a.en}>
                    {a.ko}
                  </option>
                ))}
                {shot.cameraMove && !CAMERAS.some((a) => a.en === shot.cameraMove) && <option value={shot.cameraMove}>{shot.cameraMove}</option>}
                <option value="__custom">직접 쓰기…</option>
              </select>
            )}
            <label className="flex items-center gap-1 text-muted">
              <input
                data-testid="edit-duration"
                type="number"
                min={0.5}
                step={0.5}
                defaultValue={shot.durationSec ?? ''}
                key={`${shot.id}-${shot.durationSec}`}
                onBlur={(e) => {
                  const v = e.target.value ? Number(e.target.value) : null
                  if (v !== (shot.durationSec ?? null)) void save('dur', { durationSec: v })
                }}
                className={`${sel} w-14 text-ink`}
              />
              초
            </label>
          </div>
        ) : (
          <div className="font-mono text-[11.5px]">
            {[slots.shotSizeEn || (shot.sizeCode ? SIZE_EN[shot.sizeCode] : ''), slots.angleEn || shot.angle, shot.cameraMove, shot.fovDeg ? `${shot.fovDeg} degree diagonal angle of view` : ''].filter(Boolean).join(', ') || '—'}
          </div>
        )}

        <span className={label}>인물</span>
        {lang === 'ko' ? chips('char', 'characters') : <div className="font-mono text-[11.5px]">{slots.subjectsTags || shot.characters.join(', ') || '—'}</div>}

        <span className={label}>장소</span>
        {lang === 'ko' ? (
          <select data-testid="edit-location" value={shot.location ?? ''} onChange={(e) => void save('loc', { location: e.target.value || null })} className={`${sel} max-w-[280px]`}>
            <option value="">—</option>
            {assets
              .filter((a) => a.kind === 'loc')
              .map((a) => (
                <option key={a.id} value={a.tag}>
                  {a.nameKo}
                </option>
              ))}
            {shot.location && !byTag.has(shot.location) && <option value={shot.location}>{name(shot.location)} (에셋 없음)</option>}
          </select>
        ) : (
          <div className="font-mono text-[11.5px]">{shot.location ?? '—'}</div>
        )}

        <span className={label}>소품</span>
        {lang === 'ko' ? chips('prop', 'props') : <div className="font-mono text-[11.5px]">{shot.props.join(', ') || '—'}</div>}

        {shot.dialogue.length > 0 && (
          <>
            <span className={label}>대사</span>
            <div className="space-y-1">
              {shot.dialogue.map((d, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <span className="shrink-0 text-muted">{d.speaker ?? '—'}</span>
                  <input
                    defaultValue={d.text}
                    key={`${shot.id}-${i}-${d.text}`}
                    onBlur={(e) => e.target.value !== d.text && void save('dlg', { dialogue: shot.dialogue.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) })}
                    className={`${sel} min-w-0 flex-1`}
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {lang === 'en' &&
          Object.keys(SLOT_LABEL).map((k) => (
            <EnSlot key={k} label={SLOT_LABEL[k]} value={slots[k] ?? ''} onSave={(v) => void save(k, { slots: { [k]: v } })} />
          ))}
      </div>

      {showPrompt && (
        <div data-testid="edit-prompt" className="space-y-2 rounded border border-line bg-panel p-2">
          {!preview && <div className="text-muted">불러오는 중…</div>}
          {preview && lang === 'ko' && <div className="text-[10.5px] text-amber-400/90">한국어 번역 — 보기용입니다. 실제로 넘어가는 건 영문(EN)입니다</div>}
          {preview?.conti && (
            <div>
              <div className="text-[10.5px] text-muted">Storyboard — {preview.conti.style} 로 그릴 때 · 레퍼런스: {preview.conti.refs.join(', ') || '없음'}</div>
              <pre data-testid="edit-prompt-conti" className="mt-0.5 whitespace-pre-wrap font-mono text-[11px] text-ink/85">{shown(preview.conti.prompt)}</pre>
            </div>
          )}
          {preview?.image && (
            <div>
              <div className="text-[10.5px] text-muted">
                Images — 최종 이미지 {preview.image.grid ? '(멀티샷 한 장)' : preview.image.direct ? '(콘티 없이 바로)' : '(콘티·룩을 구도 가이드로)'} · 레퍼런스: {preview.image.refs.join(', ') || '없음'}
              </div>
              <pre data-testid="edit-prompt-image" className="mt-0.5 whitespace-pre-wrap font-mono text-[11px] text-ink/85">{shown(preview.image.prompt)}</pre>
            </div>
          )}
          {preview?.notes.length ? <div className="text-[10.5px] text-muted">{preview.notes.join(' · ')}</div> : null}
        </div>
      )}
    </div>
  )
}

function EnSlot({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  return (
    <>
      <span className="pt-0.5 text-[10.5px] text-muted">{label}</span>
      <input
        defaultValue={value}
        key={value}
        placeholder="(비어 있으면 기본 문장)"
        onBlur={(e) => e.target.value.trim() !== value && onSave(e.target.value.trim())}
        className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-[11.5px] outline-none focus:border-accent"
      />
    </>
  )
}
