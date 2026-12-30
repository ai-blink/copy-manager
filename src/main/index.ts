import { app, BrowserWindow, clipboard, ipcMain, nativeImage, dialog, shell } from 'electron'
import { join } from 'node:path'
import { appendFileSync } from 'node:fs'
import {
  AUTOSTART_ARG,
  isAutostart,
  loadHistoryOrRecover,
  runStartup,
  type RecoveryChoice
} from './startup'
import {
  ClipboardStore,
  captureOnce,
  classifyText,
  historyView,
  isExcludedFromHistory,
  type ClipboardReader,
  type ClipItem
} from '../shared/clipboard-store'
import {
  SettingsStore,
  DEFAULT_SETTINGS,
  normalizeKeepCount,
  type AppSettings,
  type WindowPosition,
  type WindowSize
} from '../shared/settings'
import { resolveLang, t, type I18nKey, type Lang, type WithResolvedLanguage } from '../shared/i18n'
import {
  createWindow,
  getWindow,
  setKeepOpen,
  setAlwaysOnTop,
  setUiScale,
  setWindowPlacement,
  setWindowPosition,
  setWindowSize,
  getWindowBounds,
  DEFAULT_WINDOW_SIZE,
  setContentProtection,
  hideWindow,
  permitWindowCloseForQuit,
  toggleAlwaysOnTop,
  restoreLastActiveWindow,
  resetForegroundTracking,
  showWindow,
  trackForeground
} from './window'
import { registerHotkey, unregisterHotkey, replaceHotkey } from './hotkey'
import { sendCtrlV, type PasteResult } from './paste'
import { createSafeStorageCipher } from './cipher'
import { createTray } from './tray'
import {
  startWindowsClipboardWatcher,
  type ClipboardWatcherHandle
} from './clipboard-watcher'

// 변경 이벤트가 정상일 때는 이미지 PNG 재인코딩을 줄이고, 준비/장애 중에는 빠른 폴링으로 보완한다.
const POLL_INTERVAL_MS = 250
const HEALTHY_POLL_INTERVAL_MS = 5_000
const HISTORY_SAVE_DEBOUNCE_MS = 350
const HISTORY_FILE = 'clip-history.json'
const SETTINGS_FILE = 'settings.json'
// 헤더를 드래그하는 동안 설정 파일을 계속 쓰지 않도록, 멈춘 뒤 한 번만 저장한다.
const WINDOW_POSITION_SAVE_DELAY_MS = 250

// electron clipboard 로 ClipboardReader 포트를 구현(캡처 로직 자체는 shared 모듈에).
const electronReader: ClipboardReader = {
  readText: () => clipboard.readText(),
  readImageDataUrl: () => {
    const img = clipboard.readImage()
    return img.isEmpty() ? null : img.toDataURL()
  },
  isExcluded: () => isExcludedFromHistory(clipboard)
}

let store: ClipboardStore | null = null
let settings: SettingsStore | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let clipboardWatcher: ClipboardWatcherHandle | null = null
let historySaveTimer: ReturnType<typeof setTimeout> | null = null
let windowPositionTimer: ReturnType<typeof setTimeout> | null = null
/** 앱이 방금 쓴 클립보드 값. 키가 내용뿐이면 무기한 남아 정당한 재복사를 삼키므로 만료 시각을 둔다. */
let suppressedCapture: (Pick<ClipItem, 'type' | 'content'> & { expiresAt: number }) | null = null
const SUPPRESS_TTL_MS = 1_500
/**
 * 마지막으로 확인한 OS 클립보드 내용. 안전망 폴링은 이 값에서 바뀌었을 때만 적재한다.
 * 그러지 않으면 방금 삭제·수정한 항목이 클립보드에 남아 있는 동안 폴링이 새 항목으로 되살린다(D44).
 */
let lastSeenContent: string | null = null
const WATCHER_RESTART_DELAY_MS = 2_000
let watcherRestartTimer: ReturnType<typeof setTimeout> | null = null
let appQuitting = false
let historyFlushedForQuit = false
/** 시작 중에 생긴 알릴 일. 화면이 준비되면 한 번에 가져가 보여 준다. */
let startupNotices: { key: I18nKey; vars?: Record<string, string | number> }[] = []

/** 설정의 language 값 + OS 로케일로 현재 표시 언어를 정한다(D42 i18n). */
function currentLang(): Lang {
  return resolveLang(settings?.get().language ?? DEFAULT_SETTINGS.language, app.getLocale())
}

/** IPC 로 렌더러에 넘기는 설정에 resolvedLanguage(현재 표시 언어)를 붙인다. 저장 대상 아님. */
function toClientSettings(s: AppSettings): WithResolvedLanguage<AppSettings> {
  return { ...s, resolvedLanguage: currentLang() }
}

function getAppInfo(): { version: string; mode: string; title: string } {
  const lang = currentLang()
  const version = app.getVersion()
  const mode = t(lang, app.isPackaged ? 'appMode.packaged' : 'appMode.dev')
  const title = t(lang, 'windowTitle', { version, mode })
  return { version, mode, title }
}

function getWindowTitle(): string {
  return getAppInfo().title
}

function notifyRenderer(): void {
  getWindow()?.webContents.send('history:changed')
}

const SAVE_RETRY_DELAY_MS = 300

/**
 * 사용자가 누른 일의 결과를 파일에 저장한다. 백신 등이 파일을 잠깐 잡고 있을 수 있어 한 번 더 시도하고,
 * 그래도 안 되면 화면에 알린다. 예외를 던지면 화면이 갱신되지 않아 버튼이 안 눌린 것처럼 보인다(D52).
 */
async function saveOrReport(save: () => Promise<void>): Promise<boolean> {
  try {
    await save().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, SAVE_RETRY_DELAY_MS))
      await save()
    })
    return true
  } catch (err) {
    console.warn('[copy-manager] 저장 실패:', err)
    getWindow()?.webContents.send('storage:save-failed')
    return false
  }
}

function saveSettings(target: SettingsStore): Promise<boolean> {
  return saveOrReport(() => target.save())
}

/** 바뀐 기록을 화면에 먼저 보이고 저장한다. */
function commitHistory(s: ClipboardStore): Promise<boolean> {
  notifyRenderer()
  return saveOrReport(() => s.save())
}

function notifySettings(s: AppSettings): void {
  getWindow()?.webContents.send('settings:changed', toClientSettings(s))
}

function isSameWindowPosition(a: WindowPosition | null, b: WindowPosition): boolean {
  return a?.x === b.x && a.y === b.y
}

function isSameWindowSize(a: WindowSize, b: WindowSize): boolean {
  return a.width === b.width && a.height === b.height
}

/** 창을 옮기거나 크기를 바꾸는 일이 멈춘 뒤 실제 자리와 크기를 저장한다. 창은 건드리지 않는다(D51). */
async function persistWindowBounds(): Promise<void> {
  const bounds = getWindowBounds()
  if (!settings || !bounds) return
  const saved = settings.get()
  const position = { x: bounds.x, y: bounds.y }
  const size = { width: bounds.width, height: bounds.height }
  const isResized = !isSameWindowSize(saved.windowSize ?? DEFAULT_WINDOW_SIZE, size)
  if (!isResized && isSameWindowPosition(saved.windowPosition, position)) return

  setWindowPosition(position)
  const next = settings.set({ windowPosition: position, ...(isResized ? { windowSize: size } : {}) })
  setWindowSize(next.windowSize)
  await settings.save()
  notifySettings(next)
}

function scheduleWindowBoundsSave(): void {
  if (windowPositionTimer) clearTimeout(windowPositionTimer)
  windowPositionTimer = setTimeout(() => {
    windowPositionTimer = null
    void persistWindowBounds().catch((err: unknown) => {
      console.warn('[copy-manager] 창 위치·크기 저장 실패:', err)
    })
  }, WINDOW_POSITION_SAVE_DELAY_MS)
}

function watchWindowBounds(win: BrowserWindow): void {
  win.on('move', scheduleWindowBoundsSave)
  win.on('resize', scheduleWindowBoundsSave)
}

/**
 * D30: 윈도우 시작(로그인) 시 자동 실행을 OS 로그인 항목에 반영.
 * Windows 에서는 `HKCU\...\Run` 레지스트리에 실행 파일 경로를 등록/해제한다.
 * dev(비패키징)에서는 execPath 가 electron.exe 라 자동 실행이 무의미 → 스킵(설정값은 저장됨).
 */
function applyLaunchAtStartup(enabled: boolean): void {
  if (!app.isPackaged) {
    console.warn('[copy-manager] launchAtStartup 는 패키징(빌드)된 앱에서만 반영됩니다(dev 스킵).')
    return
  }
  app.setLoginItemSettings({ openAtLogin: enabled, args: [AUTOSTART_ARG] })
}

/** 설정 변경의 main 측 부수효과 적용: 유지 개수·창 동작 등. 핫키는 전용 IPC에서 원자적으로 처리한다. */
function applySettingsSideEffects(prev: AppSettings, next: AppSettings, s: ClipboardStore): void {
  if (next.keepCount !== prev.keepCount) {
    s.setMaxSize(next.keepCount)
  }
  if (next.keepOpen !== prev.keepOpen) {
    setKeepOpen(next.keepOpen)
  }
  if (next.uiScale !== prev.uiScale) {
    setUiScale(next.uiScale)
  }
  if (next.windowPlacement !== prev.windowPlacement) {
    setWindowPlacement(next.windowPlacement)
  }
  if (next.contentProtection !== prev.contentProtection) {
    setContentProtection(next.contentProtection) // D28: 캡처 방지 즉시 반영
  }
  if (next.launchAtStartup !== prev.launchAtStartup) {
    applyLaunchAtStartup(next.launchAtStartup) // D30: 자동 실행 즉시 반영
  }
  if (next.language !== prev.language) {
    getWindow()?.setTitle(getWindowTitle()) // D42: 창 제목도 즉시 새 언어로 갱신
  }
}

function loadRenderer(win: BrowserWindow): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * snapshotText 는 감시 프로세스가 변경 시점에 읽은 텍스트다 — 이후 덮어써져도 그 시점 값을 잃지 않는다(D43).
 * isRecheck 는 변경 신호 없이 현재 값을 다시 보는 경우(안전망 폴링·감시 시작 직후)다. 마지막 확인 값과 같으면 건너뛴다(D44).
 */
function captureCurrentClipboard(s: ClipboardStore, isRecheck: boolean, snapshotText?: string): void {
  const reader: ClipboardReader =
    snapshotText === undefined
      ? electronReader
      : { readText: () => snapshotText, readImageDataUrl: () => null }
  try {
    const added = captureOnce(reader, s, (type, content) => {
      const unchanged = content === lastSeenContent
      lastSeenContent = content
      if (isRecheck && unchanged) return true
      if (!suppressedCapture) return false
      if (
        Date.now() <= suppressedCapture.expiresAt &&
        suppressedCapture.type === type &&
        suppressedCapture.content === content
      ) {
        return true
      }
      suppressedCapture = null
      return false
    })
    if (added) {
      scheduleHistorySave(s)
      notifyRenderer() // S3: 새 항목 적재 시 렌더러 그리드 갱신
    }
  } catch (err) {
    // 다른 프로세스가 클립보드를 잠시 점유했으면 다음 변경 이벤트/안전망 폴링에서 재시도한다.
    console.warn('[copy-manager] 클립보드 읽기 실패(재시도 예정):', err)
  }
}

function startClipboardCapture(s: ClipboardStore): void {
  setClipboardPolling(s, POLL_INTERVAL_MS)
  startClipboardWatcher(s)
}

function setClipboardPolling(s: ClipboardStore, intervalMs: number): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => captureCurrentClipboard(s, true), intervalMs)
}

/** 감시 프로세스가 죽거나 준비 실패하면 폴링만 남지 않도록 지연 후 다시 띄운다. */
function startClipboardWatcher(s: ClipboardStore): void {
  // 감시 프로세스는 준비 직후 현재 클립보드를 한 번 알린다. 새 복사가 아니므로 폴링과 같은 규칙으로 본다.
  let isFirstSignal = true
  clipboardWatcher = startWindowsClipboardWatcher({
    onChange: (snapshotText) => {
      captureCurrentClipboard(s, isFirstSignal, snapshotText)
      isFirstSignal = false
    },
    onReady: () => {
      setClipboardPolling(s, HEALTHY_POLL_INTERVAL_MS)
      console.info('[copy-manager] Windows 클립보드 변경 감시 시작')
    },
    onForeground: trackForeground,
    // 스냅샷 읽기가 50ms 이상 걸렸거나 실패한 경우만 온다 — 연속 복사 유실 의심 시 가장 먼저 볼 로그.
    onDiagnostic: (message) => console.warn('[copy-manager] 클립보드 스냅샷 진단:', message),
    onError: (err) => {
      console.warn('[copy-manager] 변경 감시 실패 — 250ms 폴링 유지 후 재시작 예정:', err)
      setClipboardPolling(s, POLL_INTERVAL_MS)
      clipboardWatcher?.stop()
      clipboardWatcher = null
      resetForegroundTracking()
      if (appQuitting || watcherRestartTimer) return
      watcherRestartTimer = setTimeout(() => {
        watcherRestartTimer = null
        if (!appQuitting) startClipboardWatcher(s)
      }, WATCHER_RESTART_DELAY_MS)
    }
  })
}

/** 연속 복사 중에는 메모리/UI를 즉시 갱신하고, 전체 파일 저장은 마지막 변경 뒤 한 번 수행한다. */
function scheduleHistorySave(s: ClipboardStore): void {
  if (historySaveTimer) clearTimeout(historySaveTimer)
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null
    void s.save().catch((err: unknown) => {
      console.warn('[copy-manager] 클립보드 히스토리 저장 실패:', err)
    })
  }, HISTORY_SAVE_DEBOUNCE_MS)
}

/** 종료 직전 대기 중인 디바운스 저장까지 모두 디스크에 반영한다. */
async function flushHistorySave(s: ClipboardStore): Promise<void> {
  if (historySaveTimer) {
    clearTimeout(historySaveTimer)
    historySaveTimer = null
  }
  await s.save()
}

/** 중복 제거 직후 현재 OS 클립보드가 폴링으로 즉시 다시 적재되지 않도록 억제한다. */
function suppressCurrentClipboardCapture(): void {
  const expiresAt = Date.now() + SUPPRESS_TTL_MS
  const image = electronReader.readImageDataUrl()
  if (image) {
    suppressedCapture = { type: 'image', content: image, expiresAt }
    return
  }
  const text = electronReader.readText()
  suppressedCapture =
    text.trim().length > 0 ? { type: classifyText(text), content: text, expiresAt } : null
}

/** 삭제·초기화 뒤에는 이전 억제가 같은 내용의 정당한 재복사를 막지 않게 즉시 해제한다. */
function clearCaptureSuppression(): void {
  suppressedCapture = null
}

/** id 항목을 OS 클립보드에 쓴다(텍스트/링크/코드=텍스트, 이미지=dataURL). */
function writeItemToClipboard(item: ClipItem): void {
  if (item.type === 'image') {
    clipboard.writeImage(nativeImage.createFromDataURL(item.content))
  } else {
    clipboard.writeText(item.content)
  }
}

/**
 * 앱에서 항목을 복사·붙여넣기 한 직후 히스토리를 정리한다(D34).
 * - 새 카드를 만들지 않고 그 항목을 맨 앞으로 승격해 중복 카드를 막는다.
 * - 방금 쓴 클립보드 값은 캡처를 억제한다. 이미지는 클립보드 왕복 재인코딩으로
 *   dataURL 바이트가 달라질 수 있어 다시 읽은 값을 쓴다.
 */
function promoteAfterCopy(s: ClipboardStore, item: ClipItem): void {
  if (item.type === 'image') {
    suppressCurrentClipboardCapture()
  } else {
    suppressedCapture = { type: item.type, content: item.content, expiresAt: Date.now() + SUPPRESS_TTL_MS }
  }
  if (!s.promote(item.id)) return
  scheduleHistorySave(s)
  notifyRenderer()
}

function registerIpc(s: ClipboardStore): void {
  // 최소 IPC 표면만 노출(보안).
  ipcMain.handle('app:get-info', () => getAppInfo())
  ipcMain.handle('app:take-startup-notice', (): string | null => {
    const lang = currentLang()
    const lines = startupNotices.map(({ key, vars }) => t(lang, key, vars))
    startupNotices = []
    return lines.length > 0 ? lines.join('\n\n') : null
  })
  ipcMain.handle('history:get', (_e, query: unknown) => historyView(s.getAll(), query))
  ipcMain.handle('item:get', (_e, id: unknown) => s.getAll().find((item) => item.id === id))

  // ✕ 버튼/명시적 닫기 — 창 숨김(D5 갱신: blur 자동숨김 대신 명시 닫기)
  ipcMain.on('window:hide', () => {
    hideWindow()
  })

  // Alt+F4/헤더 ✕는 창만 숨긴다. 앱 종료는 설정의 명시적 버튼만 사용한다.
  // before-quit의 저장 flush가 끝난 뒤에도 close가 다시 막히지 않게 먼저 허용한다.
  ipcMain.on('app:quit', () => {
    permitWindowCloseForQuit()
    app.quit()
  })

  // 헤더 📌 — 항상 위(alwaysOnTop) 토글. 새 상태를 저장해 단축키 재호출·재시작 뒤에도 유지.
  ipcMain.handle('window:toggle-aot', async (): Promise<boolean> => {
    const alwaysOnTop = toggleAlwaysOnTop()
    if (!settings) return alwaysOnTop
    const next = settings.set({ alwaysOnTop })
    await saveSettings(settings)
    notifySettings(next)
    return alwaysOnTop
  })

  // 클릭=복사: 클립보드에 쓰기만(창 유지) — D12. 그 항목은 맨 앞으로 승격(D34)
  ipcMain.handle('clip:copy', (_event, rawId: unknown): boolean => {
    const item = s.getAll().find((i) => i.id === rawId)
    if (!item) return false
    writeItemToClipboard(item)
    promoteAfterCopy(s, item)
    return true
  })

  // Enter/더블클릭=붙여넣기: 클립보드에 쓴 뒤 창 숨기고 직전 앱에 Ctrl+V 합성 — D12 / S3e
  // 대상 창을 활성화하지 못하면 엉뚱한 앱에 붙지 않게 키를 보내지 않고 'copied' 로 알린다(D46).
  ipcMain.handle('clip:paste', async (_event, rawId: unknown): Promise<PasteResult> => {
    const item = s.getAll().find((i) => i.id === rawId)
    if (!item) return 'missing'
    writeItemToClipboard(item)
    promoteAfterCopy(s, item) // 붙여넣기도 재사용이므로 동일하게 승격(D34)
    getWindow()?.hide()
    // 직전 앱 창에 포커스 복원(Windows 포그라운드 복귀)
    if (!(await restoreLastActiveWindow())) {
      showWindow()
      return 'copied'
    }
    await sendCtrlV()
    return 'pasted'
  })

  // S5: 항목 핀 토글(카드 📌 / 우클릭 / 상세) — D7/D13. (창 유지 keepOpen 과는 별개)
  ipcMain.handle('item:pin', async (_event, raw: unknown): Promise<boolean> => {
    const { id, pinned } = (raw ?? {}) as { id?: unknown; pinned?: unknown }
    if (typeof id !== 'string' || typeof pinned !== 'boolean') return false
    s.setPinned(id, pinned)
    await commitHistory(s)
    return true
  })

  // 메모(텍스트 항목) 내용 수정 — 상세 모달의 수정/저장
  ipcMain.handle('item:edit', async (_event, raw: unknown): Promise<boolean> => {
    const { id, content } = (raw ?? {}) as { id?: unknown; content?: unknown }
    if (typeof id !== 'string' || typeof content !== 'string') return false
    if (!s.updateContent(id, content)) return false
    return commitHistory(s)
  })

  // S5: 항목 삭제 — D13/D15(확인 모달은 렌더러에서 선행)
  ipcMain.handle('clip:delete', async (_event, rawId: unknown): Promise<boolean> => {
    if (typeof rawId !== 'string') return false
    if (!s.remove(rawId)) return false // 없는 id 또는 핀 항목
    clearCaptureSuppression()
    await commitHistory(s)
    return true
  })

  // S5: 모두 지우기(핀 제외) — D15
  ipcMain.handle('clip:clear', async (): Promise<boolean> => {
    s.clearUnpinned()
    clearCaptureSuppression()
    await commitHistory(s)
    return true
  })

  // 같은 타입·내용의 비핀 중복을 최신 1개만 남긴다. 핀 항목은 D7 규칙대로 보존.
  ipcMain.handle('clip:deduplicate', async (): Promise<number> => {
    const removed = s.removeDuplicates()
    if (removed === 0) return 0
    // 아직 히스토리에 없는(미캡처) 값까지 억제하면 정당한 신규 복사를 잃으므로, 이미 저장된 값만 억제한다.
    const current = electronReader.readText()
    if (s.getAll().some((i) => i.type !== 'image' && i.content === current)) {
      suppressCurrentClipboardCapture()
    }
    await commitHistory(s)
    return removed
  })

  // S5: 메모리 리셋(핀 포함 전체) — D15/D17
  ipcMain.handle('clip:reset', async (): Promise<boolean> => {
    s.clear()
    clearCaptureSuppression()
    await commitHistory(s)
    return true
  })

  // S5: 설정 조회/변경 — D17
  ipcMain.handle('settings:get', () => toClientSettings(settings?.get() ?? DEFAULT_SETTINGS))

  // 새 키를 먼저 등록해 보고 성공한 경우에만 기존 키·저장값을 교체한다.
  ipcMain.handle('hotkey:set', async (_event, raw: unknown) => {
    const current = settings?.get() ?? DEFAULT_SETTINGS
    if (!settings || typeof raw !== 'string' || raw.length === 0) {
      return { ok: false, settings: toClientSettings(current) }
    }
    if (!replaceHotkey(current.hotkey, raw)) {
      return { ok: false, settings: toClientSettings(current) }
    }
    const next = settings.set({ hotkey: raw })
    await saveSettings(settings)
    notifySettings(next)
    return { ok: true, settings: toClientSettings(next) }
  })

  // 유지 개수를 줄이기 전에 지워질 기록 수를 알려 확인받게 한다(D49).
  ipcMain.handle('history:count-evicted', (_event, raw: unknown): number =>
    s.countEvictedBy(normalizeKeepCount(raw, settings?.get().keepCount ?? DEFAULT_SETTINGS.keepCount))
  )

  ipcMain.handle('settings:set', async (_event, raw: unknown) => {
    if (!settings) return toClientSettings(DEFAULT_SETTINGS)
    const prev = settings.get()
    const { hotkey: _hotkey, ...patch } = (raw ?? {}) as Partial<AppSettings>
    const next = settings.set(patch)
    applySettingsSideEffects(prev, next, s)
    await saveSettings(settings)
    if (next.keepCount !== prev.keepCount) await commitHistory(s) // 유지 개수 축소로 축출됐을 수 있음
    notifySettings(next)
    return toClientSettings(next)
  })
}

function askHistoryRecovery(userData: string): RecoveryChoice {
  const lang = currentLang()
  const choices: readonly RecoveryChoice[] = ['fresh', 'folder', 'exit']
  // 버튼 이름이 흔한 단어가 아니면 Windows 가 창 너비의 큰 버튼(명령 링크)으로 보여 준다.
  const index = dialog.showMessageBoxSync({
    type: 'error',
    title: 'copy-manager',
    message: t(lang, 'historyRecovery.title'),
    detail: t(lang, 'historyRecovery.msg', { path: userData }),
    buttons: choices.map((choice) => t(lang, `historyRecovery.${choice}`)),
    defaultId: 2,
    cancelId: 2
  })
  return choices[index] ?? 'exit'
}

async function initializeApp(): Promise<void> {
  const userData = app.getPath('userData')
  // S5: 설정 로드. 기록을 읽지 못했을 때의 안내도 고른 언어로 보이도록 기록보다 먼저 읽는다.
  settings = new SettingsStore(join(userData, SETTINGS_FILE))
  const settingsWereUnreadable = await settings.load()
  if (settingsWereUnreadable) startupNotices.push({ key: 'startupNotice.settingsReset' })

  // D29: 저장 암호화(safeStorage/DPAPI). app ready 이후 cipher 생성 → store 에 주입.
  // 기존 평문 clip-history.json 은 load 시 그대로 읽히고, 다음 save 때 암호화로 마이그레이션.
  const cipher = createSafeStorageCipher()
  const loadedStore = new ClipboardStore({ filePath: join(userData, HISTORY_FILE), cipher })
  const canStart = await loadHistoryOrRecover({
    load: () => loadedStore.load(),
    quarantine: () => loadedStore.quarantine(),
    ask: () => askHistoryRecovery(userData),
    openFolder: () => shell.openPath(userData)
  })
  if (!canStart) {
    app.exit(0) // before-quit 저장을 우회하여 읽지 못한 기록을 보존한다.
    return
  }
  store = loadedStore // 성공한 저장소만 종료 시 저장 대상에 연결한다.
  if (store.unreadableImageCount > 0) {
    startupNotices.push({ key: 'startupNotice.imagesUnreadable', vars: { n: store.unreadableImageCount } })
  }

  // D17 "재부팅 시 기본값 리셋" 켜져 있으면 시작 시 초기화.
  if (settings.get().rebootReset) {
    settings.resetToDefaults()
    await settings.save()
  }
  if (settingsWereUnreadable && store.unpinnedCount > settings.get().keepCount) {
    // 원래 유지 개수를 알 수 없다. 기본값을 적용하면 넘치는 기록이 지워지므로 지금 있는 만큼 남긴다(D49).
    settings.set({ keepCount: store.unpinnedCount })
    await settings.save()
  }
  const cfg = settings.get()
  store.setMaxSize(cfg.keepCount) // 저장된 유지 개수 반영(필요 시 축출)
  setKeepOpen(cfg.keepOpen) // D5 갱신: 저장된 창 유지 설정 반영
  setAlwaysOnTop(cfg.alwaysOnTop) // 헤더 📌 상태를 단축키 재호출·앱 재시작 뒤에도 유지
  setUiScale(cfg.uiScale) // D32: 저장된 전체 UI 배율을 창 생성 시 주입
  setWindowPlacement(cfg.windowPlacement) // D32: 저장된 9분할 배치값을 창 생성 시 주입
  setWindowPosition(cfg.windowPosition) // D33: 헤더 드래그로 저장한 실제 좌표를 창 생성 시 복원
  setWindowSize(cfg.windowSize) // D51: 사용자가 바꾼 창 크기를 창 생성 시 복원
  setContentProtection(cfg.contentProtection) // D28: 창 생성 전 주입 → createWindow 에서 적용
  applyLaunchAtStartup(cfg.launchAtStartup) // D30: 저장된 자동 실행 설정을 OS 로그인 항목과 동기화
  await store.save()

  const win = createWindow()
  win.setTitle(getWindowTitle())
  // 직접 실행했으면 창을 보여 준다. 로그인 때 자동 시작이면 숨긴 채 트레이에만 둔다(D48).
  if (!isAutostart(process.argv)) win.once('ready-to-show', showWindow)
  loadRenderer(win)
  createTray(showWindow)
  registerIpc(store)
  watchWindowBounds(win)

  if (!registerHotkey(cfg.hotkey)) {
    console.warn('[copy-manager] 전역 핫키 등록 실패(다른 앱이 선점했을 수 있음)')
    const hotkey = cfg.hotkey.replace('CommandOrControl', 'Ctrl').split('+').join(' + ')
    startupNotices.push({ key: 'startupNotice.hotkeyUnavailable', vars: { hotkey } })
  }
  startClipboardCapture(store)

  app.on('activate', () => {
    if (getWindow() === null) {
      const w = createWindow()
      loadRenderer(w)
      watchWindowBounds(w)
    }
  })
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (!isAutostart(argv)) showWindow()
  })

  void runStartup(async () => {
    await app.whenReady()
    await initializeApp()
  }, {
    report: () => {
      // 원문 예외에는 클립보드 내용이 섞일 수 있어 로그에 기록하지 않는다.
      try {
        appendFileSync(join(app.getPath('userData'), 'startup-errors.log'),
          JSON.stringify({ time: new Date().toISOString(), code: 'STARTUP_FAILED' }) + '\n')
      } catch { /* 로그를 쓰지 못해도 오류 안내와 종료는 수행한다. */ }
      const lang = currentLang()
      dialog.showErrorBox(
        t(lang, 'startupError.title'),
        t(lang, 'startupError.msg', { path: app.getPath('userData') })
      )
    },
    exit: () => app.exit(1) // before-quit 저장을 우회하여 읽지 못한 기록을 보존한다.
  })
}

// 창 닫기(✕·Alt+F4)는 숨김으로 처리되므로, 창이 실제로 닫히는 것은 앱 종료 때뿐이다.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  appQuitting = true
  if (!store || historyFlushedForQuit) return
  event.preventDefault()
  void flushHistorySave(store)
    .catch((err: unknown) => {
      console.warn('[copy-manager] 종료 전 클립보드 히스토리 저장 실패:', err)
    })
    .finally(() => {
      historyFlushedForQuit = true
      app.quit()
    })
})

app.on('will-quit', () => {
  if (windowPositionTimer) {
    clearTimeout(windowPositionTimer)
    windowPositionTimer = null
    void persistWindowBounds()
  }
  unregisterHotkey()
  clipboardWatcher?.stop()
  clipboardWatcher = null
  if (pollTimer) clearInterval(pollTimer)
  if (historySaveTimer) clearTimeout(historySaveTimer)
})
