---
name: conti-setup
description: |
  시나리오에서 세계관(시대·배경·톤)과 에셋(등장체 char / 배경 loc / 소품 prop)을 추출해
  project_update·assets_upsert로 등록하고, 표를 보여준 뒤 사용자 확인에서 멈춘다.
  승인되면 assets_generate로 시트 생성을 요청한다(유료 → 승인 카드).
  Use when: "에셋 추출", "세계관 분석", "등장인물 뽑아줘", "소스 분석", "셋업", "conti-setup",
  "캐릭터 시트 만들어", "에셋 생성".
allowed-tools: mcp__conti__review_ask, mcp__conti__review_list, mcp__conti__project_get, mcp__conti__project_update, mcp__conti__sequence_list, mcp__conti__scene_get, mcp__conti__source_context, mcp__conti__assets_list, mcp__conti__assets_upsert, mcp__conti__assets_generate, mcp__conti__soulid_create, mcp__conti__spec_toc, mcp__conti__spec_get, mcp__conti__ui_focus
---

# conti-setup — 세계관·에셋 추출

시나리오 텍스트 → 세계관 3항목 + 에셋 레지스트리. **이미지 생성은 별도 단계**이며 사용자 승인 뒤에만 요청한다.
모든 상태 변경은 `conti` 도구로 한다. 파일을 쓰지 않는다.

## Step 1 — 범위 확인

```json
project_get {}
sequence_list {}
```

- 사용자가 시퀀스를 지정했으면(`S41`, `S41-S45`, `EP01 전부`) 그 범위만. 없으면 전체.
- 이미 등록된 에셋이 있으면 `assets_list{ep:"EP01"}`로 읽어 **중복 등록을 피한다**(같은 tag·state면 upsert로 보강만).
- 에셋마다 `usedIn`에 **이 씬에 실제로 나오는 시퀀스만** 적는다. 이미 있는 에셋이 이 씬에도 나오면 `usedIn:["S41"]`만 주고 upsert한다 — 기존 씬과 합쳐진다(앱의 에셋 화면이 씬별 탭으로 나눠 보여 준다).
- 다른 씬에 **비슷하지만 다른** 것이 이미 있으면(같은 경찰차인데 도색·손상이 다름, 다른 차종) 덮어쓰지 말고 변형 태그로 새로 만든다: `@prop_경찰차_B`, 이름 `경찰차 B`. **같은 것**이면 새로 만들지 말고 기존 태그에 `usedIn`만 준다. 애매하면 표에 `← S01 경찰차와 같은 차인가요?`로 묻는다.

## Step 2 — 원문 규격 읽기 (필요한 구간만)

```json
spec_get {"spec":"cinedance","sections":["character-description-rule"]}
spec_get {"spec":"acting","sections":["6-the-character-acting-master-profile","7-eye-life-mandatory-in-every-profile-and-every-scene","9-voice-fixed-identity-never-adapted"]}
```

배경 카메라 앵커를 쓸 때만 추가: `spec_get {"spec":"lira","sections":["location-environment-soul-cinema"]}`.
파일 전체를 Read하지 않는다.

## Step 3 — 씬 읽기 → 세계관

시퀀스마다 `scene_get {"seq":"S41"}` (줄 단위 action/dialogue/paren). 큰 프로젝트면 대표 시퀀스 5~8개로 시대·배경·톤을 잡고, 나머지는 등장체·장소 이름만 훑는다.

**씬 하나만 가져왔어도 시대·인물 나이는 원작 전체에서 찾는다.** 이 씬 등장인물 이름으로
`source_context {"seq":"S03","names":["수아"]}` 를 먼저 부른다 — 원작의 모든 씬 헤딩과 연도·날짜·나이·시대어(조선·경성·총독…)가 나오는 줄을 준다.
- 원작에 근거가 있으면 그대로 쓰고 **근거 줄을 보고에 적는다** (예: "시대 1926년 — 6씬 49줄 신문 게시판").
- 근거가 없을 때만 임시값으로 두고 `review_ask` 로 묻는다. 이때 `current` 에 **"(원작에 없음 — 임시)"** 를 붙인다 — 사용자가 [이대로 OK] 를 누르기 전에 임시값임을 알 수 있게.
- 이 씬에 보이는 의상·소품만으로 시대를 짐작해 확정하지 않는다.

```json
project_update {"world":{"eraKo":"2020년대 현재","settingKo":"군산 외곽 항구도시, 겨울","toneKo":"건조한 범죄 드라마, 차가운 청회색"}}
```

그림 스타일은 사용자가 앞단(Sources 첫 카드)에서 정한 `project.look`(mode 콘티/룩, style 실사·애니·3D·직접 입력, `look.confirmed`)을 따른다. **`look.confirmed`가 true면 스타일을 묻지 않는다.** false이고 `project.style`도 비어 있을 때만 `review_ask`로 묻는다(선택지 apply 에 `project.look`). 브랜드명(Pixar/Disney)은 쓰지 않고 묘사형 문장으로 제안한다.

## Step 4 — 에셋 추출 규칙

| 종류 | kind | 포함 | state |
|---|---|---|---|
| 등장체 | `char` (subkind `human`/`animal`/`creature`) | 인물·동물·크리처 전부 | `base`, 젖음·손상·환복은 **별개 에셋** |
| 배경 | `loc` | 씬 헤딩의 장소 | `day`/`night`/`rain` — 시나리오에 실제로 나오는 상태만 |
| 소품 | `prop` | 손에 닿거나 플롯에 걸리는 물건 | `base`, 깨끗/손상/피묻음은 별개 |

- 태그: 등장체 `@해수`, 상태 변형 `@해수_wet`, 배경 `@loc_카페_night`, 소품 `@prop_권총`.
- 로봇·차량·말하는 물건처럼 등장체/소품이 애매하면 표에 `← 소품 아닌가요?`로 표시하고 사용자에게 맡긴다.
- 실존 인물 이름·IP·브랜드 금지. **나이는 쓴다**(앵커 공식 요구).
- 엑스트라(행인 다수)는 에셋으로 만들지 않고 샷의 `countsEn`에서 처리한다.

### 한·영 (모든 에셋)

팀은 **한글을 읽고 고치고**, 생성에는 **영문만** 쓰인다. 두 언어가 갈리지 않게 **한 칸은 한 곳에서만 쓴다**:
너는 영문 필드(`anchorEn`·`cameraAnchorEn`·`masterProfileEn`·`voiceEn`)만 쓴다. 한글 짝(`descriptionKo`·`cameraAnchorKo`·
`masterProfileKo`·`voiceKo`)은 **쓰지 않는다** — 앱이 네 영문을 번역해 만든다(영문과 함께 준 한글은 버려진다).
보고용 표의 한글 요약은 채팅에만 쓰고 저장하지 않는다.

### 등장체 필드

- `anchorEn`: CINEDANCE 공식 한 문장 — `age + role/body type + current state + 시각 앵커 + 행동에 필요한 소품/신체 상태. 100% matches the reference.`
  예: `28yo lean female detective, shoulder-length black hair tied back in a low ponytail, worn navy field jacket, right hand bandaged. 100% matches the reference.`
  - **외형만 쓴다** — 얼굴·체형·머리·의상·상처·몸과 옷의 상태(젖음·피·먼지). `current state` 는 몸·옷의 상태이지 **자세·동작이 아니다**.
    누워 있음·떠 있음·눈 감음·팔 벌림·달림·표정 같은 장면 속 자세는 넣지 않는다 — 시트는 서 있는 전신·뒷모습·초상으로 그려지므로 자세가 들어가면 지시가 부딪히고, 자세는 컷(샷 묘사)이 정한다.
  - 피부 광택·몸에 달라붙은 옷 같은 몸매 강조 표현은 쓰지 않는다. 속옷·잠옷류 의상은 원문대로 쓰되 옷 자체(재질·색·길이)만 담담히 적는다
    (이미지 모델의 안전 정책이 이런 조합을 거부한다 — 특히 나이가 어리게 적힌 인물).
  - 나이는 원작 근거(위 `source_context`)로 쓴다. 근거가 없으면 임시값 + `review_ask`.
- `masterProfileEn`: Acting §6 규격. **150–220단어 영문 한 문단**, 블록 순서 고정(`Character acting as NAME.` → 체형·자세 → 심리 엔진 → Vocal profile → 틱+트리거 → Walking style → `However, when X, …` 크랙 절 필수 → 선택적 softening target). eye life 포함. **의상·카메라·색은 넣지 않는다.**
- `voiceEn`: 1–2문장 따옴표. `"A 28-year-old Korean woman from a port city. Low dry alto; clipped, even pace; flattens further under pressure."` 씬마다 바꾸지 않는다.
- 동물·크리처도 마스터 프로필을 쓰되 종 특성으로 치환한다(Voice는 대사가 있을 때만).

### 배경 필드

- `anchorEn`: 장소 정체성 + 주요 요소 + 광원/색온도 한 문장.
- `cameraAnchorEn`: Lira 장소 템플릿의 카메라 앵커 — 단순한 표현으로(`high angle three-quarter wide shot, camera high above the room looking diagonally down at 45 degrees`). CCTV·fisheye 같은 용어 ✗. 인물 없음, 옵틱/DOF 언어 없음.

### 소품 필드

- `anchorEn`(형태·스케일·재질·마모·손 접촉 방식). 로고가 없어야 하면 긍정문(`plain unbranded matte surface`). 무기류는 중립적 재질·기능 서술.

## Step 5 — 등록

에셋마다 한 번씩:

```json
assets_upsert {"ep":"EP01","asset":{"tag":"@해수","kind":"char","subkind":"human","state":"base","nameKo":"해수","anchorEn":"28yo lean female detective, … 100% matches the reference.","masterProfileEn":"Character acting as 해수. …","voiceEn":"\"A 28-year-old …\"","usedIn":["S41","S42"]}}
assets_upsert {"ep":"EP01","asset":{"tag":"@loc_카페_night","kind":"loc","state":"night","nameKo":"카페","anchorEn":"…","cameraAnchorEn":"…","usedIn":["S41"]}}
assets_upsert {"ep":"EP01","asset":{"tag":"@prop_권총","kind":"prop","state":"base","nameKo":"권총","anchorEn":"…","usedIn":["S41"]}}
```

검증 오류가 돌아오면 그 항목만 고쳐 다시 보낸다(최대 3회).

## Step 6 — 표를 보여주고 멈춘다 (확인 지점 ②)

```
📋 에셋 목록 — EP01 (등장체 3 · 배경 2 · 소품 1)

| 종류 | 태그 | kind/state | 나오는 씬 | 비고 |
|---|---|---|---|---|
| char | @해수 | human/base | S41,S42 | |
| char | @로봇K9 | creature/base | S43 | ← 소품 아닌가요? |
| loc | @loc_카페_night | night | S41 | |
| prop | @prop_권총 | base | S41 | |

분류·목록을 고치거나 추가·삭제할 게 있으면 말씀하세요. 확정되면 "에셋 생성"으로 시트를 요청합니다.
```

**확인이 필요한 것(원문에 없는 정체·외형, 애매한 분류, 같은 물건인지 등)은 채팅에 번호 목록으로만 쓰지 말고 `review_ask`로 남긴다** — 앱의 에셋 화면에 "확인 필요"로 떠서 사용자가 [이대로 OK]·선택지·직접 답하기로 바로 처리한다.
- 항목마다 `question`(한 줄), `current`(지금 임시로 정한 값), `options` 2~3개. 선택지의 `apply.assets[{tag, patch}]`는 **영문 필드**(anchorEn 등)와 nameKo/state 로 쓴다 — 고르면 바로 저장되므로 완성된 문장이어야 한다.
- 예: `{"tag":"@여인_underwater","question":"S01 의 여인은 누구인가요?","current":"이름 없는 21세 여인, 긴 흑발, 흰 저고리","options":[{"label":"이후 씬의 해수","apply":{"assets":[{"tag":"@여인_underwater","patch":{"nameKo":"해수(바닷속)","anchorEn":"28yo lean Korean woman, …, fully submerged. 100% matches the reference."}}]}}]}`
- 채팅에는 "확인 필요 N개를 에셋 화면에 남겼습니다" 정도만 쓴다. 사용자가 직접 쓴 답(`review_list`의 answered)은 그대로 반영한다.

여기서 **반드시 멈춘다.** 유료 도구를 호출하지 않는다.

## Step 7 — 승인 후: 시트 생성 요청 (유료)

사용자가 생성을 요청하면 종류별 뷰를 안내하고 호출한다. 프롬프트는 앱이 에셋 필드 + Lira 템플릿으로 조립한다.

| 종류 | 생성물 | 모델 |
|---|---|---|
| char | Lira 3패널 시트 1장(정면 전신/후면 전신/클로즈업 초상) + 파생 `front/back/face` | soul → nano |
| loc | `wide` 정본 + `34`/`top`/`detail` 뷰 변경 (`top`은 LOCATION MAP 근거용) | soulcine → gpt |
| prop | `top`/`34`/`detail` | nano |

```json
assets_generate {"ep":"EP01","tags":["@해수","@loc_카페_night","@prop_권총"]}
```

→ `{requestId, count}`가 돌아오면: **"승인 카드가 떴습니다. 카드에서 [승인] / [1장만 먼저] / [거절]을 선택하세요."** 라고 말하고 기다린다. 크레딧 이야기는 하지 않는다.
일부만 원하면 `tags`를 줄인다. Soul ID는 사용자가 명시적으로 원할 때만 `soulid_create{ep, tag}`(유료, 승인 카드).

시트가 생기면 확인 지점 ③(에셋 시트 확정)이다 — 사용자가 얼굴·장소를 확정한 뒤에 콘티로 간다. 불일치가 있으면 모델이 아니라 **앵커 문장을 고친다**(`assets_upsert`로 해당 줄만 수정).
