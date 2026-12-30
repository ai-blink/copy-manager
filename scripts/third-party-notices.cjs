// 설치본에 함께 들어가는 외부 패키지의 라이선스 원문을 한 파일로 모은다(네트워크 사용 안 함).
// 원문은 node_modules 의 라이선스 파일에서 읽고, 패키지에 파일이 없으면
// licenses/third-party 에 받아 둔 공식 원문을 쓴다(출처는 sources.json).
// 원문이 없는 패키지가 하나라도 있으면 빌드를 멈춘다.
const { existsSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const OUTPUT_NAME = 'THIRD-PARTY-NOTICES.txt'
const LICENSE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i
const RULE = '='.repeat(78)

function collectNotices(projectDir) {
  const lock = JSON.parse(readFileSync(join(projectDir, 'package-lock.json'), 'utf8'))
  const storedDir = join(projectDir, 'licenses', 'third-party')
  const stored = JSON.parse(readFileSync(join(storedDir, 'sources.json'), 'utf8'))
  const notices = new Map()
  const missing = []

  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue
    const dir = join(projectDir, path)
    // 다른 운영체제용 선택 패키지는 설치되지 않는다.
    if (!existsSync(dir) && entry.optional) continue

    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const id = `${name}@${entry.version}`
    if (notices.has(id)) continue

    const files = readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && LICENSE_FILE.test(f.name))
      .map((f) => join(dir, f.name))
    const source = files.length === 0 ? stored[id] : undefined
    if (source) files.push(join(storedDir, source.file))
    if (files.length === 0) {
      missing.push(id)
      continue
    }
    notices.set(id, {
      id,
      license: entry.license,
      url: source?.url,
      text: files.map((f) => readFileSync(f, 'utf8').trim()).join('\n\n')
    })
  }

  if (missing.length > 0) {
    throw new Error(`라이선스 원문이 없는 패키지: ${missing.join(', ')} (licenses/third-party 에 공식 원문을 추가하세요)`)
  }
  return [...notices.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
}

function renderNotices(notices) {
  const head = [
    'copy-manager third-party notices',
    '이 앱에 함께 들어 있는 외부 패키지의 라이선스 원문입니다.',
    'Electron과 Chromium의 고지는 LICENSE.electron.txt와 LICENSES.chromium.html에 있습니다.'
  ].join('\n')
  const body = notices.map((n) => {
    const title = [n.license ? `${n.id} (${n.license})` : n.id]
    if (n.url) title.push(`Source: ${n.url}`)
    return `${RULE}\n${title.join('\n')}\n${RULE}\n\n${n.text}`
  })
  return `${[head, ...body].join('\n\n')}\n`.replace(/\r?\n/g, '\r\n')
}

// electron-builder 가 앱 파일을 모은 뒤 설치 파일을 만들기 전에 부른다.
exports.default = async function afterPack(context) {
  const text = renderNotices(collectNotices(context.packager.projectDir))
  writeFileSync(join(context.appOutDir, OUTPUT_NAME), text, 'utf8')
}
exports.collectNotices = collectNotices
exports.renderNotices = renderNotices
