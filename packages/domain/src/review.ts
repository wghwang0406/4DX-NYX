// 확인 질문 — AI 가 추출·분해 뒤 "확인이 필요한 부분 1, 2, 3"을 채팅 글 대신 이 형태로 남긴다.
// 화면(에셋 등)에서 [이대로 OK] / 선택지(바로 적용) / 직접 답하기(AI 가 반영)로 처리한다. 저장: .conti/review.json
import { z } from 'zod'

/** 선택지를 고르면 바로 적용할 변경 — 에셋은 영문 필드로(한글은 앱이 맞춘다), 프로젝트는 스타일·기본값·세계관 */
export const ReviewApply = z.object({
  assets: z
    .array(
      z.object({
        tag: z.string().regex(/^@/),
        patch: z
          .object({
            nameKo: z.string(),
            anchorEn: z.string(),
            cameraAnchorEn: z.string(),
            masterProfileEn: z.string(),
            voiceEn: z.string(),
            descriptionKo: z.string(),
            state: z.string(),
          })
          .partial(),
      }),
    )
    .optional(),
  project: z
    .object({
      style: z.record(z.string(), z.string()).optional(),
      look: z.record(z.string(), z.string()).optional(),
      world: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
})
export type ReviewApply = z.infer<typeof ReviewApply>

export const ReviewOption = z.object({
  label: z.string(),
  apply: ReviewApply.optional(),
})
export type ReviewOption = z.infer<typeof ReviewOption>

export const ReviewItem = z.object({
  id: z.string(),
  /** 어느 화면에서 보일지 */
  area: z.enum(['assets', 'shots', 'look']).default('assets'),
  ep: z.string().optional(),
  seq: z.string().optional(),
  /** 관련 에셋 */
  tag: z.string().optional(),
  question: z.string(),
  /** 지금 임시로 정해 둔 값 — [이대로 OK] 를 누르면 이걸로 확정 */
  current: z.string().default(''),
  options: z.array(ReviewOption).default([]),
  status: z.enum(['open', 'ok', 'applied', 'answered']).default('open'),
  /** 고른 선택지 이름 또는 직접 쓴 답 */
  answer: z.string().optional(),
  createdAt: z.number(),
  resolvedAt: z.number().optional(),
})
export type ReviewItem = z.infer<typeof ReviewItem>
