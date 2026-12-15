// 컷마다 무엇으로 뽑나 — 스토리보드(흑백 스케치, 콘티 단계) 또는 이미지(룩 스타일 완성, 이미지 단계).
// 프로젝트 기본은 look.mode (conti = 스토리보드, look = 이미지), 컷마다 Shot.frame 으로 바꿀 수 있다.
import type { Project, Shot } from './schemas'

export type FrameKind = 'board' | 'image'

export function defaultFrameKind(project: Pick<Project, 'look'> | null | undefined): FrameKind {
  return project?.look?.mode === 'look' ? 'image' : 'board'
}

export function frameKind(shot: Pick<Shot, 'frame'>, project: Pick<Project, 'look'> | null | undefined): FrameKind {
  return shot.frame ?? defaultFrameKind(project)
}

/** 그 종류의 단계 — board → conti, image → image */
export const stageOf = (k: FrameKind) => (k === 'image' ? 'image' : 'conti') as 'conti' | 'image'
