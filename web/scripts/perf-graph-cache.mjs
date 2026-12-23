import { createServer } from 'vite'
import { chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  const samples = []
  for (const workload of ['chain', 'branches', 'large', 'split']) {
    const context = await browser.newContext()
    // Isolate cache policy from Rayon pool sizing; split still uses two real engine workers.
    await context.route('**/pkg-mt/**', (route) => route.abort())
    const page = await context.newPage()
    await page.route('**/__cache_bench', (route) => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Graph cache</title>',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    }))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__cache_bench`)
    try {
      samples.push(await page.evaluate(async (workload) => {
        const wasm = await import('/pkg/stencil_wasm.js')
        const module = await wasm.default()
        const statsSupported = typeof wasm.Engine.prototype.cache_stats === 'function'
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048"><rect width="2048" height="2048" fill="white"/><circle cx="1024" cy="1024" r="700"/></svg>'
        const hash = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('')
        const phases = []
        if (workload !== 'split') {
          const e = new wasm.Engine()
          try {
            const image = JSON.parse(e.add_image(new TextEncoder().encode(svg)))
            const nodes = [{ id: 'n0', type: 'source', params: { image_id: image.id, resolution: 32 } }]
            const edges = []
            if (workload !== 'large') for (let i = 1; i < 96; i++) {
              const threshold = workload === 'branches' || i === 1
              nodes.push({ id: `n${i}`, type: threshold ? 'threshold' : 'morphology', params: threshold ? { threshold: i } : { radius: 1 } })
              edges.push({ from: [threshold ? 'n0' : `n${i - 1}`, threshold ? 'image' : 'mask'], to: [`n${i}`, threshold ? 'image' : 'mask'] })
            }
            const graph = { nodes, edges }
            const keys = new Map()
            const run = async (phase) => {
              const p = e.prepare(JSON.stringify(graph), '')
              const start = performance.now()
              let hits = 0, computed = 0, lastKey
              try {
                for (const id of nodes.map((n) => n.id)) {
                  const r = JSON.parse(e.step(p, id))
                  if (r.nodes[id].state !== 'done') throw new Error(JSON.stringify(r))
                  if (r.nodes[id].cached) hits++
                  else computed++
                  for (const f of r.fresh) {
                    if (!e.info(f.key, f.out)) throw new Error('Fresh output unavailable')
                  }
                  keys.set(r.nodes[id].key, id === 'n0' ? 'image' : 'mask')
                  lastKey = r.nodes[id].key
                }
              } finally { p.free() }
              const wallMs = performance.now() - start
              const last = nodes.at(-1)
              const out = last.id === 'n0' ? 'image' : 'mask'
              const bytes = e.artifact(lastKey, out)
              const retained = [...keys].filter(([key, out]) => e.info(key, out)).length
              const sample = { phase, hits, computed, wallMs, retained,
                cache: statsSupported ? JSON.parse(e.cache_stats()) : null,
                wasmLinearBytes: module.memory.buffer.byteLength, hash: await hash(bytes) }
              phases.push(sample)
              return sample
            }
            if (workload === 'large') {
              for (let resolution = 1976; resolution < 2000; resolution++) {
                nodes[0].params.resolution = resolution
                await run(`image-${resolution}`)
              }
              if (keys.size !== 24) throw new Error('Large workload was clamped to duplicate keys')
              const latest = await run('warm-latest')
              nodes[0].params.resolution = 1976
              const revisit = await run('revisit-oldest')
              if (latest.computed !== 0 || !phases[0].hash || revisit.hash !== phases[0].hash) throw new Error('Large artifact mismatch')
            } else {
              const cold = await run('cold')
              const warm = await run('warm')
              if (cold.hash !== warm.hash) throw new Error('Warm output mismatch')
              nodes.at(-1).params = workload === 'branches' ? { threshold: 200 } : { radius: 2 }
              await run('edit')
            }
            if (workload === 'chain' || workload === 'branches') {
              const { api, artifactUrl, engineCacheStats } = await import('/src/api.ts')
              window.__noSplit = true
              await api.upload(new File([svg], 'cache.svg'))
              for (const phase of ['ui-cold', 'ui-warm']) {
                const states = {}
                const result = await api.run(graph, undefined, (s) => {
                  if (s.state.state === 'done') states[s.node] = s.state
                })
                if (result.status !== 'done' || Object.keys(states).length !== 96) throw new Error('UI graph failed')
                const final = states.n95
                const url = artifactUrl(final.key, 'mask')
                if (!url || await hash(new Uint8Array(await (await fetch(url)).arrayBuffer())) !== phases.at(2).hash) {
                  throw new Error('Browser-evicted warm output was not restored')
                }
                phases.push({ phase, hits: Object.values(states).filter((s) => s.cached).length,
                  cache: statsSupported ? await engineCacheStats() : null })
              }
            }
          } finally { e.free() }
        } else {
          const { api, artifactUrl, engineStatus, engineCacheStats } = await import('/src/api.ts')
          window.__noSplit = false
          const liveBlobUrls = new Set()
          const createUrl = URL.createObjectURL.bind(URL)
          const revokeUrl = URL.revokeObjectURL.bind(URL)
          URL.createObjectURL = (blob) => {
            const url = createUrl(blob)
            liveBlobUrls.add(url)
            return url
          }
          URL.revokeObjectURL = (url) => {
            liveBlobUrls.delete(url)
            revokeUrl(url)
          }
          const observed = []
          const Original = window.Worker
          window.Worker = class extends Original {
            constructor(...args) {
              super(...args)
              const states = []
              observed.push(states)
              this.addEventListener('message', ({ data }) => {
                if (data.kind === 'progress' && data.step.state.state === 'done') states.push(data.step.state)
              })
            }
          }
          const circles = Array.from({ length: 24 }, (_, i) => `<circle cx="${20 + i % 6 * 32}" cy="${20 + Math.floor(i / 6) * 32}" r="9"/>`).join('')
          const image = await api.upload(new File([`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="136"><rect width="200" height="136" fill="white"/>${circles}</svg>`], 'cache.svg'))
          const graph = {
            nodes: [
              ['src', 'source', { image_id: image.id, resolution: 2000 }], ['thr', 'threshold', {}],
              ['ma', 'morphology', { op: 'open', radius: 9 }], ['mb', 'morphology', { op: 'open', radius: 16 }],
              ['sa', 'stencil', { width_mm: 100 }], ['sb', 'stencil', { width_mm: 110 }],
              ['ba', 'bridges', {}], ['bb', 'bridges', {}],
            ].map(([id, type, params]) => ({ id, type, params })),
            edges: [
              ['src', 'image', 'thr', 'image'], ['thr', 'mask', 'ma', 'mask'], ['thr', 'mask', 'mb', 'mask'],
              ['ma', 'mask', 'sa', 'mask'], ['mb', 'mask', 'sb', 'mask'],
              ['sa', 'solid', 'ba', 'body'], ['sb', 'solid', 'bb', 'body'],
            ].map(([a, b, c, d]) => ({ from: [a, b], to: [c, d] })),
          }
          for (const phase of ['cold', 'first-split', 'warm-split', 'edit']) {
            if (phase === 'edit') graph.nodes.find((n) => n.id === 'sa').params.width_mm = 120
            const states = {}
            const start = performance.now()
            const result = await api.run(graph, undefined, (s) => { if (s.state.state !== 'running') states[s.node] = s.state })
            const wallMs = performance.now() - start
            if (result.status !== 'done' || Object.keys(states).length !== 8 || Object.values(states).some((s) => s.state !== 'done')) throw new Error(JSON.stringify({ result, states }))
            const hashes = {}
            for (const id of ['ba', 'bb']) {
              const key = states[id].key
              const info = await api.info(key, 'parts')
              const [name] = Object.keys(info.files ?? {})
              if (!name) throw new Error('Missing part metadata')
              const bytes = await api.part(key, 'parts', name)
              const encoded = new Uint8Array(await (await fetch(artifactUrl(key, 'parts'))).arrayBuffer())
              hashes[id] = await hash(bytes)
              if (hashes[id] !== await hash(encoded)) throw new Error('Download/preview mismatch')
            }
            if (phase !== 'cold' && hashes.bb !== phases[0].hashes.bb) throw new Error('Unchanged branch mismatch')
            if (phase === 'warm-split' && hashes.ba !== phases[0].hashes.ba) throw new Error('Warm split mismatch')
            if (phase === 'edit' && hashes.ba === phases[0].hashes.ba) throw new Error('Edit did not change output')
            const cache = statsSupported ? await engineCacheStats() : null
            phases.push({ phase, wallMs, workers: engineStatus().workers, cache, hashes, liveBlobUrls: liveBlobUrls.size,
              ownerHits: Object.values(states).filter((s) => s.cached).length,
              engineWork: observed.map((states) => {
                const done = states.splice(0)
                return { hits: done.filter((s) => s.cached).length, computed: done.filter((s) => !s.cached).length }
              }) })
          }
          if (!phases.slice(1).some((p) => p.workers === 2)) throw new Error('Planner did not split')
          if (statsSupported && (phases[0].liveBlobUrls !== phases[1].liveBlobUrls || phases[1].liveBlobUrls !== phases[2].liveBlobUrls)) {
            throw new Error('Warm artifact restoration leaked blob URLs')
          }
        }
        return { workload, phases }
      }, workload))
      console.error(`Finished ${workload}`)
    } finally { await context.close() }
  }
  console.log(JSON.stringify({ browser: browser.version(), node: process.version, samples }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
