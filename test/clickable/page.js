// 화면 안에서 실행된다: 장면을 열고, 그 장면에서 누를 수 있는 요소를 모두 찾아 격자점의 좌표를 만든다.
(() => {
  const $ = (s) => document.querySelector(s)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const NATIVE = 'button, input, select, textarea, [data-close]'
  const openDetail = async (card) => { card.querySelector('.act.more').click(); await wait(60) }
  const openSettings = async (tab) => { $('#setBtn').click(); $(`[data-settings-tab="${tab}"]`).click() }
  const code = '.card.code:not(.pinned)'
  const scenes = {
    main: async () => {},
    menu: async () => {
      const r = $(code).getBoundingClientRect()
      $(code).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.bottom - 10 }))
    },
    detail: () => openDetail($(code)),
    edit: async () => { await openDetail($(code)); $('#detailEdit').click() },
    image: () => openDetail($('.card.img')),
    confirm: async () => $('#clearBtn').click(),
    notice: async () => { $('#setHotkeyKey').dispatchEvent(new Event('change')); await wait(60); }
  }
  for (const tab of ['general', 'display', 'history', 'remote', 'security']) scenes[tab] = () => openSettings(tab)

  const scope = () => [...document.querySelectorAll('.overlay.show')].at(-1) ?? ($('.ctxmenu.show') || document.body)
  const isShown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility === 'visible'
  const label = (e) => {
    const own = e.id ? `#${e.id}` : [...e.classList].filter((c) => !['on', 'sel', 'show'].includes(c)).map((c) => `.${c}`).join('')
    const data = Object.entries(e.dataset).filter(([k]) => !k.startsWith('i18n') && k !== 'index').map(([k, v]) => `${k}=${v}`).join(' ')
    const text = (e.textContent || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 18)
    return `${own || e.tagName.toLowerCase()}${data ? `[${data}]` : ''}${text && !e.classList.contains('card') ? ` «${text}»` : ''}`
  }
  window.__scenes = Object.keys(scenes)
  window.__open = async (name) => {
    const needs = { menu: code, detail: code, edit: code, image: '.card.img' }[name]
    if (needs && !$(needs)) return false
    await scenes[name]()
    await wait(80)
    return true
  }
  window.__targets = () => {
    const root = scope()
    const found = new Set([...window.__handled, ...document.querySelectorAll(NATIVE)])
    // 손 모양 커서인데 자신과 조상 어디에도 처리기가 없는 것도 «눌릴 것처럼 보이는 것»으로 센다.
    for (const e of root.querySelectorAll('*'))
      if (getComputedStyle(e).cursor === 'pointer' && getComputedStyle(e.parentElement).cursor !== 'pointer') found.add(e)
    const seen = new Map()
    return [...found].filter((e) => root.contains(e) && e !== root && isShown(e) && !e.matches('.overlay, .list, .list-content')).map((e) => {
      const key = label(e)
      const n = (seen.get(key) ?? 0) + 1
      seen.set(key, n)
      return { e, name: n > 1 ? `${key}(${n})` : key }
    })
  }
  const COLS = 8, ROWS = 10
  window.__grid = () => window.__targets().map(({ e, name }) => {
    e.scrollIntoView({ block: 'nearest' })
    const area = e.closest('label') ?? e
    const r = e.getBoundingClientRect()
    const px = 1 / devicePixelRatio // 배율 반올림으로 어긋나는 가장자리 실제 1픽셀은 재지 않는다
    const points = []
    for (let i = 0; i < ROWS; i++) for (let j = 0; j < COLS; j++) {
      const x = r.left + px + ((j + 0.5) * (r.width - 2 * px)) / COLS, y = r.top + px + ((i + 0.5) * (r.height - 2 * px)) / ROWS
      const top = document.elementFromPoint(x, y)
      points.push([Math.floor(x * devicePixelRatio), Math.floor(y * devicePixelRatio), top && area.contains(top) ? 1 : 0, top ? label(top) : '창 밖'])
    }
    return { name, points, rect: [r.left, r.top, r.width, r.height].map(Math.round) }
  })
  // 가운데 점에 실제로 놓인 요소로 이벤트를 보내고, 앱이 무언가를 했는지 본다.
  window.__press = async (index) => {
    const target = window.__targets()[index]
    if (!target) return null
    const { e, name } = target
    e.scrollIntoView({ block: 'nearest' })
    const r = e.getBoundingClientRect()
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    const at = document.elementFromPoint(x, y)
    const calls = window.__calls.length
    let changes = 0
    const observer = new MutationObserver((list) => (changes += list.length))
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1, pointerId: 1 }
    at.dispatchEvent(new PointerEvent('pointerdown', init))
    e.dispatchEvent(new PointerEvent('pointerenter', { ...init, bubbles: false }))
    let effect = false
    if (e.matches('select, input[type=range], input[type=number], input[type=text], textarea, #search')) {
      // 목록 상자를 누르면 실제 화면에 목록이 뜨므로 값 바꿈 이벤트로 대신한다.
      e.focus()
      effect = document.activeElement === e && !e.disabled
      if (e.matches('#search, textarea')) { observer.disconnect(); return { name, effect, errors: window.__errors.splice(0) } }
      if (e.type === 'number') e.value = '50'
      e.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(60)
      effect = window.__calls.length > calls
    } else {
      at.dispatchEvent(new MouseEvent('click', init))
      await wait(80)
      effect = window.__calls.length > calls || observer.takeRecords().length + changes > 0
    }
    observer.disconnect()
    return { name, effect, errors: window.__errors.splice(0) }
  }
})()
