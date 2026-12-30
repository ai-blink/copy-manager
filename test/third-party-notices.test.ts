import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

interface Notice {
  id: string
  license?: string
  url?: string
  text: string
}

const root = join(__dirname, '..')
const { collectNotices, renderNotices } = createRequire(import.meta.url)(
  '../scripts/third-party-notices.cjs'
) as { collectNotices(dir: string): Notice[]; renderNotices(notices: Notice[]): string }

describe('제3자 고지 파일', () => {
  const notices = collectNotices(root)

  it('함께 배포하는 모든 패키지에 원문이 있다', () => {
    expect(notices.length).toBeGreaterThan(100)
    expect(notices.filter((n) => n.text.length < 200).map((n) => n.id)).toEqual([])
  })

  it('받아 둔 원문은 모두 지금 쓰는 버전에 붙고 출처를 함께 적는다', () => {
    const stored = JSON.parse(
      readFileSync(join(root, 'licenses/third-party/sources.json'), 'utf8')
    ) as Record<string, { url: string }>
    const used = notices.filter((n) => n.url)
    expect(used.map((n) => n.id).sort()).toEqual(Object.keys(stored).sort())

    const text = renderNotices(notices)
    for (const { url } of Object.values(stored)) expect(text).toContain(`Source: ${url}`)
  })
})

describe('파일 속성의 저작권 이름', () => {
  it('package.json 의 author 가 LICENSE 의 저작권자와 같다', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      author: { name: string }
    }
    const holder = /^Copyright \(c\) \d{4} (.+?)\. All rights reserved\.$/m.exec(
      readFileSync(join(root, 'LICENSE'), 'utf8').replace(/\r/g, '')
    )?.[1]
    expect(holder).toBeTruthy()
    expect(pkg.author.name).toBe(holder)
  })
})
