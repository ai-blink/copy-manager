// 앱이 아니라 화면 파일만 숨긴 창에 띄워 재는 Electron 쪽 코드. run.cjs 가 실행한다.
const { app, BrowserWindow } = require('electron')
const { spawn } = require('node:child_process')
const { readFileSync, writeFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const { join } = require('node:path')

const job = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'))
app.setPath('userData', job.userData)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('force-device-scale-factor', String(job.scale))
app.on('window-all-closed', () => {})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pageCode = readFileSync(join(__dirname, 'page.js'), 'utf8')

async function open(spec) {
  const win = new BrowserWindow({
    // 실제 창과 같은 모양(window.ts). show 는 끝까지 켜지 않는다.
    width: spec.width, height: spec.height, x: 0, y: 0,
    frame: false, transparent: true, resizable: true, show: false, skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: false, sandbox: false, backgroundThrottling: false,
      additionalArguments: [`--count=${spec.count}`, `--ui=${spec.ui}`, `--remote=${spec.remote}`]
    }
  })
  const load = async () => {
    await win.loadFile(join(job.root, 'index.html'))
    win.webContents.setZoomFactor(spec.ui)
    await win.webContents.executeJavaScript(pageCode)
    await sleep(150)
  }
  await load()
  return { win, load, run: (code) => win.webContents.executeJavaScript(code) }
}

// 실제 window.ts 로 창을 여닫아, 저장한 크기·자리·배율 그대로 열리고 되풀이해도 창이 커지지 않는지 본다.
async function checkWindow() {
  const api = require(job.windowModule)
  const problems = []
  const size = { width: 701, height: 503 }
  let previous
  api.setWindowSize(size)
  for (let i = 0; i < 6; i++) {
    const ui = [1.25, 0.75, 1][i % 3]
    const spot = { x: 101 + i * 7, y: 55 + i * 3 }
    api.setWindowPosition(spot)
    api.setUiScale(ui)
    const win = api.createWindow()
    previous?.destroy()
    previous = win
    const opened = api.getWindowBounds()
    if (opened.width !== size.width || opened.height !== size.height) problems.push(`${i}번째 저장할 크기 ${opened.width}x${opened.height}`)
    if (Math.abs(opened.x - spot.x) > 1 || Math.abs(opened.y - spot.y) > 1) problems.push(`${i}번째 자리 ${opened.x},${opened.y}`)
    for (const placement of ['top-left', 'center', 'bottom-right', 'left', 'top', 'center']) api.setWindowPlacement(placement)
    const real = win.getBounds()
    if (Math.abs(real.width - size.width) > 2 || Math.abs(real.height - size.height) > 2) problems.push(`${i}번째 실제 크기 ${real.width}x${real.height}`)
    await win.loadFile(join(job.root, 'index.html')).catch(() => undefined)
    await sleep(150)
    const zoom = win.webContents.getZoomFactor()
    if (Math.abs(zoom - ui) > 0.001) problems.push(`${i}번째 배율 설정 ${ui}, 화면 ${zoom}`)
  }
  previous?.destroy()
  return problems
}

async function main() {
  if (job.windowModule) {
    writeFileSync(job.output, JSON.stringify({ covered: [], pressed: [], problems: await checkWindow() }))
    app.exit(0)
    return
  }
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'hit-test.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = []
  createInterface({ input: helper.stdout }).on('line', (line) => waiting.shift()(line))
  const hitTest = (handle, points) => new Promise((resolve) => {
    waiting.push((line) => resolve(line.split('|')[1].split(',').slice(0, -1).map(Number)))
    helper.stdin.write(`${handle} ${points.map(([x, y]) => `${x},${y}`).join(';')}\n`)
  })

  const covered = []
  for (const spec of job.specs) {
    const page = await open(spec)
    const handle = page.win.getNativeWindowHandle().readBigInt64LE().toString()
    for (const scene of await page.run('window.__scenes')) {
      await page.load()
      if (!(await page.run(`window.__open('${scene}')`))) continue
      await sleep(80) // 끌기 영역이 창에 전달될 때까지
      const targets = await page.run('window.__grid()')
      const codes = await hitTest(handle, targets.flatMap((t) => t.points))
      targets.forEach((t, k) => {
        const states = t.points.map(([, , onTop], i) => (codes[k * t.points.length + i] !== 1 ? 'x' : onTop ? 'O' : '-'))
        const over = [...new Set(t.points.filter((p, i) => states[i] === '-').map((p) => p[3]))]
        covered.push({ ...spec, scale: job.scale, scene, name: t.name, rect: t.rect, states: states.join(''), over })
      })
    }
    page.win.destroy()
  }

  const pressed = []
  if (job.press) {
    const page = await open(job.press)
    for (const scene of await page.run('window.__scenes')) {
      for (let index = 0; ; index++) {
        await page.load()
        if (!(await page.run(`window.__open('${scene}')`))) break
        const result = await page.run(`window.__press(${index})`)
        if (!result) break
        pressed.push({ scene, ...result })
      }
    }
    page.win.destroy()
  }
  helper.stdin.end()
  writeFileSync(job.output, JSON.stringify({ covered, pressed }))
  app.exit(0)
}

app.whenReady().then(main).catch((err) => {
  writeFileSync(job.output, JSON.stringify({ error: String(err?.stack ?? err) }))
  app.exit(1)
})
