import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 창 끌기 영역(app-region: drag)은 z-index 와 무관하게 OS 가 먼저 클릭을 가져간다.
// 그 위에 뜨는 층이 no-drag 로 자리를 빼지 않으면, 보이는 버튼을 눌러도 아무 일이 없고 창만 움직인다(D51).
const html = readFileSync(join(__dirname, '../src/renderer/index.html'), 'utf8')
const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1]?.replace(/\/\*[\s\S]*?\*\//g, '') ?? ''
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector.trim(),
  body
}))
const isNoDrag = (selector: string): boolean =>
  rules.some((r) => r.selector === selector && /-webkit-app-region:\s*no-drag/.test(r.body))

describe('끌기 영역 위에 뜨는 층의 클릭', () => {
  it('화면에 고정해 띄우는 층(확인·상세·설정·알림 창, 우클릭 메뉴)은 모두 클릭을 받는다', () => {
    const floating = rules.filter((r) => /position:\s*fixed/.test(r.body)).map((r) => r.selector)
    expect(floating).toEqual(expect.arrayContaining(['.overlay', '.ctxmenu']))
    expect(floating.filter((selector) => !isNoDrag(selector))).toEqual([])
  })

  it('카드 아래 빈 곳 위에 놓이는 스크롤 리모컨도 클릭을 받는다', () => {
    expect(isNoDrag('.remote')).toBe(true)
  })

  it('띄우는 층은 끌기 영역보다 문서 뒤쪽에 있다(뒤에 오는 no-drag 만 앞의 drag 를 뺀다)', () => {
    const lastDrag = Math.max(...['class="head"', 'id="dragZone"', 'id="empty"', 'class="foot"'].map((s) => html.indexOf(s)))
    const layers = [...html.matchAll(/class="(?:overlay|ctxmenu)"/g)].map((m) => m.index)
    expect(layers).toHaveLength(5)
    expect(Math.min(...layers)).toBeGreaterThan(lastDrag)
  })
})
