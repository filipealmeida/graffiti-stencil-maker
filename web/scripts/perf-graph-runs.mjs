import { createServer } from 'vite'
import { chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const repeats = Number(process.env.BENCH_REPEATS ?? 5)
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('Invalid BENCH_REPEATS')
const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  const results = []
  for (const mode of ['single', 'threaded']) {
    const context = await browser.newContext()
    if (mode === 'single') await context.route('**/pkg-mt/**', (route) => route.abort())
    const page = await context.newPage()
    // Load modules without mounting the studio or starting an unrelated graph run.
    await page.route('**/__graph_bench', (route) => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Graph runs</title>',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    }))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__graph_bench`)
    for (const count of [4, 80]) for (const shape of ['chain', 'branches']) {
      const sample = await page.evaluate(async ({ count, shape, repeats, mode }) => {
        const { api, artifactUrl } = await import('/src/api.ts')
        window.__noSplit = true
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="white"/><circle cx="16" cy="16" r="8"/></svg>'
        const image = await api.upload(new File([svg], 'bench.svg'))
        const threads = await api.threads()
        if (mode === 'threaded' && threads.n < 2) throw new Error(`Threaded engine unavailable: ${JSON.stringify(threads)}`)
        const nodes = [{ id: 'n0', type: 'source', params: { image_id: image.id, resolution: 32 } }]
        const edges = []
        for (let i = 1; i < count; i++) {
          nodes.push({ id: `n${i}`, type: i === 1 || shape === 'branches' ? 'threshold' : 'morphology', params: i === 1 || shape === 'branches' ? { threshold: i } : { radius: 1 } })
          edges.push({ from: [shape === 'branches' || i === 1 ? 'n0' : `n${i - 1}`, shape === 'branches' || i === 1 ? 'image' : 'mask'], to: [`n${i}`, i === 1 || shape === 'branches' ? 'image' : 'mask'] })
        }
        const graph = { nodes, edges }
        const samples = []
        for (let iteration = 0; iteration < repeats; iteration++) {
          // A fresh worker for each cold/warm pair; upload replay is outside the timer.
          const worker = new Worker(new URL('/src/engine.worker.ts', location.href), { type: 'module' })
          let seq = 0
          const call = (message) => new Promise((resolve, reject) => {
            const id = ++seq
            const receive = (event) => {
              const m = event.data
              if (m.id !== id || m.kind === 'progress') return
              worker.removeEventListener('message', receive)
              if (m.kind === 'error') reject(new Error(m.error))
              else resolve(m.ok)
            }
            worker.addEventListener('message', receive)
            worker.postMessage({ ...message, id })
          })
          await call({ op: 'image', bytes: new TextEncoder().encode(svg).buffer })
          const run = async () => {
            const states = {}
            let artifacts = 0
            let invalidArtifact = false
            const receive = (event) => {
              if (event.data.kind !== 'progress') return
              const step = event.data.step
              if (step.state.state === 'done' || step.state.state === 'error') states[step.node] = step.state
              for (const a of step.artifacts) {
                if (!a.mime || !a.bytes.length) invalidArtifact = true
                artifacts++
              }
            }
            worker.addEventListener('message', receive)
            const start = performance.now()
            const result = await call({ op: 'run', graph: JSON.stringify(graph), targets: '' })
            const wallMs = performance.now() - start
            worker.removeEventListener('message', receive)
            if (invalidArtifact || result.status !== 'done' || Object.keys(states).length !== count || Object.values(states).some((s) => s.state !== 'done')) throw new Error(JSON.stringify({ invalidArtifact, result, states }))
            return { wallMs, artifacts, cached: Object.values(states).filter((s) => s.cached).length, keys: Object.fromEntries(Object.entries(states).map(([id, s]) => [id, s.key])) }
          }
          try {
            const cold = await run()
            const warm = await run()
            if (JSON.stringify(cold.keys) !== JSON.stringify(warm.keys)) throw new Error('Warm keys changed')
            samples.push({ cold, warm })
          } finally { worker.terminate() }
        }
        // Isolate repeated setup + ancestor/cache traversal from message-loop yields and encoding.
        const wasm = await import('/pkg/stencil_wasm.js')
        const { plan } = await import('/src/plan.ts')
        await wasm.default()
        const e = new wasm.Engine()
        let direct
        try {
          e.add_image(new TextEncoder().encode(svg))
          const text = JSON.stringify(graph)
          e.run(text, '')
          const start = performance.now()
          for (const node of nodes) JSON.parse(e.run(text, JSON.stringify([node.id])))
          const repeatedMs = performance.now() - start
          const once = performance.now()
          JSON.parse(e.run(text, ''))
          const onceMs = performance.now() - once
          let preparedMs = null
          let preparation
          if (e.prepare) {
            const start = performance.now()
            const prepared = e.prepare(text, '')
            const prepareMs = performance.now() - start
            try {
              const startSchedule = performance.now()
              const schedule = JSON.parse(prepared.schedule())
              const order = plan(schedule.nodes, schedule.edges, null)
              if (!order) throw new Error('Invalid prepared schedule')
              const scheduleMs = performance.now() - startSchedule
              const startSteps = performance.now()
              for (const id of order) JSON.parse(e.step(prepared, id))
              preparation = { prepareMs, scheduleMs, stepsMs: performance.now() - startSteps }
            } finally { prepared.free() }
            preparedMs = performance.now() - start
          }
          direct = { repeatedMs, onceMs, preparedMs, preparation }
        } finally { e.free() }
        // Also include the public API's artifact registration and scheduling.
        const start = performance.now()
        const states = {}
        const result = await api.run(graph, undefined, (s) => { states[s.node] = s.state })
        const apiMs = performance.now() - start
        const final = states[`n${count - 1}`]
        if (result.status !== 'done' || final.state !== 'done' || !artifactUrl(final.key, 'mask')) throw new Error('API output missing')
        return { count, shape, mode, threads, samples, direct, apiMs }
      }, { count, shape, repeats, mode })
      results.push(sample)
      console.error(`${mode} ${count} ${shape}: repeated=${sample.direct.repeatedMs.toFixed(1)} ms once=${sample.direct.onceMs.toFixed(1)} ms`)
    }
    await context.close()
  }
  console.log(JSON.stringify({ repeats, browser: browser.version(), results }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
