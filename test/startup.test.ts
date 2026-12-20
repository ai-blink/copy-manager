import { describe, it, expect, vi } from 'vitest'
import { runStartup } from '../src/main/startup'
import { ClipboardStore } from '../src/shared/clipboard-store'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('시작 오류와 기록 보존', () => {
  it('복호화 실패를 안내하고 종료하며 기존 파일을 보존한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'copy-startup-'))
    const path = join(dir, 'history.json')
    const original = '{"v":2,"alg":"safeStorage","data":"existing-encrypted-data"}'
    try {
      await writeFile(path, original)
      const save = vi.fn()
      const report = vi.fn()
      const exit = vi.fn()
      await runStartup(async () => {
        const store = new ClipboardStore({ filePath: path, cipher: {
          decrypt: () => { throw new Error('PRIVATE_CONTENT_MUST_NOT_BE_REPORTED') },
          encrypt: save
        } })
        await store.load()
        await store.save()
      }, { report, exit })
      expect(report).toHaveBeenCalledExactlyOnceWith()
      expect(exit).toHaveBeenCalledExactlyOnceWith()
      expect(save).not.toHaveBeenCalled()
      expect(await readFile(path, 'utf8')).toBe(original)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('정상 시작은 오류 표시나 강제 종료를 하지 않는다', async () => {
    const report=vi.fn(), exit=vi.fn()
    await runStartup(async () => {}, { report, exit })
    expect(report).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })
  it('오류 표시 자체가 실패해도 종료한다', async () => {
    const exit=vi.fn()
    await runStartup(async () => { throw new Error('load') }, {
      report: () => { throw new Error('dialog') }, exit
    })
    expect(exit).toHaveBeenCalledOnce()
  })
})
