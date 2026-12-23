import { createServer } from 'vite'
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpus, release } from 'node:os'

const web = resolve(fileURLToPath(new URL('..', import.meta.url)))
const repeats = Number(process.env.BENCH_REPEATS ?? 3)
const count = Number(process.env.BENCH_ASSETS ?? 60)
if (![repeats, count].every((n) => Number.isInteger(n) && n > 0)) throw new Error('Invalid benchmark counts')
const fontPath = process.env.BENCH_FONT ?? resolve(web, '../crates/stencil-core/fonts/DejaVuSerif-Bold.ttf')
const font = readFileSync(fontPath).toString('base64')
const server = await createServer({ root: web, configFile: resolve(web, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`
  const samples = []
  for (let iteration = 0; iteration < repeats; iteration++) {
    const context = await browser.newContext()
    // Isolate asset restoration from thread pool cost. Both revisions use the same fallback.
    await context.route('**/pkg-mt/**', (route) => route.abort())
    await context.addInitScript(({ font }) => {
      const bytes = Uint8Array.from(atob(font), (c) => c.charCodeAt(0))
      window.queryLocalFonts = async () => Array.from({ length: 12 }, (_, i) => ({
        postscriptName: `bench-font-${i}`, fullName: `Benchmark ${i}`, family: 'Benchmark', style: 'Regular',
        blob: async () => new Blob([bytes]),
      }))
      window.__assetMessages = []
      window.__assetWorkers = []
      const Original = window.Worker
      window.Worker = class extends Original {
        constructor(url, options) {
          super(url, options)
          this.index = window.__assetWorkers.length
          window.__assetWorkers.push(this)
          this.addEventListener('message', (event) => {
            const m = event.data
            // Fixed scheduler costs make the helper case deterministic without timing geometry.
            if (m.kind === 'progress' && m.step.state.state === 'done') {
              m.step.state.ms = 600
              m.step.state.cached = false
            }
          })
        }
        postMessage(m, transfer) {
          window.__assetMessages.push({ worker: this.index, op: m.op, bytes: m.bytes?.byteLength ?? 0 })
          super.postMessage(m, transfer ?? [])
        }
      }
    }, { font })
    const page = await context.newPage()
    try {
      await page.goto(url)
      await page.waitForFunction(() => !!document.querySelector('.react-flow'))
      const seeded = await page.evaluate(async (count) => {
        const { api } = await import('/src/api.ts')
        await api.nodeTypes()
        const images = [], models = []
        const padding = ' '.repeat(256 * 1024)
        for (let i = 0; i < count; i++) {
          images.push(await api.upload(new File([`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><!--${i}${padding}--><rect width="20" height="20"/></svg>`], `${i}.svg`)))
          models.push(await api.uploadModel(new File([`# ${i}${padding}\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n`], `${i}.obj`)))
        }
        const nodes = [
          { id: 'image', type: 'source', params: { image_id: images[0].id, resolution: 32 } },
          { id: 'model', type: 'mesh_import', params: { model_id: models[0].id, format: 'obj' } },
          { id: 'text', type: 'text', params: { text: 'O', system_font: 'bench-font-0', size: 20 } },
        ]
        const graph = { nodes, edges: [] }
        const { useStudio, STORE_KEY } = await import('/src/store.ts')
        useStudio.setState({
          nodes: nodes.map((n, i) => ({ id: n.id, type: 'studio', position: { x: i * 320, y: 0 }, data: { type: n.type, params: n.params } })), edges: [],
        })
        return { graph, storedCount: images.length + models.length, storeKey: STORE_KEY }
      }, count)
      await page.waitForFunction((key) => {
        const draft = JSON.parse(localStorage.getItem(key) ?? 'null')
        return draft?.nodes?.length === 3 && ['image', 'model', 'text'].every((id) => draft.nodes.some((n) => n.id === id))
      }, seeded.storeKey)
      const start = Date.now()
      await page.reload()
      await page.evaluate(async () => {
        window.__assetStore = (await import('/src/store.ts')).useStudio
      })
      await page.waitForFunction(() => {
        const s = window.__assetStore.getState()
        if (s.error) throw new Error(s.error)
        return ['image', 'model', 'text'].every((id) => s.runs[id]?.state === 'done') && !s.busy
      })
      const startupMs = Date.now() - start
      const memory = async () => {
        const sizes = []
        for (const worker of page.workers()) {
          sizes.push(await worker.evaluate(async () => {
            const st = await import('/pkg/stencil_wasm.js')
            return (await st.default()).memory.buffer.byteLength
          }))
        }
        return sizes
      }
      const startup = { ms: startupMs, wasmCapacityBytes: await memory(), messages: await page.evaluate(() => window.__assetMessages) }
      // Fonts not needed by this graph remain available in the session cache.
      await page.evaluate(async (graph) => {
        const { api } = await import('/src/api.ts')
        for (let i = 1; i < 12; i++) await api.useFont(`bench-font-${i}`)
        window.__noSplit = true
        await api.run(graph, undefined, () => {})
        window.__noSplit = false
        window.__assetMessages.length = 0
      }, seeded.graph)
      const helper = await page.evaluate(async (graph) => {
        const { api, engineStatus } = await import('/src/api.ts')
        const done = new Set()
        const start = performance.now()
        const result = await api.run(graph, undefined, (s) => { if (s.state.state === 'done') done.add(s.node) })
        if (result.status !== 'done' || done.size !== graph.nodes.length || engineStatus().workers !== 2) throw new Error(`Helper failed: ${JSON.stringify(result)}`)
        return { ms: performance.now() - start, messages: window.__assetMessages }
      }, seeded.graph)
      helper.wasmCapacityBytes = await memory()
      const restart = await page.evaluate(async (graph) => {
        const { api } = await import('/src/api.ts')
        window.__noSplit = true
        window.__assetMessages.length = 0
        // Stop at a running-node boundary, exercising the real hard-restart path.
        let stopped = false
        const start = performance.now()
        try {
          await api.run(graph, undefined, (s) => {
            if (!stopped && s.state.state === 'running') { stopped = true; api.stop() }
          })
        } catch (error) {
          if (error.message !== 'superseded') throw error
        }
        if (!stopped) throw new Error('Restart not exercised')
        const done = new Set()
        const result = await api.run(graph, undefined, (s) => { if (s.state.state === 'done') done.add(s.node) })
        if (result.status !== 'done' || done.size !== graph.nodes.length) throw new Error(`Recovery failed: ${JSON.stringify(result)}`)
        return { ms: performance.now() - start, messages: window.__assetMessages }
      }, seeded.graph)
      restart.wasmCapacityBytes = await memory()
      const summary = (s) => ({
        ms: s.ms, assetBytes: s.messages.reduce((n, m) => n + m.bytes, 0),
        assetMessages: s.messages.filter((m) => m.bytes).length, wasmCapacityBytes: s.wasmCapacityBytes,
      })
      samples.push({ iteration, storedCount: seeded.storedCount, startup: summary(startup), helper: summary(helper), restart: summary(restart) })
    } finally { await context.close() }
  }
  console.log(JSON.stringify({ environment: { cpu: cpus()[0]?.model, os: release(), node: process.version, browser: browser.version() }, count, repeats, fontBytes: Buffer.from(font, 'base64').length, samples }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
