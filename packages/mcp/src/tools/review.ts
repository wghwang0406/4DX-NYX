import { z } from 'zod'
import { EpId, ReviewApply, SeqId } from '@conti/domain'
import { defineTool } from '../context'
import { ok } from '../util'

export const reviewTools = [
  defineTool({
    name: 'review_ask',
    description:
      '사용자 확인이 필요한 것(원문에 없는 외형·정체, 애매한 분류, 정하지 않은 설정)을 질문으로 남긴다. 채팅에 "확인이 필요한 부분 1, 2, 3"을 글로만 쓰지 말고 이걸로 남긴다 — 앱 화면(에셋 등)에 [이대로 OK] / 선택지 / 직접 답하기로 뜬다. ' +
      'current = 지금 임시로 정해 둔 값(한국어 한 줄). options = 고르면 바로 적용될 대안 2~4개: apply.assets[{tag, patch}] 는 영문 필드(anchorEn·masterProfileEn·voiceEn·cameraAnchorEn)나 nameKo·state 로 쓴다 (한글 설명은 앱이 맞춘다). ' +
      'apply.project 는 style / look{mode, style: live|anime|3d|custom, customEn} / world. 프로젝트 look 이 이미 정해져 있으면(look.confirmed) 그림 스타일은 묻지 않는다. 같은 에셋·같은 질문이 열려 있으면 바꿔 쓴다.',
    input: {
      ep: EpId.optional(),
      seq: SeqId.optional(),
      area: z.enum(['assets', 'shots', 'look']).default('assets'),
      items: z
        .array(
          z.object({
            tag: z.string().optional().describe('관련 에셋 @태그'),
            question: z.string().describe('한국어 질문 한 줄 (예: "S01 의 여인은 누구인가요?")'),
            current: z.string().describe('지금 임시로 정해 둔 값 — [이대로 OK] 를 누르면 이걸로 확정'),
            options: z.array(z.object({ label: z.string(), apply: ReviewApply.optional() })).max(4).default([]),
          }),
        )
        .min(1),
    },
    handler: async ({ ep, seq, area, items }, { store }) => {
      const out = await store.addReview(items.map((q) => ({ ...q, ep, seq, area, options: q.options })))
      return ok({ ok: true, ids: out.map((x) => x.id), note: '앱 화면에 확인 질문으로 떴습니다. 채팅에는 몇 개를 남겼는지만 짧게 말하세요.' })
    },
  }),
  defineTool({
    name: 'review_list',
    description: '확인 질문과 사용자의 답(status ok/applied/answered, answer)을 읽는다. answered 는 사용자가 직접 쓴 답 — 그대로 반영한다.',
    input: { status: z.enum(['open', 'resolved', 'all']).default('all') },
    handler: async ({ status }, { store }) => {
      const all = await store.listReview()
      const items = status === 'all' ? all : status === 'open' ? all.filter((x) => x.status === 'open') : all.filter((x) => x.status !== 'open')
      return ok(items.map(({ options, ...x }) => ({ ...x, options: options.map((o) => o.label) })))
    },
  }),
]
