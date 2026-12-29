import { z } from 'zod'
import { VideoModel, VideoPlan } from './video'

// ── 공통 ───────────────────────────────────────────────────────────────────

/** 씬 ID — S41, 하위 씬은 S41_1 / S04_02 (대본 번호 41-1, 4.2). 파일명 {SEQ}_{SHOT}_v{N} 에 그대로 쓰인다 */
export const SEQ_ID_RE = /^S\d{2,}(?:_\d{1,3})?$/
export const SeqId = z.string().regex(SEQ_ID_RE, 'S41 · S41_1 · S04_02 형식 (S 뒤 숫자 두 자리 이상)')
export const EpId = z.string().regex(/^EP\d{2,}$/, 'EP01 형식')
export const ShotNo = z.string().regex(/^\d{4}$/, '4자리 샷 번호')

/**
 * 저장 형식 버전 — 1 과 2 를 읽고 2 로 쓴다. 옛 앱(1 만 아는)은 2 를 거부해서, 모르는 새 필드(담당·관계·rev…)를 몰래 지우며 저장하는 일이 없다.
 */
const SchemaVersion = z.union([z.literal(1), z.literal(2)]).default(2).transform((): 2 => 2)

/** 작업 상태 — 담당자와 진행 (컷 단계별·에셋별). 대기 / 제작 중 / 검수 중 / 승인 / 수정 필요 */
export const WorkStatus = z.enum(['todo', 'doing', 'review', 'approved', 'changes'])
export type WorkStatus = z.infer<typeof WorkStatus>
export const Work = z.object({
  /** 담당자 (사용자 id — 혼자 쓰는 설치형은 'owner') */
  assignee: z.string().optional(),
  status: WorkStatus.default('todo'),
  updatedBy: z.string().optional(),
  updatedAt: z.number().optional(),
  note: z.string().optional(),
})
export type Work = z.infer<typeof Work>

export const ShotSize = z.enum(['EWS', 'WS', 'MWS', 'MS', 'MCU', 'CU', 'ECU', 'POV', 'INSERT', 'OTS'])
export type ShotSize = z.infer<typeof ShotSize>

export const StageStatus = z.enum([
  'none',
  'prompt_ready',
  'awaiting_approval',
  'queued',
  'running',
  'review',
  'approved',
  'failed',
  'stale', // 입력이 바뀌어 재생성 필요 (증분 재생성)
])
export type StageStatus = z.infer<typeof StageStatus>

export const Stage = z.object({
  status: StageStatus.default('none'),
  currentVersionId: z.string().optional(),
  inputHash: z.string().optional(), // 프롬프트 슬롯 + 레퍼런스 해시 — 바뀌면 stale
  lastJobId: z.string().optional(),
  updatedAt: z.number().optional(),
})
export type Stage = z.infer<typeof Stage>

// ── 버전 ───────────────────────────────────────────────────────────────────

export const VersionSource = z.enum(['generated', 'video_frame', 'restyle', 'edit', 'upload', 'look'])
export type VersionSource = z.infer<typeof VersionSource>

export const Version = z.object({
  id: z.string(),
  n: z.number().int().positive(),
  stage: z.enum(['conti', 'image', 'video']),
  file: z.string(), // 프로젝트 루트 기준 상대 POSIX 경로
  sha256: z.string().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  source: VersionSource,
  parentId: z.string().optional(),
  jobId: z.string().optional(),
  createdAt: z.number(),
})
export type Version = z.infer<typeof Version>

// ── 샷 ─────────────────────────────────────────────────────────────────────

export const DialogueLine = z.object({
  speaker: z.string().optional(),
  text: z.string(),
  paren: z.string().optional(),
  lineN: z.number().int().optional(), // 시나리오 줄 번호
  tIn: z.number().optional(), // 영상 입력일 때 초
  tOut: z.number().optional(),
  asrConf: z.number().optional(),
})
export type DialogueLine = z.infer<typeof DialogueLine>

export const ReviewFlag = z.enum(['uncertain_cut', 'asr_low', 'motion_unreliable', 'tight_split'])

export const Annotation = z.object({
  id: z.string(),
  type: z.enum(['move', 'camera', 'pan', 'tilt', 'zoom', 'frame', 'note']),
  points: z.array(z.tuple([z.number(), z.number()])), // 0..1
  label: z.string().optional(),
})
export type Annotation = z.infer<typeof Annotation>

export const Panel = z.object({
  id: z.string(),
  index: z.number().int().nonnegative(),
  captionKo: z.string().optional(),
  annotations: z.array(Annotation).default([]),
  versions: z
    .object({
      conti: z.array(Version).default([]),
      image: z.array(Version).default([]),
      /** 영상 (생성이 켜지면 쌓인다) — 영상 단위의 첫 컷 패널에 둔다 */
      video: z.array(Version).optional(),
    })
    .default({ conti: [], image: [] }),
})
export type Panel = z.infer<typeof Panel>

export const Shot = z.object({
  id: z.string(),
  no: ShotNo,
  sizeCode: ShotSize.optional(),
  angle: z.string().optional(),
  cameraMove: z.string().optional(),
  fovDeg: z.number().optional(),
  durationSec: z.number().optional(),
  tc: z.object({ inMs: z.number(), outMs: z.number() }).optional(),
  characters: z.array(z.string()).default([]), // @태그
  location: z.string().optional(),
  props: z.array(z.string()).default([]),
  actionKo: z.string().default(''),
  dialogue: z.array(DialogueLine).default([]),
  tag: z.enum(['대사', '반응']).optional(),
  sourceLines: z.array(z.number()).default([]),
  review: z.array(ReviewFlag).default([]),
  // 콘티 프롬프트 슬롯 (AI 가 채움, 코드가 조립). 바뀌면 stages.conti 가 stale 이 된다
  promptSlots: z.record(z.string(), z.string()).optional(),
  // 콘티 → 최종 이미지(GenConti2Img Step 6) 콘티 Vision 분석 결과. 분석한 콘티 버전이 바뀌면 다시 분석한다.
  imageAnalysis: z
    .object({
      contiVersionId: z.string(),
      shotSize: z.string(), // EWS/WS/MWS/MS/OTS/MCU/CU/ECU — 레퍼런스 뷰 선택 근거
      angleEn: z.string(), // eye-level / low angle / high angle / OTS …
      expressionEn: z.string().default(''), // 근육의 일 (감정어 금지)
      charView: z.enum(['front', 'back']).optional(), // 뒷모습 샷이면 back
      useConti: z.boolean().default(true), // 콘티 캐릭터가 시트와 크게 다르면 false → 구도를 글로
      compositionEn: z.string().optional(),
      people: z.number().int().min(0).optional(),
      at: z.number(),
    })
    .optional(),
  panels: z.array(Panel).default([]),
  stages: z
    .object({
      conti: Stage.default({ status: 'none' }),
      image: Stage.default({ status: 'none' }),
      video: Stage.default({ status: 'none' }),
    })
    .default({ conti: { status: 'none' }, image: { status: 'none' }, video: { status: 'none' } }),
  deleted: z.boolean().optional(),
  /** 이 컷을 무엇으로 뽑나 — board = 스토리보드(흑백 스케치), image = 이미지(룩 스타일 완성). 없으면 프로젝트 기본(look.mode) */
  frame: z.enum(['board', 'image']).optional(),
  /** Image 에서 골라 영상으로 보낸 컷 — Video 에는 이 컷(이 들어간 영상 단위)만 나온다 */
  toVideo: z.boolean().optional(),
  /** 영상 설정 (영상 단위의 첫 컷에만) — video.ts */
  videoPlan: VideoPlan.optional(),
  /** 내용 수정 번호 — 사람·AI 가 내용을 고칠 때만 오른다 (생성 결과 기록은 안 올림). 동시 수정 감지용 */
  rev: z.number().int().default(0),
  /** 단계별 담당·작업 상태 */
  work: z.object({ conti: Work.optional(), image: Work.optional(), video: Work.optional() }).optional(),
  /** 연출 의도 (글 콘티) — 이 컷이 왜 있는지, 원문에 없는 것을 더했으면 그 근거 */
  intentKo: z.string().optional(),
  /** 연속성 — 화면 방향(인물·차량이 움직이는 쪽), 시선, 180° 축 메모 */
  continuity: z.object({ screenDir: z.enum(['L→R', 'R→L', '—']).optional(), eyeline: z.string().optional(), axisNote: z.string().optional() }).optional(),
  /** 다음 컷으로 넘어가는 방식 (CUT · MATCH CUT · DISSOLVE …) — 글 콘티 출력용 */
  transition: z.string().optional(),
  /** 화면에 나오지 않고 언급만 되는 에셋 (@태그) — 참고용, 생성 레퍼런스로는 쓰지 않는다 */
  mentions: z.array(z.string()).optional(),
})
export type Shot = z.infer<typeof Shot>

/** 이 단계가 승인(잠김)됐나 — 잠긴 컷은 재생성·버전 바꾸기를 하지 않는다 */
export const isStageLocked = (shot: Pick<Shot, 'stages'>, stage: 'conti' | 'image' | 'video') => shot.stages[stage].status === 'approved'

// ── 시퀀스 ─────────────────────────────────────────────────────────────────

/**
 * 멀티샷 묶음 — 이어지는 컷 여러 개를 한 덩어리로.
 * image: each = 컷마다 한 장 / grid = 한 장에 여러 컷(격자)으로 뽑아 컷별로 자른다.
 * video: cuts = 컷마다 영상 / multishot = 한 영상 안에서 컷이 바뀜 / oneTake = 끊김 없는 한 테이크.
 */
export const ShotGroup = z.object({
  id: z.string(),
  shotIds: z.array(z.string()).min(2).max(9),
  image: z.enum(['each', 'grid']).default('each'),
  video: z.enum(['cuts', 'multishot', 'oneTake']).default('multishot'),
})
export type ShotGroup = z.infer<typeof ShotGroup>

export const Sequence = z.object({
  schemaVersion: SchemaVersion,
  seq: SeqId,
  ep: EpId,
  rev: z.number().int().default(0),
  headingKo: z.string().default(''),
  source: z
    .object({
      sourceId: z.string().optional(),
      lineStart: z.number().optional(),
      lineEnd: z.number().optional(),
      textHash: z.string().optional(),
      kind: z.enum(['screenplay', 'video', 'images']).optional(),
      /** 영상 입력: 재생용 프록시 (프로젝트 상대경로, 올-키프레임 960px) */
      proxy: z.string().optional(),
    })
    .default({}),
  locationMapEn: z.string().default(''),
  sceneStyleKo: z.string().default(''),
  lightingKo: z.string().default(''),
  soundKo: z.string().default(''),
  breakdown: z
    .object({
      status: z.enum(['none', 'draft', 'accepted']).default('none'),
      acceptedAt: z.number().optional(),
    })
    .default({ status: 'none' }),
  shots: z.array(Shot).default([]),
  /** 멀티샷 묶음 (ShotGroup) */
  groups: z.array(ShotGroup).default([]),
})
export type Sequence = z.infer<typeof Sequence>

/** 묶음 격자 — 행=열 이라 칸 하나의 비율이 전체 화면비와 같다 (2~4컷 2×2, 5~9컷 3×3) */
export function gridShape(n: number): { rows: number; cols: number } {
  const k = n <= 1 ? 1 : n <= 4 ? 2 : 3
  return { rows: k, cols: k }
}

// ── 에셋 ───────────────────────────────────────────────────────────────────

export const AssetKind = z.enum(['char', 'loc', 'prop'])
export type AssetKind = z.infer<typeof AssetKind>

export const Asset = z.object({
  id: z.string(),
  tag: z.string().regex(/^@/, '@로 시작'),
  kind: AssetKind,
  subkind: z.enum(['human', 'animal', 'creature']).optional(),
  state: z.string().default('base'),
  nameKo: z.string(),
  descriptionKo: z.string().default(''),
  anchorEn: z.string().default(''),
  masterProfileEn: z.string().optional(),
  voiceEn: z.string().optional(),
  cameraAnchorEn: z.string().optional(),
  // 영문 프롬프트를 읽기 쉽게 옮긴 한글 (외형의 한글은 descriptionKo). 생성에는 영문만 쓰인다
  cameraAnchorKo: z.string().optional(),
  masterProfileKo: z.string().optional(),
  voiceKo: z.string().optional(),
  // 한글·영문이 서로 맞춰진 때의 두 값 — 영문 필드명이 키. 지금 값과 비교해 어느 쪽이 새것인지 판정한다 (assetKo.ts)
  // (diffKo 는 예전 비교 기록 — 이제 쓰지 않고, 있으면 unknown 으로 보고 다시 맞춘다)
  koSync: z.record(z.string(), z.object({ en: z.string(), ko: z.string(), diffKo: z.array(z.string()).optional() })).optional(),
  views: z.record(z.string(), z.array(Version)).default({}),
  soul: z.object({ id: z.string(), model: z.string(), status: z.string() }).optional(),
  /** 이 에셋이 화면에 나오는 씬 — 언급만 되는 씬은 넣지 않는다 */
  usedIn: z.array(SeqId).default([]),
  /** 내용 수정 번호 (동시 수정 감지). 이미지 생성 결과는 안 올린다 */
  rev: z.number().int().default(0),
  /** 변형 원본 에셋 id — 여동수 B 는 여동수 A 의 변형 (의상·연령·상황이 다름). 이름이 비슷하다고 합치지 않는다 */
  baseId: z.string().optional(),
  /** 원본과 무엇이 다른가 ("20년 뒤", "한복", "젖은 상태") */
  variantKo: z.string().optional(),
  /** 소유자 @태그 (의현의 트럭 → @의현) — 소유일 뿐 그 인물이 화면에 나온다는 뜻이 아니다 */
  ownerTag: z.string().optional(),
  /** AI 가 뽑은 직후 = candidate(후보), 사람이 확인하면 confirmed. 예전 에셋은 confirmed */
  status: z.enum(['candidate', 'confirmed']).default('confirmed'),
  work: Work.optional(),
})
export type Asset = z.infer<typeof Asset>

/** 프로젝트 전체 어셋 라이브러리 (.conti/assets.json) — 모든 에피소드·씬이 같은 원본을 참조한다. ep 는 요청한 에피소드(보기용) */
export const EpisodeAssets = z.object({
  schemaVersion: SchemaVersion,
  ep: EpId,
  rev: z.number().int().default(0),
  assets: z.array(Asset).default([]),
})
export type EpisodeAssets = z.infer<typeof EpisodeAssets>

// ── 프로젝트 ───────────────────────────────────────────────────────────────

/** 연출 정보 — 전부 선택. 비운 칸은 분석 때 AI 가 시나리오로 제안(aiSuggested 에 그 칸 이름) */
export const Brief = z.object({
  genre: z.string().optional(),
  videoType: z.string().optional(),
  runtimeSec: z.number().optional(),
  toneKo: z.string().optional(),
  directionKo: z.string().optional(),
  referencesKo: z.string().optional(),
  pace: z.enum(['slow', 'normal', 'fast']).optional(),
  breathKo: z.string().optional(),
  cameraStyleKo: z.string().optional(),
  notesKo: z.string().optional(),
  /** 대사 묶음 허용 — 켜면 투숏·OTS 로 주고받는 대사를 한 컷에 여러 줄 둘 수 있다 (기본: 대사 한 줄 = 한 컷) */
  groupDialogue: z.boolean().optional(),
  aiSuggested: z.array(z.string()).optional(),
})
export type Brief = z.infer<typeof Brief>

export const Project = z.object({
  schemaVersion: SchemaVersion,
  id: z.string(),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,15}$/, '대문자 코드'),
  title: z.string(),
  type: z.string().default('drama'),
  rev: z.number().int().default(0),
  world: z
    .object({ eraKo: z.string().default(''), settingKo: z.string().default(''), toneKo: z.string().default('') })
    .default({ eraKo: '', settingKo: '', toneKo: '' }),
  style: z
    .object({
      anchorEn: z.string().default(''),
      contiSketchEn: z.string().default(''),
      contiCinematicEn: z.string().default(''),
      paletteEn: z.string().default(''),
    })
    .default({ anchorEn: '', contiSketchEn: '', contiCinematicEn: '', paletteEn: '' }),
  defaults: z
    .object({
      aspect: z.string().default('16:9'),
      contiStyle: z.enum(['sketch', 'cinematic']).default('sketch'),
      quality: z.string().default('high'),
      autoApproveCount: z.number().int().default(0),
      dailyCap: z.number().int().default(200),
      /** 이미지 생성 엔진 기본값: higgsfield(크레딧) / codex(로그인한 Codex 의 GPT 이미지) — 승인 카드에서 요청마다 바꿀 수 있다 */
      imageEngine: z.enum(['higgsfield', 'codex']).default('higgsfield'),
      /** 영상 기본 모델 — 비우면 자동(규칙). 영상 단위마다 따로 고를 수 있다 */
      videoModel: VideoModel.optional(),
      /** Higgsfield 이미지 모델 기본값 (단축명 gpt·nano·cinema·soulcine) — 비우면 gpt(GPT Image 2.5). 스토리보드는 언제나 GPT Image 2.5 */
      imageModel: z.string().optional(),
    })
    .default({ aspect: '16:9', contiStyle: 'sketch', quality: 'high', autoApproveCount: 0, dailyCap: 200, imageEngine: 'higgsfield' }),
  /**
   * 룩 — 앞단에서 정하는 그림의 모양. mode: 콘티(흑백 스케치) / 룩(아래 style 로 그린 컷).
   * style: 실사 / 애니 / 3D / 직접 입력(customEn). 화면비는 defaults.aspect, 해상도는 resolution.
   */
  look: z
    .object({
      mode: z.enum(['conti', 'look']).default('conti'),
      style: z.enum(['live', 'anime', '3d', 'custom']).default('live'),
      customEn: z.string().default(''),
      customKo: z.string().default(''),
      resolution: z.enum(['1k', '2k', '4k']).default('2k'),
      /** 앞단 설정을 한 번이라도 확정했는지 — 안 했으면 Sources 첫 카드가 열려 있다 */
      confirmed: z.boolean().default(false),
    })
    .default({ mode: 'conti', style: 'live', customEn: '', customKo: '', resolution: '2k', confirmed: false }),
  layoutTemplateId: z.string().default('placeholder-a4-6up'),
  /** 제작 목적 — video = 시나리오 → 영상까지 / textConti = 글 콘티까지 (나중에 바꿔도 결과는 남는다) */
  goal: z.enum(['video', 'textConti']).default('video'),
  brief: Brief.optional(),
  // 시퀀스 → 에피소드 매핑 (config.md Episode Mapping 과 동일)
  episodeMap: z.record(SeqId, EpId).default({}),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Project = z.infer<typeof Project>
