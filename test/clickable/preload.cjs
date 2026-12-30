// 실제 앱 대신 쓰는 가짜 연결. 클립보드·기록·설정 파일을 건드리지 않고, 화면이 무엇을 요청했는지만 센다.
const read = (name) => process.argv.find((a) => a.startsWith(`--${name}=`)).slice(name.length + 3)
const count = Number(read('count'))
const uiScale = Number(read('ui'))
const remoteEnabled = read('remote') === 'true'
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

// 처리기가 붙은 요소를 빠짐없이 모으려고, 화면 코드가 실행되기 전에 등록 함수를 감싼다.
const TYPES = new Set(['click', 'change', 'input', 'pointerdown', 'pointerenter'])
const handled = (window.__handled = new Set())
const addEventListener = EventTarget.prototype.addEventListener
EventTarget.prototype.addEventListener = function (type, ...rest) {
  if (TYPES.has(type) && this instanceof Element) handled.add(this)
  return addEventListener.call(this, type, ...rest)
}
window.__errors = []
window.addEventListener('error', (e) => window.__errors.push(String(e.message)))
window.addEventListener('unhandledrejection', (e) => window.__errors.push(String(e.reason)))

// 2번째는 이미지, 4번째부터는 핀 항목도 하나 섞는다.
const items = Array.from({ length: count }, (_, i) => ({
  id: `item-${i}`,
  type: i === 1 ? 'image' : 'code',
  content: i === 1 ? PIXEL : `const a = ${i}\n\n\n\n\n`,
  createdAt: Date.now() - 3_600_000 - i * 1000,
  pinned: i === 3
})).reverse()
const settings = {
  hotkey: 'CommandOrControl+Alt+V', cols: 3, uiScale, appTheme: 'dark', windowPlacement: 'center',
  windowPosition: null, windowSize: null, keepCount: 100, remoteOpacity: 0.65, dwellMs: 700, scrollSpeed: 6,
  remoteMode: 'dwell', remoteEnabled, keepOpen: true, alwaysOnTop: true, rebootReset: false,
  contentProtection: true, launchAtStartup: false, toastTheme: 'accent', toastOpacity: 0.31, toastFontSize: 13,
  toastPadY: 10, toastPadX: 18, language: 'system', resolvedLanguage: 'ko'
}
const counts = { text: 0, image: 0, link: 0, code: 0 }
items.forEach((it) => counts[it.type]++)
const replies = {
  getAppInfo: { title: 'copy-manager' },
  getHistory: { items, counts, latest: items.at(-1) },
  getSettings: settings,
  setSettings: settings,
  setHotkey: { ok: false, settings },
  countEvicted: 1,
  removeDuplicates: 0,
  copy: true,
  paste: 'copied',
  toggleAlwaysOnTop: false
}
window.__calls = []
window.copyManager = new Proxy({}, {
  get: (_target, name) => (arg) => {
    if (String(name).startsWith('on')) return undefined
    if (!/^(get|take)/.test(String(name))) window.__calls.push(String(name))
    if (name === 'getItem') return Promise.resolve(items.find((it) => it.id === arg))
    return Promise.resolve(replies[name] ?? null)
  }
})
