import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// 실제 main·window·설정 파일(임시 폴더)로 창 크기·위치의 저장과 복원을 확인한다. 창과 모니터는 가짜다.
interface Rect { x: number; y: number; width: number; height: number }

const mocks = vi.hoisted(() => {
  const state = {
    userData: '',
    displays: [] as { workArea: Rect }[],
    win: null as unknown,
    events: new Map<string, (...args: unknown[]) => void>(),
    handlers: new Map<string, (event: unknown, arg?: unknown) => unknown>()
  }
  class FakeWindow {
    bounds: Rect
    listeners = new Map<string, ((...args: unknown[]) => void)[]>()
    webContents = { send: vi.fn(), setZoomFactor: vi.fn() }
    constructor(options: { width: number; height: number }) {
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      state.win = this
    }
    on(name: string, listener: () => void): void {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
    }
    once(): void {}
    emit(name: string): void {
      this.listeners.get(name)?.forEach((listener) => listener())
    }
    /** 크기나 위치가 실제로 바뀔 때만 OS 처럼 알린다. */
    change(next: Partial<Rect>): void {
      const prev = this.bounds
      this.bounds = { ...prev, ...next }
      if (prev.x !== this.bounds.x || prev.y !== this.bounds.y) this.emit('move')
      if (prev.width !== this.bounds.width || prev.height !== this.bounds.height) this.emit('resize')
    }
    getBounds(): Rect { return { ...this.bounds } }
    getNormalBounds(): Rect { return { ...this.bounds } }
    getPosition(): [number, number] { return [this.bounds.x, this.bounds.y] }
    getSize(): [number, number] { return [this.bounds.width, this.bounds.height] }
    setPosition(x: number, y: number): void { this.change({ x, y }) }
    setSize(width: number, height: number): void { this.change({ width, height }) }
    setTitle(): void {}
    setContentProtection(): void {}
    setAlwaysOnTop(): void {}
    loadFile(): void {}
  }
  return Object.assign(state, { FakeWindow })
})

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const distance = (p: { x: number; y: number }, r: Rect): number =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.width)), Math.max(r.y - p.y, 0, p.y - (r.y + r.height)))

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: (event: string, callback: (...args: unknown[]) => void) => mocks.events.set(event, callback),
    getPath: () => mocks.userData,
    getLocale: () => 'ko',
    getVersion: () => 'test',
    isPackaged: false
  },
  BrowserWindow: mocks.FakeWindow,
  screen: {
    getAllDisplays: () => mocks.displays,
    getDisplayNearestPoint: (p: { x: number; y: number }) =>
      [...mocks.displays].sort((a, b) => distance(p, a.workArea) - distance(p, b.workArea))[0],
    getDisplayMatching: (r: Rect) =>
      [...mocks.displays].sort((a, b) => overlap(r, b.workArea) - overlap(r, a.workArea))[0]
  },
  clipboard: { readText: () => '', readImage: () => ({ isEmpty: () => true }), has: () => false },
  ipcMain: {
    handle: (name: string, handler: (event: unknown, arg?: unknown) => unknown) => mocks.handlers.set(name, handler),
    on: vi.fn()
  }
}))
vi.mock('@nut-tree-fork/nut-js', () => ({ providerRegistry: {} }))
vi.mock('../src/main/tray', () => ({ createTray: vi.fn() }))
vi.mock('../src/main/hotkey', () => ({ registerHotkey: () => true, unregisterHotkey: vi.fn() }))
vi.mock('../src/main/paste', () => ({ sendCtrlV: vi.fn() }))
vi.mock('../src/main/cipher', () => ({
  createSafeStorageCipher: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s })
}))
const watcher = vi.hoisted(() => ({ started: 0 }))
vi.mock('../src/main/clipboard-watcher', () => ({
  startWindowsClipboardWatcher: () => {
    watcher.started++
    return { stop: vi.fn() }
  }
}))

const MAIN = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
const RIGHT = { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }
const window = (): InstanceType<typeof mocks.FakeWindow> => mocks.win as InstanceType<typeof mocks.FakeWindow>

async function startApp(): Promise<void> {
  watcher.started = 0
  vi.clearAllTimers()
  vi.resetModules()
  await import('../src/main/index')
  await vi.waitFor(() => expect(watcher.started).toBe(1))
}
/** 저장 지연이 지나고 설정 파일 쓰기까지 끝나기를 기다린다. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(300)
  await mocks.handlers.get('settings:set')?.(null, {})
}
const placeWindow = (placement: string): unknown =>
  mocks.handlers.get('settings:set')?.(null, { windowPlacement: placement })

beforeEach(async () => {
  mocks.userData = join(tmpdir(), `cm-bounds-${randomUUID()}`)
  mocks.displays = [MAIN]
  await fs.mkdir(mocks.userData, { recursive: true })
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await startApp()
})
afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  await mocks.handlers.get('clip:reset')?.(null)
  vi.restoreAllMocks()
  await fs.rm(mocks.userData, { recursive: true, force: true, maxRetries: 5 })
})

describe('사용자가 옮긴 창 위치', () => {
  it('화면 가장자리에 걸치게 둔 창을 앱이 다시 움직이지 않는다', async () => {
    window().change({ x: 1500, y: 700 })
    await settle()
    expect(window().getPosition()).toEqual([1500, 700])
  })

  it('두 모니터에 걸친 창을 한쪽 모니터로 옮기지 않는다', async () => {
    mocks.displays = [MAIN, RIGHT]
    window().change({ x: 1800, y: 100 })
    await settle()
    expect(window().getPosition()).toEqual([1800, 100])
  })

  it('다시 시작해도 둔 자리 그대로 연다', async () => {
    window().change({ x: 1500, y: 700 })
    await settle()
    await startApp()
    expect(window().getPosition()).toEqual([1500, 700])
  })

  it('있던 모니터가 없어졌으면 보이는 화면 안에 열고, 모니터가 돌아오면 원래 자리에 연다', async () => {
    mocks.displays = [MAIN, RIGHT]
    window().change({ x: 2500, y: 100 })
    await settle()
    mocks.displays = [MAIN]
    await startApp()
    expect(window().getPosition()).toEqual([1920 - 760, 100])
    await settle()
    mocks.displays = [MAIN, RIGHT]
    await startApp()
    expect(window().getPosition()).toEqual([2500, 100])
  })
})

describe('사용자가 바꾼 창 크기', () => {
  it('다시 시작해도 바꾼 크기와 자리로 연다', async () => {
    const before = window().getPosition()
    window().change({ width: 1000, height: 700 })
    await settle()
    await startApp()
    expect(window().getBounds()).toEqual({ x: before[0], y: before[1], width: 1000, height: 700 })
  })

  it('창 배치를 골라도 크기는 그대로다', async () => {
    window().change({ width: 1000, height: 700 })
    await settle()
    await placeWindow('bottom-right')
    await settle()
    await startApp()
    expect(window().getBounds()).toEqual({ x: 920, y: 340, width: 1000, height: 700 })
  })

  it('화면 배율 반올림으로 1px 달라진 크기는 저장하지 않아 재시작마다 커지거나 줄지 않는다', async () => {
    window().change({ width: 1000, height: 700 })
    await settle()
    window().change({ width: 1001, height: 699 })
    await settle()
    await startApp()
    expect(window().getSize()).toEqual([1000, 700])
  })

  it('아주 작게 줄인 창은 다시 열 때 버튼을 누를 수 있는 크기로 연다', async () => {
    window().change({ width: 120, height: 60 })
    await settle()
    await startApp()
    expect(window().getSize()).toEqual([360, 300])
  })

  it('저장한 크기가 지금 화면보다 크면 화면에 맞춰 연다', async () => {
    window().change({ x: 0, y: 0, width: 1900, height: 1000 })
    await settle()
    mocks.displays = [{ workArea: { x: 0, y: 0, width: 1280, height: 680 } }]
    await startApp()
    expect(window().getBounds()).toEqual({ x: 0, y: 0, width: 1280, height: 680 })
  })
})
