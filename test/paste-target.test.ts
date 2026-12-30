import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseWatcherLine } from '../src/main/clipboard-watcher'

// 실제 창 대신 «지금 활성 창 핸들» 하나만 흉내 낸다.
const os = vi.hoisted(() => ({ active: 0, focusable: true }))
const nut = vi.hoisted(() => ({
  getActiveWindow: vi.fn((): Promise<number> => Promise.resolve(os.active)),
  focusWindow: vi.fn((handle: number): Promise<boolean> => {
    if (os.focusable) os.active = handle
    return Promise.resolve(true)
  })
}))
vi.mock('@nut-tree-fork/nut-js', () => ({ providerRegistry: { getWindow: () => nut } }))
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { send: vi.fn(), on: vi.fn(), setZoomFactor: vi.fn() }
    on = vi.fn()
    setContentProtection = vi.fn()
    setBounds = vi.fn()
    getNormalBounds = (): object => ({ x: 0, y: 0, width: 760, height: 560 })
    getBounds = (): object => ({})
    isFocused = (): boolean => false
    isMinimized = (): boolean => false
    show = vi.fn()
    focus = vi.fn()
  },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
}))

const APP_A = 101
const APP_B = 202
let win: typeof import('../src/main/window')

beforeEach(async () => {
  vi.resetModules()
  nut.focusWindow.mockClear()
  os.active = APP_A
  os.focusable = true
  win = await import('../src/main/window')
  win.createWindow()
})

describe('붙여넣기 대상 창(D46)', () => {
  it('A에서 창을 연 뒤 B로 옮겨 일하다 붙여넣으면 B로 간다', async () => {
    win.trackForeground(APP_A, 'Notepad')
    await win.activateWindow()
    win.trackForeground(APP_B, 'Chrome_WidgetWin_1')
    expect(await win.restoreLastActiveWindow()).toBe(true)
    expect(nut.focusWindow).toHaveBeenCalledExactlyOnceWith(APP_B)
  })

  it.each(['Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'Progman'])(
    '트레이·바탕화면(%s)을 거쳐 열어도 직전 앱을 기억한다',
    async (shellClass) => {
      win.trackForeground(APP_A, 'Notepad')
      win.trackForeground(999, shellClass)
      os.active = 999
      await win.activateWindow()
      expect(await win.restoreLastActiveWindow()).toBe(true)
      expect(os.active).toBe(APP_A)
    }
  )

  it('추적이 없으면 단축키를 누른 순간의 활성 창으로 붙여넣는다', async () => {
    await win.activateWindow()
    expect(await win.restoreLastActiveWindow()).toBe(true)
    expect(nut.focusWindow).toHaveBeenCalledExactlyOnceWith(APP_A)
  })

  it('대상 창이 실제로 활성화되지 않으면 false', async () => {
    win.trackForeground(APP_B, 'Notepad')
    os.focusable = false
    expect(await win.restoreLastActiveWindow()).toBe(false)
  })

  it('대상을 모르거나 감시가 끊긴 뒤에는 false', async () => {
    expect(await win.restoreLastActiveWindow()).toBe(false)
    win.trackForeground(APP_B, 'Notepad')
    win.resetForegroundTracking()
    expect(await win.restoreLastActiveWindow()).toBe(false)
  })

  it('감시 프로세스의 활성 창 줄을 해석한다', () => {
    expect(parseWatcherLine('FOREGROUND 202 Clipboard Host Window')).toEqual({
      kind: 'foreground',
      handle: 202,
      className: 'Clipboard Host Window'
    })
    expect(parseWatcherLine('FOREGROUND 202')).toEqual({ kind: 'foreground', handle: 202, className: '' })
  })
})
