import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ClipboardStore, HistoryUnreadableError } from '../src/shared/clipboard-store'
import { DEFAULT_SETTINGS, SettingsStore } from '../src/shared/settings'
import { loadHistoryOrRecover, type RecoveryChoice } from '../src/main/startup'

let dir: string
let historyPath: string
beforeEach(async () => {
  dir = join(tmpdir(), `cm-recovery-${randomUUID()}`)
  historyPath = join(dir, 'clip-history.json')
  await fs.mkdir(dir, { recursive: true })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

const IMG = 'data:image/png;base64,AAAA'
// 복호화할 수 없는 파일을 흉내 내는 cipher: 'enc:' 로 시작하지 않으면 실패한다.
const cipher = {
  encrypt: (plain: string) => `enc:${plain}`,
  decrypt: (stored: string) => {
    if (!stored.startsWith('enc:')) throw new Error('PRIVATE_CONTENT')
    return stored.slice(4)
  }
}
const names = async (path = dir): Promise<string[]> => (await fs.readdir(path)).sort()

describe('설정 파일 손상', () => {
  it.each(['', '{"version":3,"sett', 'null', '\0\0\0\0'])('%j 이면 기본값으로 시작하고 원본을 보관한다', async (broken) => {
    const path = join(dir, 'settings.json')
    await fs.writeFile(path, broken)
    const settings = new SettingsStore(path)
    expect(await settings.load()).toBe(true)
    expect(settings.get()).toEqual(DEFAULT_SETTINGS)
    const [kept] = await names()
    expect(kept).toMatch(/^settings\.json\.unreadable-\d+$/)
    expect(await fs.readFile(join(dir, kept), 'utf8')).toBe(broken)

    await settings.save()
    expect(await new SettingsStore(path).load()).toBe(false)
  })

  it('좌표가 깨졌으면 저장된 위치가 없는 것으로 본다', async () => {
    const path = join(dir, 'settings.json')
    await fs.writeFile(path, JSON.stringify({ version: 3, settings: { cols: 5, windowPosition: { x: 'a' } } }))
    const settings = new SettingsStore(path)
    expect(await settings.load()).toBe(false)
    expect(settings.get()).toMatchObject({ cols: 5, windowPosition: null })
  })

  it('저장은 임시 파일을 완성한 뒤 교체하고, 겹쳐 불러도 마지막 값이 남는다', async () => {
    const path = join(dir, 'settings.json')
    const settings = new SettingsStore(path)
    const writeFile = vi.spyOn(fs, 'writeFile')
    const saves = [2, 3, 4, 5].map((cols) => {
      settings.set({ cols })
      return settings.save()
    })
    await Promise.all(saves)
    expect(writeFile.mock.calls.every(([target]) => target !== path)).toBe(true)
    expect(await names()).toEqual(['settings.json'])
    const reloaded = new SettingsStore(path)
    await reloaded.load()
    expect(reloaded.get().cols).toBe(5)
  })
})

describe('기록 파일 손상', () => {
  it.each(['', 'broken', 'enc:{"version":2,"it', 'enc:null'])('%j 이면 내용 없는 손상 오류로 알린다', async (broken) => {
    await fs.writeFile(historyPath, broken)
    const error = await new ClipboardStore({ filePath: historyPath, cipher }).load().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HistoryUnreadableError)
    expect(String(error)).not.toContain('PRIVATE_CONTENT')
    expect(await fs.readFile(historyPath, 'utf8')).toBe(broken)
  })

  it('이미지 한 개가 깨지면 그 항목만 빼고 파일은 이후 저장에도 남긴다', async () => {
    const store = new ClipboardStore({ filePath: historyPath, cipher })
    store.add({ content: '글' })
    const bad = store.add({ type: 'image', content: IMG })
    const good = store.add({ type: 'image', content: `${IMG}BB` })
    await store.save()
    await fs.writeFile(join(dir, 'clip-images', `${bad.id}.bin`), 'broken')

    const reloaded = new ClipboardStore({ filePath: historyPath, cipher })
    await reloaded.load()
    expect(reloaded.getAll().map((i) => i.content)).toEqual(['글', `${IMG}BB`])
    expect(reloaded.unreadableImageCount).toBe(1)
    await reloaded.save()
    expect(await names(join(dir, 'clip-images'))).toEqual([`${bad.id}.bin.unreadable`, `${good.id}.bin`].sort())
  })

  async function recover(store: ClipboardStore, answers: RecoveryChoice[]): Promise<{ started: boolean; opened: number }> {
    const openFolder = vi.fn(() => Promise.resolve())
    const started = await loadHistoryOrRecover({
      load: () => store.load(),
      quarantine: () => store.quarantine(),
      ask: () => answers.shift() ?? 'exit',
      openFolder
    })
    return { started, opened: openFolder.mock.calls.length }
  }

  it('«새로 시작»은 기록과 이미지 폴더를 보관하고 빈 기록으로 시작한다', async () => {
    const old = new ClipboardStore({ filePath: historyPath, cipher })
    const image = old.add({ type: 'image', content: IMG })
    await old.save()
    await fs.writeFile(historyPath, 'broken')

    const store = new ClipboardStore({ filePath: historyPath, cipher })
    expect(await recover(store, ['folder', 'fresh'])).toEqual({ started: true, opened: 1 })
    store.add({ content: '새 기록' })
    await store.save()

    const kept = await names()
    const keptHistory = kept.find((n) => n.startsWith('clip-history.json.unreadable-')) ?? ''
    const keptImages = kept.find((n) => n.startsWith('clip-images.unreadable-')) ?? ''
    expect(await fs.readFile(join(dir, keptHistory), 'utf8')).toBe('broken')
    expect(await names(join(dir, keptImages))).toEqual([`${image.id}.bin`])
  })

  it('«끝내기»는 아무 파일도 바꾸지 않는다', async () => {
    await fs.writeFile(historyPath, 'broken')
    expect(await recover(new ClipboardStore({ filePath: historyPath, cipher }), ['exit'])).toEqual({ started: false, opened: 0 })
    expect(await names()).toEqual(['clip-history.json'])
  })

  it('파일 사용 중 같은 다른 오류에는 새로 시작을 권하지 않는다', async () => {
    const ask = vi.fn((): RecoveryChoice => 'fresh')
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
    await expect(loadHistoryOrRecover({
      load: () => Promise.reject(busy), quarantine: vi.fn(), ask, openFolder: vi.fn()
    })).rejects.toBe(busy)
    expect(ask).not.toHaveBeenCalled()
  })
})
