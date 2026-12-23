import { createServer } from 'vite'
import { chromium } from 'playwright'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const repeats = Number(process.env.BENCH_REPEATS ?? 3)
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('Invalid BENCH_REPEATS')
const rings = Array.from({ length: 64 }, (_, i) =>
  `<circle cx="${20 + (i % 8) * 30}" cy="${20 + Math.floor(i / 8) * 30}" r="10"/><circle cx="${20 + (i % 8) * 30}" cy="${20 + Math.floor(i / 8) * 30}" r="5" fill="white"/>`).join('')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="250" height="250"><rect width="250" height="250" fill="white"/><g fill="black">${rings}</g></svg>`
const nodes = [
  ['src', 'source', { image_id: 'picture', resolution: 500 }],
  ['thr', 'threshold', {}],
  ['st', 'stencil', { width_mm: 120, thickness_mm: 2 }],
  ['br', 'bridges', { bridge_spacing: 'almost greedy' }],
]
const edges = [['src', 'image', 'thr', 'image'], ['thr', 'mask', 'st', 'mask'], ['st', 'solid', 'br', 'body']]
const graph = {
  nodes: nodes.map(([id, type, params]) => ({ id, type, params })),
  edges: edges.map(([from, out, to, input]) => ({ from: [from, out], to: [to, input] })),
}
const scratch = mkdtempSync(join(tmpdir(), 'stencil-progress-'))
let server, browser
try {
  const project = join(scratch, 'project.json')
  const imagePath = join(scratch, 'rings.svg')
  writeFileSync(imagePath, svg)
  writeFileSync(project, JSON.stringify({ version: 2, graph, images: { picture: { name: 'rings.svg', base64: Buffer.from(svg).toString('base64') } } }))
  const results = { environment: { cpu: cpus()[0]?.model, node: process.version }, cli: [], ui: [] }
  const direct = spawnSync(join(root, 'target/release/examples/progress_overhead'), [imagePath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (direct.error) throw direct.error
  if (direct.status !== 0) throw new Error(`Native hook comparison failed: ${direct.stderr}`)
  results.nativeHookComparison = JSON.parse(direct.stdout)
  for (let i = 0; i < repeats; i++) {
    const start = performance.now()
    const child = spawnSync(join(root, 'target/release/stencil'), [
      '--project', project, '--threads', '1', '-o', join(scratch, `out${i}.stl`),
      '--report-file', join(scratch, `report${i}.json`),
    ], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 16 * 1024 * 1024 })
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error(`CLI failed: ${child.stderr}`)
    const stderr = child.stderr
    const wallMs = performance.now() - start
    const report = JSON.parse(readFileSync(join(scratch, `report${i}.json`), 'utf8'))
    const output = readFileSync(join(scratch, `out${i}.stl`))
    if (output.length <= 84 || output.length !== 84 + 50 * output.readUInt32LE(80) || report.findings.some((f) => f.node === 'br' && f.level === 'error')) throw new Error(`Invalid CLI output: bytes=${output.length}, findings=${JSON.stringify(report.findings)}`)
    results.cli.push({ wallMs, events: stderr.split('\n').filter((s) => s.startsWith('progress ')).length, sha256: createHash('sha256').update(output).digest('hex'), timing: report.timing })
  }
  server = await createServer({ root: join(root, 'web'), configFile: join(root, 'web/vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  browser = await chromium.launch()
  results.environment.browser = browser.version()
  for (let i = 0; i < repeats; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.route('**/pkg-mt/**', (route) => route.abort())
    await context.addInitScript(() => {
      window.__noSplit = true
      window.__progressEvents = []
      const Original = window.Worker
      window.Worker = class extends Original {
        constructor(url, options) {
          super(url, options)
          this.addEventListener('message', ({ data }) => {
            if (data.kind === 'progress') window.__progressEvents.push({ node: data.step.node, state: data.step.state.state, message: data.step.state.message, logs: data.step.log.length })
          })
        }
      }
    })
    const page = await context.newPage()
    try {
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
      await page.waitForSelector('button[aria-label="Command palette"]')
      await page.evaluate(async ({ svg, nodes, edges }) => {
        const { api } = await import('/src/api.ts')
        const image = await api.upload(new File([svg], 'rings.svg', { type: 'image/svg+xml' }))
        window.__progressStore = await import('/src/store.ts')
        window.__progressGraph = {
          nodes: nodes.map(([id, type, params], i) => ({ id, type: 'studio', position: { x: i * 300, y: 0 }, data: { type, params: id === 'src' ? { ...params, image_id: image.id } : params } })),
          edges: edges.map(([source, sourceHandle, target, targetHandle]) => ({ id: `${source}-${target}`, source, sourceHandle, target, targetHandle })),
        }
      }, { svg, nodes, edges })
      const run = page.evaluate(async () => {
        const { useStudio, runGraph } = window.__progressStore
        window.__progressEvents.length = 0
        let frames = 0, maxFrameGapMs = 0, last = performance.now(), running = true
        const frame = (t) => {
          if (!running) return
          maxFrameGapMs = Math.max(maxFrameGapMs, t - last)
          last = t
          frames++
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
        const start = performance.now()
        useStudio.setState(window.__progressGraph)
        await runGraph()
        const wallMs = performance.now() - start
        running = false
        const state = useStudio.getState()
        if (state.error || state.busy || state.nodes.some((n) => state.runs[n.id]?.state !== 'done')) throw new Error(JSON.stringify({ error: state.error, runs: state.runs }))
        return { wallMs, frames, maxFrameGapMs, events: window.__progressEvents }
      })
      let finished = false
      run.finally(() => { finished = true }).catch(() => {})
      const inputMs = []
      while (!finished) {
        const start = performance.now()
        await page.getByRole('button', { name: 'Command palette', exact: true }).click()
        await page.getByRole('textbox', { name: 'Command palette' }).waitFor()
        await page.keyboard.press('Escape')
        inputMs.push(performance.now() - start)
      }
      const sample = await run
      sample.inputMs = inputMs
      sample.output = await page.evaluate(async () => {
        const { useStudio } = window.__progressStore
        const { artifactUrl } = await import('/src/api.ts')
        const key = useStudio.getState().runs.br.key
        const bytes = await (await fetch(artifactUrl(key, 'solid'))).arrayBuffer()
        if (bytes.byteLength <= 84 || bytes.byteLength !== 84 + 50 * new DataView(bytes).getUint32(80, true)) throw new Error('Invalid UI STL')
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('')
        return { bytes: bytes.byteLength, hash }
      })
      if (sample.output.hash !== results.cli[0].sha256) throw new Error('CLI/UI output mismatch')
      results.ui.push(sample)
      console.error(`sample ${i + 1}: CLI ${results.cli[i].wallMs.toFixed(1)}ms/${results.cli[i].events} events, UI ${sample.wallMs.toFixed(1)}ms/${sample.events.length} events`)
    } finally { await context.close() }
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser?.close()
  await server?.close()
  rmSync(scratch, { recursive: true, force: true })
}
