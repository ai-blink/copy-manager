import { BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import { providerRegistry } from '@nut-tree-fork/nut-js'
import { focusPasteTarget, isPasteTargetClass } from './paste-target'
import type { WindowPlacement, WindowPosition, WindowSize } from '../shared/settings'

// frameless + alwaysOnTop + transparent 창. D5(갱신): 기본 "창 유지"(blur 무시).
// keepOpen=false 일 때만 blur→hide(자동숨김). 명시적 닫기는 ✕ 버튼만 담당한다.

// 직전 앱에 포커스를 되돌린 뒤 안정화될 때까지 기다리는 시간.
const PASTE_FOCUS_DELAY_MS = 180
export const DEFAULT_WINDOW_SIZE: Readonly<WindowSize> = { width: 760, height: 560 }
// 실수로 아주 작게 줄인 창이 그대로 남아 버튼을 누를 수 없게 되지 않도록, 다시 열 때는 이보다 작게 열지 않는다.
const MIN_RESTORED_SIZE: Readonly<WindowSize> = { width: 360, height: 300 }
// 사용자가 바꾼 것이 아니라 배율 반올림으로 보는 크기 차이.
const SIZE_ROUNDING_PX = 2
// 저장한 자리에 열었을 때 헤더가 이만큼은 보여야 사용자가 창을 다시 잡아 옮길 수 있다.
const MIN_VISIBLE_HEADER: Readonly<WindowSize> = { width: 120, height: 30 }

let win: BrowserWindow | null = null
// Alt+F4 같은 일반 창 닫기는 숨김으로 처리한다. 설정의 "앱 종료" 요청 때만 true로 전환한다.
let allowWindowCloseForQuit = false
// 창 유지 여부(설정 keepOpen, 기본 true). 시작 시 settings 에서 주입.
let keepOpen = true
// 항상 위(alwaysOnTop) 토글 상태(기본 true). 시작 시 저장된 설정을 주입한다.
let alwaysOnTop = true
// 전체 UI 배율(설정 uiScale, 기본 100%). 창 외곽 크기는 유지하고 렌더러만 확대/축소한다.
let uiScale = 1
// 창 배치(설정 windowPlacement, 기본 중앙). 실제 좌표는 현재 창이 있는 디스플레이 기준으로 계산한다.
let windowPlacement: WindowPlacement = 'center'
// 헤더 드래그 뒤 저장한 실제 창 좌표. 없으면 9분할 배치값을 사용한다.
let windowPosition: WindowPosition | null = null
// 사용자가 바꾼 창 크기(D51). 없으면 기본 크기로 연다.
let windowSize: WindowSize | null = null
// 열린 창에 정해 둔 크기와, 그 크기로 둔 직후 OS 가 알려 준 크기(배율 반올림으로 조금 다를 수 있다).
let openSize: WindowSize = DEFAULT_WINDOW_SIZE
let measuredSize: WindowSize = DEFAULT_WINDOW_SIZE
// 화면 캡처 방지(content protection, D28). 기본 true(보안 우선). 시작 시 settings 에서 주입.
// Windows: SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE, Win10 2004+) → 캡처에서 제외.
// 구버전은 WDA_MONITOR(검은색) 폴백. RDP 등 일부 원격 경로는 효과가 다를 수 있음.
let contentProtection = true
// S3e/D46: 마지막으로 활성화됐던 다른 앱의 창 — 붙여넣기 시 포커스 복원 대상.
let pasteTarget: number | null = null
// 감시 프로세스가 활성 창 변화를 알려 주는 동안 true. 아니면 단축키를 누른 순간의 활성 창으로 대신한다.
let isPasteTargetTracked = false

/** 창 생성. 핀 off 상태에서 포커스를 잃으면(blur) 자동 숨김. */
export function createWindow(): BrowserWindow {
  allowWindowCloseForQuit = false
  openSize = windowSize ? fitWindowSize(windowSize) : DEFAULT_WINDOW_SIZE
  win = new BrowserWindow({
    ...openSize,
    frame: false, // frameless
    alwaysOnTop,
    transparent: true, // transparent
    show: false,
    resizable: true,
    // 작업표시줄 + Alt+Tab 에 표시(key-demo-osk FocusProtection 패턴 이식).
    // skipTaskbar:true 는 WS_EX_TOOLWINDOW 를 붙여 작업표시줄·Alt+Tab 에서 제외함 → false 로 고정.
    // (OSK 의 WS_EX_NOACTIVATE 는 이식 안 함: copy-manager 는 열릴 때 포커스를 받아야 함)
    skipTaskbar: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true, // 보안 기본값
      nodeIntegration: false, // 보안 기본값
      sandbox: true
    }
  })

  // D5(갱신): keepOpen=false 일 때만 자동숨김(blur→hide). 기본(keepOpen=true)은 유지.
  win.on('blur', () => {
    if (!keepOpen) win?.hide()
  })

  // 프레임리스 앱에서 Alt+F4는 BrowserWindow의 close 이벤트로 들어온다.
  // 실수로 감시 프로세스까지 종료하지 않도록 숨기고, 명시적 종료만 통과시킨다.
  win.on('close', (event) => {
    if (allowWindowCloseForQuit) return
    event.preventDefault()
    win?.hide()
  })

  // 창만 활성화하는 것과 렌더러의 검색 입력에 포커스를 주는 것은 별개다.
  // 렌더러가 모달·메뉴 상태를 보고 안전할 때만 검색창으로 포커스를 되돌린다.
  win.on('focus', () => {
    win?.webContents.send('window:focused')
  })

  // D28: 화면 캡처 방지 적용(스크린샷/녹화/화면공유에서 창 제외). 시작 시 주입된 값 반영.
  win.setContentProtection(contentProtection)
  // 화면을 불러오기 전에 지정한 배율은 적용되지 않는다. 불러온 직후에 지정해 설정값과 보이는 크기를 맞춘다(D51).
  win.webContents.on('did-navigate', () => win?.webContents.setZoomFactor(uiScale))
  if (windowPosition) {
    applyWindowPosition()
  } else {
    applyWindowPlacement()
  }

  return win
}

/** 감시 프로세스가 알린 활성 창을 붙여넣기 대상으로 기억한다(D46). 창을 띄워 둔 채 앱을 옮겨 다녀도 최신 앱을 따른다. */
export function trackForeground(handle: number, className: string): void {
  isPasteTargetTracked = true
  if (isPasteTargetClass(className)) pasteTarget = handle
}

/** 감시가 끊기면 오래된 대상에 붙여넣지 않도록 비운다. */
export function resetForegroundTracking(): void {
  isPasteTargetTracked = false
  pasteTarget = null
}

/** 전역 핫키 콜백: 창을 복원·표시하고 포커스를 준다.
 * 활성 창 추적이 없을 때만 지금 활성 창을 기록해 붙여넣기 포커스 복원에 사용한다. */
export async function activateWindow(): Promise<void> {
  if (!win) return

  if (!isPasteTargetTracked && !win.isFocused()) {
    try {
      pasteTarget = await providerRegistry.getWindow().getActiveWindow()
    } catch {
      pasteTarget = null
    }
  }
  showWindow()
}

/** 창을 복원·표시하고 포커스를 준다. */
export function showWindow(): void {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** S3e: 붙여넣기 직전, 기억해 둔 직전 앱 창에 포커스를 되돌린다. 실제로 활성화됐을 때만 true(Ctrl+V 대상 확보). */
export function restoreLastActiveWindow(): Promise<boolean> {
  const windows = providerRegistry.getWindow()
  return focusPasteTarget(pasteTarget, {
    focus: (handle) => windows.focusWindow(handle),
    active: () => windows.getActiveWindow(),
    settle: () => new Promise((resolve) => setTimeout(resolve, PASTE_FOCUS_DELAY_MS))
  })
}

/** 창 유지 여부 설정(설정 keepOpen). false 면 blur 시 자동숨김. */
export function setKeepOpen(value: boolean): void {
  keepOpen = value
}

export function isKeepOpen(): boolean {
  return keepOpen
}

/** ✕ 버튼/명시적 닫기 — 창 숨김. */
export function hideWindow(): void {
  win?.hide()
}

/** 설정의 "앱 종료"처럼 사용자 의도가 명확한 종료만 창 close를 통과시킨다. */
export function permitWindowCloseForQuit(): void {
  allowWindowCloseForQuit = true
}

/** 헤더 📌 — 항상 위(alwaysOnTop) 토글. 새 상태 반환. */
export function toggleAlwaysOnTop(): boolean {
  alwaysOnTop = !alwaysOnTop
  win?.setAlwaysOnTop(alwaysOnTop)
  return alwaysOnTop
}

export function isAlwaysOnTop(): boolean {
  return alwaysOnTop
}

/** 저장된 항상 위 설정을 적용한다. 창 생성 전이면 다음 창 생성 시 반영된다. */
export function setAlwaysOnTop(value: boolean): void {
  alwaysOnTop = value
  win?.setAlwaysOnTop(value)
}

/** 전체 UI 배율을 적용한다. 설정 UI의 범위(75~150%) 밖 값은 무시한다. */
export function setUiScale(value: number): void {
  if (!Number.isFinite(value) || value < 0.75 || value > 1.5) return
  uiScale = value
  win?.webContents.setZoomFactor(value)
}

/** 9분할 배치값을 보관하고, 열린 창이면 현재 디스플레이에서 즉시 이동한다. */
export function setWindowPlacement(value: WindowPlacement): void {
  windowPlacement = value
  windowPosition = null
  applyWindowPlacement()
}

/** 저장된 창 좌표를 보관한다. 다음 창 생성 때 쓰며, 열려 있는 창은 움직이지 않는다 — 사용자가 둔 자리를 앱이 바꾸지 않는다(D51). */
export function setWindowPosition(value: WindowPosition | null): void {
  windowPosition = value ? { ...value } : null
}

/** 저장된 창 크기를 보관한다. 다음 창 생성 때 쓴다(D51). */
export function setWindowSize(value: WindowSize | null): void {
  windowSize = value ? { ...value } : null
}

/**
 * 창을 옮긴다. win.setPosition 은 지금 크기를 읽어 다시 쓰는데, Windows 배율이 125·150·175% 면
 * 반올림 때문에 옮길 때마다 1~2px 씩 커진다. 그래서 정해 둔 크기를 항상 함께 지정한다(D51).
 */
function moveWindow(x: number, y: number): void {
  if (!win) return
  win.setBounds({ x: Math.round(x), y: Math.round(y), ...openSize })
  measuredSize = win.getNormalBounds()
}

/** 최대화·최소화가 아닌 보통 상태의 창 자리와 크기. 배율 반올림 차이뿐이면 정해 둔 크기를 그대로 돌려준다. */
export function getWindowBounds(): Rectangle | null {
  if (!win) return null
  const bounds = win.getNormalBounds()
  const isRounding =
    Math.abs(bounds.width - measuredSize.width) <= SIZE_ROUNDING_PX &&
    Math.abs(bounds.height - measuredSize.height) <= SIZE_ROUNDING_PX
  if (!isRounding) {
    openSize = { width: bounds.width, height: bounds.height }
    measuredSize = openSize
  }
  return { x: bounds.x, y: bounds.y, ...openSize }
}

/** 저장한 크기가 열릴 화면보다 크거나 조작할 수 없을 만큼 작으면 맞춘다. */
function fitWindowSize({ width, height }: WindowSize): WindowSize {
  const { workArea } = windowPosition
    ? screen.getDisplayNearestPoint(windowPosition)
    : screen.getPrimaryDisplay()
  return {
    width: Math.min(Math.max(width, MIN_RESTORED_SIZE.width), workArea.width),
    height: Math.min(Math.max(height, MIN_RESTORED_SIZE.height), workArea.height)
  }
}

/** 헤더가 어느 화면에든 충분히 보이는 자리인지 — 일부러 가장자리나 두 화면에 걸쳐 둔 자리는 그대로 살린다. */
function isHeaderReachable({ x, y }: WindowPosition, width: number): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const visibleWidth = Math.min(x + width, workArea.x + workArea.width) - Math.max(x, workArea.x)
    const isVerticallyVisible =
      y >= workArea.y && y + MIN_VISIBLE_HEADER.height <= workArea.y + workArea.height
    return isVerticallyVisible && visibleWidth >= MIN_VISIBLE_HEADER.width
  })
}

/** 저장 위치로 연다. 모니터가 없어져 헤더를 잡을 수 없는 자리면 가장 가까운 작업 영역 안으로 보정한다. */
function applyWindowPosition(): void {
  if (!win || !windowPosition) return
  if (isHeaderReachable(windowPosition, openSize.width)) {
    moveWindow(windowPosition.x, windowPosition.y)
    return
  }

  const display = screen.getDisplayNearestPoint(windowPosition)
  const { x, y, width, height } = display.workArea
  const { width: windowWidth, height: windowHeight } = openSize
  const maxX = Math.max(x, x + width - windowWidth)
  const maxY = Math.max(y, y + height - windowHeight)
  const targetX = Math.min(Math.max(windowPosition.x, x), maxX)
  const targetY = Math.min(Math.max(windowPosition.y, y), maxY)
  moveWindow(targetX, targetY)
}

/** 작업표시줄을 제외한 현재 디스플레이의 작업 영역 안에서 창을 9분할 위치로 이동한다. */
function applyWindowPlacement(): void {
  if (!win) return
  getWindowBounds() // 방금 바꿔 아직 저장되지 않은 크기도 유지한다

  const display = screen.getDisplayMatching(win.getBounds())
  const { x, y, width, height } = display.workArea
  const { width: windowWidth, height: windowHeight } = openSize
  const maxX = Math.max(x, x + width - windowWidth)
  const maxY = Math.max(y, y + height - windowHeight)
  const centerX = x + (width - windowWidth) / 2
  const centerY = y + (height - windowHeight) / 2

  const isLeft =
    windowPlacement === 'top-left' ||
    windowPlacement === 'left' ||
    windowPlacement === 'bottom-left'
  const isRight =
    windowPlacement === 'top-right' ||
    windowPlacement === 'right' ||
    windowPlacement === 'bottom-right'
  const isTop =
    windowPlacement === 'top-left' || windowPlacement === 'top' || windowPlacement === 'top-right'
  const isBottom =
    windowPlacement === 'bottom-left' ||
    windowPlacement === 'bottom' ||
    windowPlacement === 'bottom-right'

  const targetX = isLeft ? x : isRight ? maxX : centerX
  const targetY = isTop ? y : isBottom ? maxY : centerY
  moveWindow(targetX, targetY)
}

/** 화면 캡처 방지 토글(설정 contentProtection, D28). true 면 스크린샷/녹화/화면공유에서 창 제외.
 * 시작 시(창 생성 전) 호출되면 값만 저장되고 createWindow 에서 실제 적용된다. */
export function setContentProtection(value: boolean): void {
  contentProtection = value
  win?.setContentProtection(value)
}

export function isContentProtection(): boolean {
  return contentProtection
}

export function getWindow(): BrowserWindow | null {
  return win
}
