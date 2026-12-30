// 화면의 누를 수 있는 것을 모두 찾아, 배율·창 크기·카드 수마다 면적 전체가 눌리는지 확인한다(D51).
// 실행: npm run test:clickable (먼저 npm run build). 창을 보이지 않고, 마우스·키보드·클립보드·사용자 기록을 쓰지 않는다.
// 설치된 Electron 대신 다른 폴더의 것을 쓰려면 ELECTRON_OVERRIDE_DIST_PATH 를 지정한다.
const { spawn } = require('node:child_process')
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const MIN_CLICKABLE = 0.9 // 둥근 모서리만 빠지는 정도까지 허용
const args = process.argv.slice(2)
const root = resolve(args[0] ?? join(__dirname, '../../out/renderer'))
const reportPath = args[1]
const override = process.env.ELECTRON_OVERRIDE_DIST_PATH
const electron = override ? join(override, 'electron.exe') : require('electron')
if (!existsSync(join(root, 'index.html'))) throw new Error(`화면 파일이 없습니다: ${root} (npm run build 먼저)`)

const WINDOWS_SCALES = [1, 1.25, 1.5, 2]
// 설정에서 고를 수 있는 전체 UI 배율 전부(75~150%, 5% 간격)
const UI_SCALES = Array.from({ length: 16 }, (_, i) => (75 + i * 5) / 100)
const base = { width: 760, height: 560 }
const specs = [
  ...UI_SCALES.flatMap((ui) => [0, 1, 4].map((count) => ({ ...base, count, ui, remote: false }))),
  ...[base, { width: 600, height: 420 }, { width: 1100, height: 800 }].flatMap((size) =>
    [0, 1, 3, 4, 30].flatMap((count) => [1, 1.5].map((ui) => ({ ...size, count, ui, remote: true }))))
]
const JOB_SIZE = 20
const PARALLEL = 8
const dir = mkdtempSync(join(tmpdir(), 'copy-manager-clickable-'))

let jobCount = 0
function run(job) {
  const id = jobCount++
  const output = join(dir, `result-${id}.json`)
  const jobPath = join(dir, `job-${id}.json`)
  writeFileSync(jobPath, JSON.stringify({ root, output, userData: join(dir, `data-${id}`), specs: [], ...job }))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return new Promise((done, fail) => {
    spawn(electron, [join(__dirname, 'main.cjs'), jobPath], { env, windowsHide: true, stdio: 'ignore' }).on('error', fail).on('exit', () => {
      const result = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : { error: '결과 없이 끝남' }
      if (result.error) fail(new Error(`Windows 배율 ${job.scale}: ${result.error}`))
      else done(result)
    })
  })
}

/** window.ts 를 Electron 에서 바로 불러올 수 있게 묶는다. 붙여넣기용 네이티브 모듈은 쓰지 않으므로 뺀다. */
function bundleWindow() {
  const outfile = join(dir, 'window.cjs')
  require('esbuild').buildSync({
    entryPoints: [join(__dirname, '../../src/main/window.ts')],
    outfile, bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
    alias: { '@nut-tree-fork/nut-js': join(__dirname, 'no-nut.cjs') }
  })
  return outfile
}

async function main() {
  const jobs = WINDOWS_SCALES.flatMap((scale) =>
    Array.from({ length: Math.ceil(specs.length / JOB_SIZE) }, (_, i) => ({ scale, specs: specs.slice(i * JOB_SIZE, (i + 1) * JOB_SIZE) })))
  jobs.push({ scale: 1, press: { ...base, count: 4, ui: 1, remote: true } })
  const windowModule = bundleWindow()
  for (const scale of [...WINDOWS_SCALES, 1.75]) jobs.push({ scale, windowModule })
  const results = []
  const failures = []
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      await run(job).then((result) => results.push({ scale: job.scale, ...result }), (err) => failures.push(err.message))
    }
  }))
  if (failures.length > 0) throw new Error(failures.join('\n'))

  const covered = results.flatMap((r) => r.covered)
  const pressed = results.flatMap((r) => r.pressed)
  const problems = results.flatMap((r) => (r.problems ?? []).map((p) => `Windows 배율 ${r.scale} ${p}`))
  if (reportPath) writeFileSync(reportPath, JSON.stringify({ covered, pressed, problems }))
  const ratio = (c) => [...c.states].filter((s) => s === 'O').length / c.states.length
  const bad = covered.filter((c) => ratio(c) < MIN_CLICKABLE)
  const dead = pressed.filter((p) => !p.effect || p.errors.length > 0)
  const names = (list) => [...new Set(list.map((c) => `${c.scene} ${c.name}`))]
  console.log(`잰 요소 ${names(covered).length}개(${covered.length}회), 덮인 요소 ${names(bad).length}개, 눌러 본 요소 ${pressed.length}개, 반응 없는 요소 ${dead.length}개, 창 크기·자리·배율 문제 ${problems.length}개`)
  for (const name of names(bad)) {
    const worst = bad.filter((c) => `${c.scene} ${c.name}` === name).sort((a, b) => ratio(a) - ratio(b))[0]
    console.log(`  덮임 ${name}: 최소 ${Math.round(ratio(worst) * 100)}% (Windows ${worst.scale}, 창 ${worst.width}x${worst.height}, UI ${worst.ui}, 카드 ${worst.count}) ${worst.over.join(', ')}`)
  }
  for (const p of dead) console.log(`  반응 없음 ${p.scene} ${p.name} ${p.errors.join(' / ')}`)
  for (const p of problems) console.log(`  ${p}`)
  if (covered.length === 0 || pressed.length === 0) throw new Error('잰 것이 없습니다')
  process.exitCode = bad.length + dead.length + problems.length > 0 ? 1 : 0
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1 })
  .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
