import { describe, expect, it } from 'vitest'
import { defaultFrameKind, frameKind, stageOf } from './frames'

describe('frameKind', () => {
  const look = (mode: 'conti' | 'look') => ({ look: { mode, style: 'live' as const, customEn: '', customKo: '', resolution: '2k' as const, confirmed: true } })
  it('follows the project default when the shot has none', () => {
    expect(defaultFrameKind(look('conti'))).toBe('board')
    expect(defaultFrameKind(look('look'))).toBe('image')
    expect(defaultFrameKind(null)).toBe('board')
    expect(frameKind({}, look('look'))).toBe('image')
  })
  it('lets a shot override the default', () => {
    expect(frameKind({ frame: 'board' }, look('look'))).toBe('board')
    expect(frameKind({ frame: 'image' }, look('conti'))).toBe('image')
  })
  it('maps kinds to stages', () => {
    expect(stageOf('board')).toBe('conti')
    expect(stageOf('image')).toBe('image')
  })
})
