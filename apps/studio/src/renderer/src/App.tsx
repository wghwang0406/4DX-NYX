import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { assetSeqs } from '@conti/domain'
import Sidebar from './components/Sidebar'
import Header from './components/Header'
import Player from './components/Player'
import ShotDetail from './components/ShotDetail'
import ShotPreview from './components/ShotPreview'
import SheetPreview from './components/SheetPreview'
import LayoutPreview from './components/LayoutPreview'
import Timeline from './components/Timeline'
import ChatPanel from './components/ChatPanel'
import ShotTable from './components/ShotTable'
import MdPendingBar from './components/MdPendingBar'
import VersionsBar from './components/VersionsBar'
import StartScreen from './views/StartScreen'
import SourceView from './views/SourceView'
import SettingsView from './views/SettingsView'
import AssetsView from './views/AssetsView'
import SheetViewer from './components/SheetViewer'
import VideoView from './views/VideoView'
import NotifyBell from './components/NotifyBell'
import LookSettings, { lookSummary } from './components/LookSettings'
import ShotEditModal from './components/ShotEditModal'
import GroupControls from './components/GroupControls'
import SplitPane from './components/SplitPane'
import VideoModelBar from './components/VideoModelBar'
import ReviewPanel from './components/ReviewPanel'
import Onboarding from './views/Onboarding'
import type { UpdateInfo } from '../../shared/app-ipc'
import { ProjectProvider, useProject } from './state/project'
import { demoScenes, legacyNav, navItems, type NavItem, type Scene } from './data/sampleScene'
import { sequenceToScene } from './data/adapters'

export default function App() {
  const q = new URLSearchParams(window.location.search)
  const [onboard, setOnboard] = useState(false)
  const [update, setUpdate] = useState<UpdateInfo | null>(null)
  useEffect(() => {
    if (!window.conti?.app) return
    // 검증 실행(test=1)은 안내를 띄우지 않는다 — onboarding=1 이면 강제로
    // 팀 서버 브라우저는 처음 안내를 띄우지 않는다 (안내 완료 기록은 서버 PC 의 앱 설정이라)
    if (window.conti.mode !== 'web') void window.conti.app.settings().then((s) => setOnboard(q.get('onboarding') === '1' || (!s.onboarded && q.get('test') !== '1')))
    return window.conti.onUpdate((u) => void window.conti.app.settings().then((s) => s.skipVersion !== u.version && setUpdate(u)))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ProjectProvider>
      {update && (
        <div className="fixed top-2 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-accent/60 bg-panel px-4 py-2 text-[12.5px] shadow-xl">
          <span>
            새 버전 <b>NYX {update.version}</b> 이 나왔습니다 (지금 {update.current}){update.notes ? ` — ${update.notes}` : ''}
          </span>
          <button onClick={() => void window.conti.app.openDownload(update.url)} className="rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-white">
            내려받기
          </button>
          <button onClick={() => (void window.conti.app.setSettings({ skipVersion: update.version }), setUpdate(null))} className="text-[12px] text-muted hover:text-ink">
            나중에
          </button>
        </div>
      )}
      <Shell />
      {onboard && <Onboarding onDone={() => setOnboard(false)} />}
    </ProjectProvider>
  )
}

function Shell() {
  const { root, project, sequences, seq, setSeq, nav, setNav, close: closeProject } = useProject()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [selectedShot, setSelectedShot] = useState<string | null>(null)
  const [playhead, setPlayhead] = useState(0)
  const [showDiag, setShowDiag] = useState(() => new URLSearchParams(window.location.search).get('nav') === '설정')

  const demo = !root
  // Storyboard / Image 화면 안 탭 — 처음엔 프로젝트의 시작 탭(look.mode: conti = 스토리보드, look = 이미지)
  const [pictureTab, setPictureTab] = useState<'board' | 'image'>('board')
  const startTab = project?.look.mode === 'look' ? 'image' : 'board'
  const tabInitFor = useRef<string | null>(null)
  useEffect(() => {
    if (project && root && tabInitFor.current !== root) {
      tabInitFor.current = root
      setPictureTab(startTab)
    }
  }, [project, root, startTab])
  const scenes: Scene[] = useMemo(
    () => (demo ? demoScenes : sequences.map((s) => sequenceToScene(s, project?.title ?? '', pictureTab === 'image' ? 'image' : 'conti'))),
    [demo, sequences, project, pictureTab],
  )
  const activeSeq = demo ? demoScenes[0].seq : seq
  // 왼쪽 목록의 씬 › 어셋 (N) — 에피소드별 에셋을 불러 두고 바뀔 때마다 다시 센다 (나오는 씬 = usedIn ∪ 샷 태그)
  const [assetCounts, setAssetCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    if (demo) return
    let live = true
    const count = async () => {
      const next: Record<string, number> = {}
      for (const ep of [...new Set(sequences.map((s) => s.ep))]) {
        const assets = await window.conti.api.assets.list(ep).catch(() => [])
        const epSeqs = sequences.filter((s) => s.ep === ep)
        const seqsOf = assets.map((a) => assetSeqs(a, epSeqs))
        for (const s of epSeqs) next[s.seq] = seqsOf.filter((xs) => xs.includes(s.seq)).length
      }
      if (live) setAssetCounts(next)
    }
    void count()
    const off = window.conti.onStoreChange((c) => {
      if (c.type === 'assets') void count()
    })
    return () => {
      live = false
      off()
    }
  }, [demo, sequences])
  const scene = scenes.find((s) => s.seq === activeSeq) ?? scenes[0] ?? null
  const sequence = sequences.find((s) => s.seq === scene?.seq) ?? null

  const [playing, setPlaying] = useState(false)
  // 시트에서 샷 번호를 눌러 연 수정 창
  const [editShot, setEditShot] = useState<string | null>(null)
  // Conti 왼쪽 위: 컷 상세(기본) / 원본 영상(영상 입력 시퀀스만). 애니매틱 재생은 Conti Export 로 옮겼다.
  // Storyboard 오른쪽: 고른 컷 크게 / 시트 / 원본 영상(영상 입력 시퀀스만)
  const [contiTab, setContiTab] = useState<'detail' | 'sheet' | 'video'>('detail')
  // Video 화면의 타임라인 — 최종 이미지(없으면 콘티·룩)
  const videoScene = useMemo(() => (sequence && nav === 'Video' ? sequenceToScene(sequence, project?.title ?? '', 'video') : null), [sequence, nav, project])
  // Conti 시트 크게 보기·저장 (예전 Conti Export). ?lab=1 이면 Template Lab 으로 연다 (캡처용)
  const [sheetOpen, setSheetOpen] = useState(() => new URLSearchParams(window.location.search).get('lab') === '1')
  const videoTab = !!scene?.video && contiTab === 'video' && nav === 'Conti'

  useEffect(() => {
    setSelectedShot(null)
    setPlayhead(0)
    setPlaying(false)
    setContiTab('detail')
  }, [activeSeq])

  // 화면·탭을 바꾸면 멈춘다
  useEffect(() => {
    setPlaying(false)
  }, [nav, videoTab])

  // 타임라인이 있는 화면(Storyboard·Video) — 재생은 타임라인이 맡고, 원본 영상 탭이면 플레이어(<video>)가 맡는다
  const timelineScreen = (nav === 'Conti' || nav === 'Video') && !!scene
  const timelineScene = nav === 'Video' && videoScene ? videoScene : scene
  const lastTick = useRef(0)
  useEffect(() => {
    if (!playing || videoTab || !timelineScreen) return
    let raf = 0
    lastTick.current = performance.now()
    const end = timelineScene?.duration ?? 0
    const tick = (now: number) => {
      const dt = (now - lastTick.current) / 1000
      lastTick.current = now
      setPlayhead((p) => {
        const n = p + dt
        if (n >= end) {
          setPlaying(false)
          return end
        }
        return n
      })
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, videoTab, timelineScreen, timelineScene?.duration])

  // 플레이헤드가 다른 컷 안으로 들어가면 그 컷을 보여준다 (끌기·재생 모두). 컷 클릭은 플레이헤드를 컷 시작으로 옮기므로 그대로 맞는다.
  useEffect(() => {
    if (!timelineScreen || !timelineScene) return
    const under = timelineScene.shots.find((x) => playhead >= x.tIn && playhead < x.tOut) ?? (playhead >= timelineScene.duration ? timelineScene.shots[timelineScene.shots.length - 1] : undefined)
    if (under && under.no !== selectedShot) setSelectedShot(under.no)
  }, [playhead]) // eslint-disable-line react-hooks/exhaustive-deps

  // 끝에서 다시 누르면 처음부터 — Video 화면은 영상 타임라인 길이로 본다
  const duration = (nav === 'Video' && videoScene ? videoScene.duration : scene?.duration) ?? 0
  const playPause = useCallback(() => {
    setPlaying((v) => {
      if (!v && playhead >= duration - 0.05) setPlayhead(0)
      return !v
    })
  }, [playhead, duration])
  // Video 화면: 타임라인 재생에 맞춰 위 영상도 같이 돈다
  const videoClock = useMemo(
    () => (videoScene ? { playhead, playing, spans: Object.fromEntries(videoScene.shots.map((x) => [x.no, { tIn: x.tIn, tOut: x.tOut }])), onSeek: setPlayhead, onPlayPause: playPause } : undefined),
    [videoScene, playhead, playing, playPause],
  )

  // Space = 재생/멈춤 (타임라인이 있는 화면, 입력란에서는 무시)
  useEffect(() => {
    if (!timelineScreen) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.code !== 'Space' || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable) return
      e.preventDefault()
      playPause()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [playPause, timelineScreen])

  // 프로젝트가 바뀌면 선택·설정 화면을 접는다
  useEffect(() => {
    setSelectedShot(null)
    setPlayhead(0)
    setPlaying(false)
    setShowDiag(false)
  }, [root])

  // 메뉴 막대: 설정… / 새 프로젝트… (프로젝트가 열려 있으면 닫고 시작 화면의 만들기 칸으로)
  useEffect(
    () =>
      window.conti?.onMenu((a) => {
        if (a === 'settings') setShowDiag(true)
        else {
          sessionStorage.setItem('nyx_new_project', '1')
          void closeProject()
        }
      }),
    [closeProject],
  )

  // 캡처·검증용: ?shot=0020 이면 그 컷을 선택한 채로 연다
  useEffect(() => {
    const want = new URLSearchParams(window.location.search).get('shot')
    if (want && scene?.shots.some((x) => x.no === want) && !selectedShot) {
      setSelectedShot(want)
      const sh = scene.shots.find((x) => x.no === want)!
      setPlayhead(sh.tIn + 0.001)
    }
  }, [scene]) // eslint-disable-line react-hooks/exhaustive-deps

  // 컷을 고르면 플레이헤드도 그 컷으로 (재생 중이면 멈춤)
  const selectShot = useCallback(
    (no: string) => {
      setSelectedShot(no)
      setPlaying(false)
      // Video 화면은 영상 타임라인 기준 시각으로
      const sh = timelineScene?.shots.find((x) => x.no === no)
      if (sh) setPlayhead(sh.tIn + 0.001)
    },
    [timelineScene],
  )

  // 아무 컷도 안 골랐으면 첫 컷을 고른다 — Video 는 영상으로 보낸 컷 중에서. 위의 씬 전환 초기화보다 뒤에 둔다.
  const tabFirst = useMemo(() => {
    const live = sequence?.shots.filter((x) => !x.deleted) ?? []
    const fits = (x: (typeof live)[number]) => (nav === 'Video' ? !!x.toVideo : true)
    return { first: live.find(fits)?.no ?? null, has: (no: string | null) => !!no && live.some((x) => x.no === no && fits(x)) }
  }, [sequence, project, nav])
  const firstShot = sequence ? tabFirst.first : scene?.shots[0]?.no
  useEffect(() => {
    if (!(nav === 'Conti' || nav === 'Video')) return
    if (sequence ? tabFirst.has(selectedShot) : selectedShot) return
    if (firstShot) selectShot(firstShot)
  }, [nav, selectedShot, firstShot, selectShot, sequence, tabFirst])

  const changeDuration = useCallback(
    (shotId: string, sec: number) => {
      if (sequence) void window.conti.api.sequence.updateShot(sequence.seq, shotId, { durationSec: sec })
    },
    [sequence],
  )

  // 고른 컷의 종류 — 스토리보드면 스케치 크게·버전 막대, 이미지면 최종 이미지 크게
  const selShot = sequence?.shots.find((x) => x.no === selectedShot)
  const selKind = pictureTab
  const showVersions = !!(sequence && selShot && pictureTab === 'board')
  // 이미지 탭엔 타임라인이 없다 (Video 에 있음)
  const showTimeline = !sequence || pictureTab === 'board'

  if (!root && !demoMode()) return <StartScreen />

  const workArea =
    nav === 'Conti' ? (
      // Storyboard / Image = 한 화면, 안에 [스토리보드 | 이미지] 탭 (같은 컷들, 그림만 다름): 위 탭·룩·엔진(+모델) / 왼쪽 묶기·영상 모델·샷 표(컷마다 종류·영상으로) / 오른쪽 고른 컷 크게(종류대로)·시트 / 아래 버전·타임라인
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3 pt-0">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <div data-testid="picture-tabs" className="flex rounded-lg border border-line bg-panel p-0.5 text-[12.5px] font-medium">
              {(
                [
                  ['board', '스토리보드'],
                  ['image', '이미지'],
                ] as const
              ).map(([k, label]) => (
                <button key={k} data-picture-tab={k} onClick={() => setPictureTab(k)} className={`rounded-md px-4 py-1 ${pictureTab === k ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}>
                  {label}
                </button>
              ))}
            </div>
            <div className="min-w-0 flex-1">{project && <LookSettings variant="compact" withModel />}</div>
          </div>
          {sequence && <ReviewPanel area="shots" seq={sequence.seq} ep={sequence.ep} />}
        </div>
        {/* 위아래 경계 = 작업 칸 / 타임라인 (스토리보드 탭), 좌우 경계 = 표 / 큰 그림 — 끌어서 크기, 끝까지 끌면 닫힘 */}
        <SplitPane storageKey="split.timeline" dir="col" initial={0.68} min={0.35} max={0.85} labels={['작업', '타임라인']}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <SplitPane storageKey="split.storyboard" initial={0.6} min={0.3} max={0.8} labels={['샷 목록', '큰 그림']}>
          {sequence && (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              {pictureTab === 'image' && selectedShot && <GroupControls sequence={sequence} shotNo={selectedShot} />}
              {pictureTab === 'image' && <VideoModelBar sequence={sequence} shotNo={selectedShot} />}
              <ShotTable sequence={sequence} tab={pictureTab} selectedShot={selectedShot} onSelect={selectShot} onOpenVideo={() => setNav('Video')} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-1.5">
            <div className="flex shrink-0 items-center gap-1 text-[11.5px]" data-testid="conti-tabs">
              {(
                [
                  ['detail', '컷 크게'],
                  ...(selKind === 'image' ? [] : ([['sheet', '시트']] as const)),
                  ...(scene?.video ? ([['video', '원본 영상']] as const) : []),
                ] as Array<readonly ['detail' | 'sheet' | 'video', string]>
              ).map(([k, label]) => (
                <button key={k} data-conti-tab={k} onClick={() => setContiTab(k)} className={`rounded-md px-2.5 py-0.5 ${contiTab === k ? 'bg-accent-soft text-ink' : 'text-muted hover:text-ink'}`}>
                  {label}
                </button>
              ))}
              {contiTab === 'sheet' && selKind !== 'image' && sequence && (
                <button data-testid="sheet-open" onClick={() => setSheetOpen(true)} title="시트 전체를 크게 보고 저장" className="ml-auto flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11px] text-muted hover:text-ink">
                  <Maximize2 size={11} /> 크게 보기·저장
                </button>
              )}
            </div>
            {videoTab ? (
              <Player scene={scene!} playhead={playhead} onSeek={setPlayhead} playing={playing} onPlayPause={playPause} onEnded={() => setPlaying(false)} sequence={sequence} />
            ) : (contiTab === 'sheet' && selKind !== 'image') || !sequence ? (
              sequence ? (
                <LayoutPreview seq={sequence.seq} mode="single" selectedShot={selectedShot} onSelect={selectShot} onOpenShot={setEditShot} title={project ? `시트 미리보기 · ${lookSummary(project)}` : undefined} className="flex-1" />
              ) : (
                <SheetPreview scene={scene!} selectedShot={selectedShot} onSelect={selectShot} />
              )
            ) : selKind === 'image' ? (
              <ShotPreview sequence={sequence} selectedShot={selectedShot} stage="image" />
            ) : (
              <ShotDetail scene={scene!} sequence={sequence} selectedShot={selectedShot} onSelect={selectShot} />
            )}
          </div>
        </SplitPane>
        {editShot && sequence && scene && (
          <ShotEditModal
            scene={scene}
            sequence={sequence}
            shotNo={editShot}
            onClose={() => setEditShot(null)}
            onSelect={(no) => {
              setEditShot(no)
              selectShot(no)
            }}
          />
        )}
        {showVersions && sequence && selectedShot && <VersionsBar sequence={sequence} selectedShot={selectedShot} />}
        </div>
        {showTimeline && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Timeline scene={scene!} playhead={playhead} onSeek={setPlayhead} selectedShot={selectedShot} onSelect={selectShot} onDurationChange={sequence ? changeDuration : undefined} playing={playing} onPlayPause={playPause} />
          </div>
        )}
        </SplitPane>
      </div>
    ) : nav === 'Video' && sequence ? (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col pb-3">
        <SplitPane storageKey="split.videoTimeline" dir="col" initial={0.66} min={0.35} max={0.85} labels={['영상', '타임라인']}>
        <VideoView sequence={sequence} selectedShot={selectedShot} onSelect={selectShot} clock={videoClock} />
        {videoScene && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col px-3">
            <Timeline scene={videoScene} playhead={playhead} onSeek={setPlayhead} selectedShot={selectedShot} onSelect={selectShot} onDurationChange={changeDuration} playing={playing} onPlayPause={playPause} />
          </div>
        )}
        </SplitPane>
      </div>
    ) : (
      <ComingSoon nav={nav} />
    )

  return (
    <div className="flex h-full">
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((v) => !v)}
        projectTitle={project?.title ?? '데모'}
        scenes={scenes}
        activeSeq={scene?.seq ?? ''}
        onSelectScene={setSeq}
        assetCounts={assetCounts}
        onOpenAssets={(s) => {
          setSeq(s)
          setShowDiag(false)
          setNav('Assets')
        }}
        nav={nav}
        onSelectNav={(n) => {
          setShowDiag(false)
          setNav(n)
        }}
        onDiagnostics={() => setShowDiag(true)}
        diagActive={showDiag}
        demo={demo}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <Header
          scene={scene}
          scenes={scenes}
          onSwitch={setSeq}
          projectTitle={project?.title ?? '데모'}
          inset={!sidebarOpen && window.conti.mode !== 'web' && window.conti.platform === 'darwin'}
          right={
            <NotifyBell
              root={root}
              onGo={(t) => {
                setShowDiag(false)
                if (t.seq && sequences.some((s) => s.seq === t.seq)) setSeq(t.seq)
                const nav = (navItems as readonly string[]).includes(t.nav) ? (t.nav as NavItem) : legacyNav[t.nav]
                if (nav) setNav(nav)
                if (t.shotNo) setTimeout(() => selectShot(t.shotNo!), 50)
              }}
            />
          }
        />
        {!demo && <MdPendingBar />}
        {showDiag ? <SettingsView /> : nav === 'Sources' ? <SourceView /> : nav === 'Assets' && !demo ? <AssetsView /> : !scene ? <EmptyState /> : workArea}
        {sheetOpen && sequence && nav === 'Conti' && !showDiag && <SheetViewer seq={sequence.seq} selectedShot={selectedShot} onSelect={selectShot} onClose={() => setSheetOpen(false)} />}
      </main>

      {/* 프로젝트가 바뀌면 채팅 패널을 새로 (스레드는 프로젝트마다 따로 저장된다) */}
      <ChatPanel key={root ?? 'none'} scene={scene} selectedShot={selectedShot} demo={demo} />
    </div>
  )
}

// 개발 중 StartScreen 을 건너뛰고 데모 데이터를 보려면 ?demo=1
function demoMode(): boolean {
  return new URLSearchParams(window.location.search).get('demo') === '1'
}

function EmptyState() {
  const { setNav } = useProject()
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="rounded-lg border border-dashed border-line p-8 text-center">
        <div className="text-[14px] font-medium">아직 시퀀스가 없습니다</div>
        <div className="mt-1 text-[12px] text-muted">Sources 에서 시나리오나 영상을 가져오면 씬이 시퀀스로 만들어집니다.</div>
        <button onClick={() => setNav('Sources')} className="mt-4 rounded-md bg-accent px-4 py-1.5 text-[12.5px] font-medium text-white">
          Sources 로 가기
        </button>
      </div>
    </div>
  )
}

function ComingSoon({ nav }: { nav: string }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="rounded-lg border border-dashed border-line px-8 py-6 text-center">
        <div className="text-[14px] font-medium">{nav}</div>
        <div className="mt-1 text-[12px] text-muted">다음 마일스톤에서 붙습니다.</div>
      </div>
    </div>
  )
}
