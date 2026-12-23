import { createServer } from 'vite'
import { chromium } from 'playwright'
import { cpus, totalmem, release } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const web = resolve(fileURLToPath(new URL('..', import.meta.url)))
const repeats = Number(process.env.BENCH_REPEATS ?? 3)
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('Invalid BENCH_REPEATS')
const tiled = process.env.BENCH_TILED === '1'
const circles = Array.from({ length: 24 }, (_, i) =>
  `<circle cx="${20 + (i % 6) * 32}" cy="${20 + Math.floor(i / 6) * 32}" r="9"/>`).join('')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="136"><rect width="200" height="136" fill="white"/><g fill="black">${circles}</g></svg>`

const server = await createServer({ root: web, configFile: resolve(web, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`
  const results = {
    environment: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), osRelease: release(), node: process.version, browser: browser.version() },
    repeats, tiled, samples: [],
  }
  for (let iteration = 0; iteration < repeats; iteration++) {
    for (const mode of ['single', 'threaded']) {
      for (const split of [false, true]) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        if (mode === 'single') await context.route('**/pkg-mt/**', (route) => route.abort())
        await context.addInitScript((split) => {
          window.__noSplit = !split
          window.__poolWorkers = []
          window.__poolEvents = []
          const Original = window.Worker
          window.Worker = class extends Original {
            constructor(url, options) {
              super(url, options)
              const index = window.__poolWorkers.length
              window.__poolWorkers.push({ threads: null })
              this.addEventListener('message', (event) => {
                const m = event.data
                if (m.id === -100 && m.kind === 'result') {
                  window.__poolWorkers[index].threads = m.ok
                } else if (m.kind !== 'progress') {
                  window.__poolEvents.push({ index, id: m.id, kind: m.kind, at: performance.now() })
                }
              })
              this.postMessage({ id: -100, op: 'threads' })
            }
            postMessage(message, transfer) {
              if (message.op === 'run') window.__poolEvents.push({ index: window.__poolWorkers.findIndex((w) => w.worker === this), id: message.id, kind: 'run', at: performance.now() })
              super.postMessage(message, transfer ?? [])
            }
          }
          // Associate the wrapper with its entry after construction, including workers created during startup.
          const Wrapped = window.Worker
          window.Worker = class extends Wrapped {
            constructor(url, options) {
              super(url, options)
              window.__poolWorkers.at(-1).worker = this
            }
          }
        }, split)
        const page = await context.newPage()
        try {
          await page.goto(url)
          await page.waitForSelector('button[aria-label="Command palette"]')
          const browserEnvironment = await page.evaluate(() => ({ cores: navigator.hardwareConcurrency, isolated: crossOriginIsolated }))
          if (!browserEnvironment.isolated) throw new Error('Benchmark page must be cross-origin isolated')
          results.environment.browserCores = browserEnvironment.cores
          await page.evaluate(async ({ svg, tiled }) => {
            const { api } = await import('/src/api.ts')
            const image = await api.upload(new File([svg], 'holes.svg', { type: 'image/svg+xml' }))
            let nodes = [
              ['src', 'source', { image_id: image.id, resolution: 2000 }],
              ['thr', 'threshold', {}],
              ['ma', 'morphology', { op: 'open', radius: 9 }],
              ['mb', 'morphology', { op: 'open', radius: 16 }],
              ['sta', 'stencil', { width_mm: 100, thickness_mm: 2 }],
              ['stb', 'stencil', { width_mm: 110, thickness_mm: 2 }],
              ['bra', 'bridges', {}],
              ['brb', 'bridges', {}],
            ]
            let edges = [
              ['src', 'image', 'thr', 'image'], ['thr', 'mask', 'ma', 'mask'], ['thr', 'mask', 'mb', 'mask'],
              ['ma', 'mask', 'sta', 'mask'], ['mb', 'mask', 'stb', 'mask'],
              ['sta', tiled ? 'parts' : 'solid', 'bra', 'body'], ['stb', tiled ? 'parts' : 'solid', 'brb', 'body'],
            ]
            if (tiled) {
              nodes = []
              edges = []
              for (const suffix of ['a', 'b']) {
                nodes.push(
                  [`src${suffix}`, 'source', { image_id: image.id, resolution: suffix === 'a' ? 2000 : 1900 }],
                  [`thr${suffix}`, 'threshold', {}], [`m${suffix}`, 'morphology', { op: 'open', radius: suffix === 'a' ? 9 : 16 }],
                  [`lay${suffix}`, 'tile_layout', { width_mm: 240, max_x: 80, max_y: 70, connector: 'none' }],
                  [`st${suffix}`, 'stencil', { thickness_mm: 2 }], [`br${suffix}`, 'bridges', {}],
                )
                edges.push(
                  [`src${suffix}`, 'image', `thr${suffix}`, 'image'], [`thr${suffix}`, 'mask', `m${suffix}`, 'mask'],
                  [`m${suffix}`, 'mask', `lay${suffix}`, 'mask'], [`m${suffix}`, 'mask', `st${suffix}`, 'mask'],
                  [`lay${suffix}`, 'tiles', `st${suffix}`, 'tiles'], [`st${suffix}`, 'parts', `br${suffix}`, 'body'],
                )
              }
            }
            window.__poolGraph = {
              nodes: nodes.map(([id, type, params], i) => ({ id, type: 'studio', position: { x: (i % 4) * 300, y: Math.floor(i / 4) * 300 }, data: { type, params } })),
              edges: edges.map(([source, sourceHandle, target, targetHandle]) => ({ id: `${source}-${target}`, source, sourceHandle, target, targetHandle })),
            }
            window.__poolStore = await import('/src/store.ts')
            window.__poolApi = await import('/src/api.ts')
          }, { svg, tiled })
          const phases = []
          for (const phase of ['cold', 'warm', 'edit', 'edit2']) {
            const run = page.evaluate(async ({ phase, tiled }) => {
              const { useStudio, rerun, runGraph } = window.__poolStore
              const { engineStatus } = window.__poolApi
              window.__poolEvents.length = 0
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
              if (phase === 'cold') {
                useStudio.setState(window.__poolGraph)
                await runGraph()
              } else if (phase === 'warm') await rerun()
              else {
                const increment = phase === 'edit' ? 1 : 2
                const nodes = useStudio.getState().nodes.map((n) => n.id === 'ma' || n.id === 'mb'
                  ? { ...n, data: { ...n.data, params: { ...n.data.params, radius: (n.id === 'ma' ? 9 : 16) + increment } } }
                  : n)
                useStudio.setState({ nodes })
                await runGraph()
              }
              const wallMs = performance.now() - start
              running = false
              const state = useStudio.getState()
              if (state.error || state.busy || state.nodes.some((n) => state.runs[n.id]?.state !== 'done')) {
                throw new Error(`Graph failed: ${JSON.stringify({ error: state.error, runs: state.runs })}`)
              }
              return { wallMs, frames, maxFrameGapMs, workers: engineStatus().workers, threads: window.__poolWorkers.map((w) => w.threads), events: window.__poolEvents }
            }, { phase, tiled })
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
            sample.outputs = await page.evaluate(async (tiled) => {
              const { useStudio } = window.__poolStore
              const { api, artifactUrl } = window.__poolApi
              const state = useStudio.getState()
              const outputs = {}
              for (const id of ['bra', 'brb']) {
                const key = state.runs[id].key
                const out = tiled ? 'parts' : 'solid'
                const info = await api.info(key, out)
                const names = tiled ? Object.keys(info.files ?? {}) : ['solid']
                if (!names.length || (!tiled && !info.stats?.watertight)) throw new Error(`Invalid output ${id}: ${JSON.stringify(info)}`)
                outputs[id] = []
                for (const name of names) {
                  const bytes = tiled ? (await api.part(key, out, name)).buffer : await (await fetch(artifactUrl(key, out))).arrayBuffer()
                  const view = new DataView(bytes)
                  if (bytes.byteLength <= 84 || bytes.byteLength !== 84 + 50 * view.getUint32(80, true)) throw new Error(`Invalid STL ${id}/${name}`)
                  outputs[id].push([...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join(''))
                }
              }
              return outputs
            }, tiled)
            sample.inputMs = inputMs
            phases.push({ phase, ...sample })
          }
          const sample = { iteration, mode, split, phases }
          if (sample.phases.some((p) => p.threads.some((t) => !t || (mode === 'single' ? t.n !== 1 : t.n < 2)))) throw new Error(`Wrong WASM mode: ${JSON.stringify(sample)}`)
          if (split && !sample.phases.some((p) => p.events.filter((e) => e.kind === 'run').length === 2)) throw new Error('Planner did not split')
          if (!split && sample.phases.some((p) => p.workers !== 1)) throw new Error('Unexpected split')
          for (const phase of phases) {
            const previous = results.samples[0]?.phases.find((p) => p.phase === phase.phase)
            if (previous && JSON.stringify(previous.outputs) !== JSON.stringify(phase.outputs)) throw new Error(`Output mismatch in ${phase.phase}`)
            const runs = phase.events.filter((e) => e.kind === 'run')
            if (runs.length === 2 && (
                !runs.every((r) => phase.events.some((e) => e.id === r.id && e.kind === 'result' && e.at > Math.max(...runs.map((x) => x.at)))))) {
              throw new Error(`Split did not overlap: ${JSON.stringify(phase.events)}`)
            }
          }
          results.samples.push(sample)
          console.error(`${mode} split=${split} #${iteration + 1}: ${phases.map((p) => `${p.phase} ${p.wallMs.toFixed(1)}ms ${p.workers} workers`).join(', ')}`)
        } finally { await context.close() }
      }
    }
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
