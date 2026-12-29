// 메인 ↔ 렌더러 계약. 양쪽이 이 타입만 본다.
import type { Annotation, Asset, AssetHistoryEntry, KoPairEn, Project, ReviewItem, Sequence, Shot } from '@conti/domain'
import type { SceneChunk } from '@conti/screenplay'

export interface ToolStatus {
  name: 'claude' | 'codex' | 'higgsfield' | 'ffmpeg' | 'uv'
  installed: boolean
  version?: string
  path?: string
  login?: 'ok' | 'missing' | 'unknown'
  detail?: string
}

export interface ImportScene extends Pick<SceneChunk, 'index' | 'number' | 'headingRaw' | 'title' | 'timeOfDay' | 'lineStart' | 'lineEnd'> {
  preview: string
  suggestedSeq: string
  lineCount: number
  /** 이 씬(줄)이 이미 들어간 시퀀스 — 다시 만들지 않는다 */
  madeSeq?: string
}

export interface ImportPreview {
  sourceId: string
  /** 프로젝트 sources/ 안의 사본 — 다시 펼칠 때 쓴다 */
  sourceRel: string
  fileName: string
  lineCount: number
  scenes: ImportScene[]
}

/** 가져온 시나리오 파일 (sources/) */
export interface ImportSourceInfo {
  rel: string
  fileName: string
  madeCount: number
  /** 이번 실행에서 펼친 적이 있으면 씬 수 */
  sceneCount?: number
  importedAt: number
}

/** 가져오기 확정: 체크한 씬만 만든다. mergeFollowing 은 사용자가 "앞 씬에 합치기"를 켠 뒤따르는 씬 */
export interface ImportPick {
  index: number
  seq: string
  ep: string
  mergeFollowing?: number[] // 이 씬에 합칠 뒤따르는 씬 index
}

export interface PendingChangeView {
  rel: string
  kind: 'config' | 'shotlist' | 'projectprompt'
  seq?: string
  summary: string[]
}

export interface Api {
  project: {
    openDialog(): Promise<{ root: string; project: Project } | null>
    createDialog(init: { code: string; title: string }): Promise<{ root: string; project: Project } | null>
    openPath(root: string): Promise<{ root: string; project: Project }>
    current(): Promise<{ root: string; project: Project } | null>
    recent(): Promise<Array<{ root: string; title: string; code: string; openedAt: number }>>
    close(): Promise<void>
    busy(): Promise<{ jobs: number }>
    forgetRecent(root: string): Promise<Array<{ root: string; title: string; code: string; openedAt: number }>>
    /** videoModel: null = 자동(규칙)으로 되돌림 */
    setDefaults(patch: { imageEngine?: 'higgsfield' | 'codex'; contiStyle?: 'sketch' | 'cinematic'; videoModel?: string | null; imageModel?: string | null }): Promise<Project>
    /** 앞단 포맷·룩 (화면비·해상도·콘티/룩·스타일·확정) */
    setLook(patch: LookPatch): Promise<Project>
  }
  sequence: {
    list(): Promise<Sequence[]>
    get(seq: string): Promise<Sequence | null>
    updateShot(seq: string, shotId: string, patch: Partial<Shot>): Promise<Sequence>
    /** 버전 기록에서 현재 콘티 버전을 바꾼다 (크레딧 0) */
    setCurrentVersion(seq: string, shotId: string, versionId: string, stage?: 'conti' | 'image' | 'video'): Promise<Sequence>
    /** 승인 = 잠금 (그림이 있는 컷만, 잠긴 컷은 재생성·버전 바꾸기 안 됨). approved=false 면 풀기. 바뀐 컷 번호 */
    setApproval(seq: string, shotIds: string[], stage: 'conti' | 'image' | 'video', approved: boolean): Promise<string[]>
    /** 멀티샷 — 이어지는 2~9컷 묶기 / 묶음 설정 / 풀기 */
    group(seq: string, shotIds: string[], opts?: { image?: 'each' | 'grid'; video?: 'cuts' | 'multishot' | 'oneTake' }): Promise<void>
    updateGroup(seq: string, groupId: string, patch: { image?: 'each' | 'grid'; video?: 'cuts' | 'multishot' | 'oneTake' }): Promise<void>
    ungroup(seq: string, groupId: string): Promise<void>
    /** 샷 표에서 한글로 고치기 — 영문 슬롯을 맞추고(묘사는 AI 가 영문으로), 이미 그림이 있으면 재생성 필요 */
    editShot(seq: string, shotId: string, patch: ShotEditPatch): Promise<{ stale: boolean; actionEn?: string; warn?: string }>
    /** 이 샷이 실제로 넘길 프롬프트 (콘티·룩 / 최종 이미지) — 무료 */
    promptPreview(seq: string, shotNo: string): Promise<{ conti?: { prompt: string; refs: string[]; style: string }; image?: { prompt: string; refs: string[]; direct: boolean; grid: boolean }; notes: string[] }>
    /** 프롬프트 보기 KR — 영문 프롬프트의 한국어 번역 (보기용) */
    promptToKo(en: string): Promise<string>
    /** 영상 단위 설정 (단위의 첫 컷) — 준 칸만 바뀐다. null 이면 그 칸을 자동으로 되돌린다 */
    setVideoPlan(seq: string, shotId: string, patch: Record<string, unknown>): Promise<void>
    /** 영상: 흐름·연출(한국어)을 영문 섹션으로 옮겨 저장 (AI 텍스트 1회, 같은 글이면 건너뜀) */
    videoSlots(seq: string, anchorNo: string): Promise<void>
    /** 영상: 섹션 하나 고치기 — 한글이면 AI 가 영문을, 영문이면 한국어를 다시 쓴다 */
    videoSlotEdit(seq: string, anchorNo: string, section: string, lang: 'ko' | 'en', text: string): Promise<void>
    /** 영상: 지금 설정으로 실제로 넘어갈 프롬프트 — 무료, 생성하지 않는다 */
    videoPromptPreview(seq: string, anchorNo: string): Promise<{ prompt: string; model: string; refs: string[]; lint: string[]; notes: string[] }>
    /** 영상 단위별 예상 크레딧 (generate cost — 무료). 실패한 단위는 error */
    videoEstimate(seq: string): Promise<{ units: Array<{ id: string; credits?: number; error?: string }>; total: number; balance?: number }>
    /** 룩(콘티) 그림을 그대로 최종 이미지로 (같은 파일, 크레딧 0). 바꾼 샷 번호 */
    promoteLook(seq: string, shotNos: string[] | 'all', force?: boolean): Promise<string[]>
    /** 영상으로 보내기 — 여러 컷을 한 번에 저장 (전체 선택이 컷마다 다시 그려지지 않게) */
    setToVideo(seq: string, shotIds: string[], on: boolean): Promise<void>
    /** 패널 주석(화살표·프레임·메모) 교체 — 크레딧 0, 재생성 표시 없음 */
    setAnnotations(seq: string, shotId: string, panelIndex: number, annotations: Annotation[]): Promise<Sequence>
  }
  screenplay: {
    importDialog(): Promise<ImportPreview | null>
    /** 팀 서버 브라우저: 올린 파일(.conti/uploads/…)을 시나리오로 미리보기 */
    importUpload(rel: string): Promise<ImportPreview>
    commit(sourceId: string, picks: ImportPick[]): Promise<Sequence[]>
    sources(): Promise<ImportSourceInfo[]>
    open(rel: string): Promise<ImportPreview>
  }
  assets: {
    list(ep: string): Promise<Asset[]>
    /** 카드에서 고친 칸만 저장. 외형이 바뀌면 그 에셋이 나오는 콘티 컷 수(staleShots)를 돌려준다 */
    update(ep: string, id: string, patch: AssetPatch): Promise<{ staleShots: number }>
    /** 저장 전 — 고친 한글대로 영문을 다시 쓴다. AI 1회, 저장하지 않는다 */
    koToEn(ep: string, id: string, items: Array<{ field: KoPairEn; ko: string; en: string }>): Promise<Array<{ field: KoPairEn; en: string; changesKo: string[] }>>
    /** 한·영 자동 맞춤 (번역 / 한글대로 영문 / 예전 칸 합치기). force = 그 칸을 영문 기준으로 다시 옮김. 영문이 바뀐 칸만 changes */
    reconcileKo(ep: string, ids: string[], force?: KoPairEn[]): Promise<{ changes: KoChange[]; translated: number }>
    /** 이미지 투 이미지 — 그 뷰의 (고른) 버전에서 한국어로 쓴 것만 바꾼 새 버전. 승인 카드가 뜬다 */
    editImage(ep: string, id: string, view: string, versionId: string | undefined, textKo: string): Promise<{ requestId: string; instructionEn: string }>
    /** 수정 히스토리 (최신이 앞) */
    history(ep: string, id: string): Promise<AssetHistoryEntry[]>
    /** 글을 그 항목 시점으로 되돌린다 */
    restore(ep: string, id: string, entryId: string): Promise<{ staleShots: number }>
    /** 예전 이미지 버전을 다시 현재로 (같은 파일, 새 번호) */
    restoreImage(ep: string, id: string, view: string, versionId: string): Promise<{ staleShots: number }>
    /** 다른 씬의 에셋을 이 씬에서도 그대로 쓴다 */
    link(ep: string, id: string, seq: string): Promise<void>
    /** 이 씬에서 뺀다 (이 씬 샷이 쓰고 있으면 거부) */
    unlink(ep: string, id: string, seq: string): Promise<void>
    /** 복제해서 변형 — 새 태그의 에셋. replaceInSeq 면 이 씬 샷 태그도 새 에셋으로 */
    copy(ep: string, id: string, seq: string, init: { tag: string; nameKo: string; replaceInSeq?: boolean }): Promise<{ id: string; tag: string; retagged: number }>
  }
  review: {
    list(): Promise<ReviewItem[]>
    /** ok = 지금 임시값으로 확정 / option = 선택지 바로 적용 / text = 직접 쓴 답을 AI 가 반영 */
    resolve(id: string, choice: { ok: true } | { option: number } | { text: string }): Promise<{ staleShots: number }>
  }
  md: {
    pending(): Promise<PendingChangeView[]>
    accept(rel: string): Promise<void>
    discard(rel: string): Promise<void>
  }
  diag: {
    tools(): Promise<ToolStatus[]>
  }
}

/** 에셋 카드에서 직접 고칠 수 있는 칸 (tag·kind 는 샷이 참조하므로 고정) */
export type AssetPatch = Partial<
  Pick<Asset, 'nameKo' | 'descriptionKo' | 'anchorEn' | 'cameraAnchorEn' | 'masterProfileEn' | 'voiceEn' | 'cameraAnchorKo' | 'masterProfileKo' | 'voiceKo'>
> & {
  /** 저장 후 이 칸들의 한·영을 맞춰진 것으로 기록 (한글대로 영문을 다시 쓴 칸) */
  syncFields?: KoPairEn[]
  /** 되돌리기: 이 칸의 맞춤 기록을 예전 값으로 (null = 기록 없음) */
  koSyncRestore?: { field: KoPairEn; entry: { en: string; ko: string } | null }
}

/** 자동 맞춤으로 영문(생성용)이 바뀐 칸 — 카드에 한 줄 안내 + 되돌리기 */
export interface KoChange {
  id: string
  tag: string
  field: KoPairEn
  changesKo: string[]
  staleShots: number
  undo: { ko: string; en: string; entry: { en: string; ko: string } | null }
}

export type StoreChange = { type: 'project' } | { type: 'sequence'; seq: string } | { type: 'assets'; ep: string } | { type: 'review' } | { type: 'md-pending'; count: number }

/** 앞단 포맷·룩 설정 — 준 칸만 바뀐다. customKo 를 주면 AI 가 생성용 영문(customEn)으로 옮긴다 */
export interface LookPatch {
  aspect?: string
  resolution?: '1k' | '2k' | '4k'
  mode?: 'conti' | 'look'
  style?: 'live' | 'anime' | '3d' | 'custom'
  customKo?: string
  confirmed?: boolean
}

/** 샷 표 펼친 칸 고치기 — 준 칸만. slots = 영문 프롬프트 슬롯 직접 (빈 값이면 지움) */
export interface ShotEditPatch {
  /** 스토리보드 / 이미지 — null 이면 프로젝트 기본 */
  frame?: 'board' | 'image' | null
  /** 영상으로 보내기 */
  toVideo?: boolean
  sizeCode?: string | null
  angle?: string | null
  cameraMove?: string | null
  fovDeg?: number | null
  durationSec?: number | null
  characters?: string[]
  location?: string | null
  props?: string[]
  actionKo?: string
  dialogue?: Array<{ speaker?: string; text: string; paren?: string; lineN?: number }>
  slots?: Record<string, string>
}
