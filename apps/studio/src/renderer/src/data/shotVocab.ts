// 샷 표 고치기에 쓰는 말 — 한글로 고르고(화면), 영문 값으로 저장(프롬프트에 그대로 들어감).

export const SIZE_KO: Record<string, string> = {
  EWS: '익스트림 와이드',
  WS: '와이드',
  MWS: '미디엄 와이드',
  MS: '미디엄',
  MCU: '미디엄 클로즈업',
  CU: '클로즈업',
  ECU: '익스트림 클로즈업',
  POV: '시점(POV)',
  INSERT: '인서트',
  OTS: '오버 더 숄더',
}
export const SIZE_EN: Record<string, string> = {
  EWS: 'extreme wide shot',
  WS: 'wide shot',
  MWS: 'medium wide shot',
  MS: 'medium shot',
  MCU: 'medium close-up',
  CU: 'close-up',
  ECU: 'extreme close-up',
  POV: 'point-of-view shot',
  INSERT: 'insert shot',
  OTS: 'over-the-shoulder shot',
}

export const ANGLES: Array<{ ko: string; en: string }> = [
  { ko: '아이 레벨', en: 'eye level' },
  { ko: '로우 앵글', en: 'low angle' },
  { ko: '하이 앵글', en: 'high angle' },
  { ko: '버즈아이(수직 위)', en: "bird's-eye view" },
  { ko: '웜즈아이(수직 아래)', en: "worm's-eye view" },
  { ko: '더치 앵글(기울임)', en: 'dutch angle' },
  { ko: '오버헤드', en: 'overhead' },
]

export const CAMERAS: Array<{ ko: string; en: string }> = [
  { ko: '고정', en: 'static' },
  { ko: '팬 왼쪽', en: 'slow pan left' },
  { ko: '팬 오른쪽', en: 'slow pan right' },
  { ko: '틸트 위', en: 'tilt up' },
  { ko: '틸트 아래', en: 'tilt down' },
  { ko: '트래킹(옆을 따라감)', en: 'tracking alongside' },
  { ko: '팔로우(뒤를 따라감)', en: 'follow from behind' },
  { ko: '달리 인', en: 'dolly in' },
  { ko: '달리 아웃', en: 'dolly out' },
  { ko: '줌 인', en: 'zoom in' },
  { ko: '줌 아웃', en: 'zoom out' },
  { ko: '핸드헬드', en: 'handheld' },
  { ko: '크레인 업', en: 'crane up' },
  { ko: '크레인 다운', en: 'crane down' },
  { ko: '오빗(주위를 돎)', en: 'orbit' },
]

/** 대각 화각 (Cinedance) */
export const FOVS: Array<{ deg: number; ko: string }> = [
  { deg: 107, ko: '107° 초광각' },
  { deg: 84, ko: '84° 광각' },
  { deg: 63, ko: '63°' },
  { deg: 47, ko: '47° 표준' },
  { deg: 29, ko: '29° 망원' },
  { deg: 18, ko: '18° 장망원' },
  { deg: 8, ko: '8° 초망원' },
]

const norm = (s?: string) => (s ?? '').trim().toLowerCase()
/** 저장된 영문 값 → 한글 (모르는 값은 그대로) */
export const koOf = (list: Array<{ ko: string; en: string }>, en?: string) => list.find((x) => norm(x.en) === norm(en))?.ko ?? en ?? ''
