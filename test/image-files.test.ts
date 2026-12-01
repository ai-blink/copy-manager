import { describe, it, expect, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ClipboardStore } from '../src/shared/clipboard-store'

// 각 테스트가 독립 임시 폴더를 쓰도록 추적 후 정리.
const dirs: string[] = []
async function tmpDir(): Promise<string> {
  const d = join(tmpdir(), `cm-img-${randomUUID()}`)
  await fs.mkdir(d, { recursive: true })
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

const IMG_A = 'data:image/png;base64,AAAA'
const IMG_B = 'data:image/png;base64,BBBB'

describe('이미지 분리 저장(version 2)', () => {
  it('이미지는 별도 파일에, 기록 JSON 에는 빈 내용으로 저장하고 다시 읽으면 복원된다', async () => {
    const dir = await tmpDir()
    const filePath = join(dir, 'clip-history.json')
    const store = new ClipboardStore({ filePath })
    store.add({ content: 'hello', createdAt: 1 })
    const img = store.add({ type: 'image', content: IMG_A, createdAt: 2 })
    await store.save()

    const json = JSON.parse(await fs.readFile(filePath, 'utf8'))
    expect(json.version).toBe(2)
    expect(json.items[1]).toMatchObject({ id: img.id, type: 'image', content: '' })
    expect(await fs.readFile(join(dir, 'clip-images', `${img.id}.bin`), 'utf8')).toBe(IMG_A)

    const reloaded = new ClipboardStore({ filePath })
    await reloaded.load()
    expect(reloaded.getAll()).toEqual(store.getAll())
  })

  it('이미 저장한 이미지는 다시 암호화하지 않는다', async () => {
    const dir = await tmpDir()
    const encrypt = vi.fn((plain: string) => plain)
    const store = new ClipboardStore({ filePath: join(dir, 'h.json'), cipher: { encrypt, decrypt: (s) => s } })
    store.add({ type: 'image', content: IMG_A })
    await store.save()
    store.add({ content: 'next' })
    await store.save()
    expect(encrypt.mock.calls.filter(([plain]) => plain === IMG_A)).toHaveLength(1)
  })

  it('삭제·축출된 이미지 파일은 다음 저장에서 지운다', async () => {
    const dir = await tmpDir()
    const store = new ClipboardStore({ filePath: join(dir, 'h.json') })
    const a = store.add({ type: 'image', content: IMG_A })
    const b = store.add({ type: 'image', content: IMG_B })
    await store.save()
    store.remove(a.id)
    await store.save()
    expect((await fs.readdir(join(dir, 'clip-images'))).sort()).toEqual([`${b.id}.bin`])
  })

  it('version 1 기록(이미지 내장)을 읽고, 다음 저장에서 version 2 로 옮긴다', async () => {
    const dir = await tmpDir()
    const filePath = join(dir, 'h.json')
    const v1 = {
      version: 1,
      items: [
        { id: '1-0', type: 'text', content: 'old', pinned: false, createdAt: 1 },
        { id: '2-1', type: 'image', content: IMG_A, pinned: true, createdAt: 2 }
      ]
    }
    await fs.writeFile(filePath, JSON.stringify(v1), 'utf8')
    const store = new ClipboardStore({ filePath })
    await store.load()
    expect(store.getAll()).toEqual(v1.items)

    await store.save()
    const json = JSON.parse(await fs.readFile(filePath, 'utf8'))
    expect(json.version).toBe(2)
    expect(json.items[1].content).toBe('')
    const reloaded = new ClipboardStore({ filePath })
    await reloaded.load()
    expect(reloaded.getAll()).toEqual(v1.items)
  })

  it('이미지 파일이 없으면 그 항목만 빼고 나머지는 읽는다', async () => {
    const dir = await tmpDir()
    const filePath = join(dir, 'h.json')
    const store = new ClipboardStore({ filePath })
    store.add({ content: 'keep' })
    const img = store.add({ type: 'image', content: IMG_A })
    await store.save()
    await fs.rm(join(dir, 'clip-images', `${img.id}.bin`))

    const reloaded = new ClipboardStore({ filePath })
    await reloaded.load()
    expect(reloaded.getAll().map((i) => i.content)).toEqual(['keep'])
  })
})
