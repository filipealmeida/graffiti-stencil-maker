import { createServer } from 'vite'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, cpus, totalmem, release } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const web = join(root, 'web')
const binary = join(root, 'target/release/stencil')
const repeats = Number(process.env.BENCH_REPEATS ?? 3)
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('BENCH_REPEATS must be a positive integer')

// Separate black holes, no floating islands. Identical source bytes are used by both clients.
const circles = Array.from({ length: 24 }, (_, i) =>
  `<circle cx="${20 + (i % 6) * 32}" cy="${20 + Math.floor(i / 6) * 32}" r="9"/>`).join('')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="136"><rect width="200" height="136" fill="white"/><g fill="black">${circles}</g></svg>`

function graph(resolution, fanout = false) {
  const nodes = [
    { id: 'src', type: 'source', params: { image_id: 'picture', resolution } },
    { id: 'thr', type: 'threshold', params: {} },
  ]
  const edges = [{ from: ['src', 'image'], to: ['thr', 'image'] }]
  for (const suffix of fanout ? ['a', 'b'] : ['a']) {
    if (fanout) {
      const radius = resolution === 180 ? (suffix === 'a' ? 1 : 2) : (suffix === 'a' ? 9 : 16)
      nodes.push({ id: `m${suffix}`, type: 'morphology', params: { op: 'open', radius } })
      edges.push({ from: ['thr', 'mask'], to: [`m${suffix}`, 'mask'] })
    }
    nodes.push({ id: `st${suffix}`, type: 'stencil', params: { width_mm: suffix === 'a' ? 100 : 110, thickness_mm: 2 } })
    nodes.push({ id: `br${suffix}`, type: 'bridges', params: {} })
    edges.push({ from: [fanout ? `m${suffix}` : 'thr', 'mask'], to: [`st${suffix}`, 'mask'] })
    edges.push({ from: [`st${suffix}`, 'solid'], to: [`br${suffix}`, 'body'] })
  }
  return { nodes, edges }
}

function checkStl(path) {
  const b = readFileSync(path)
  if (b.length <= 84 || b.readUInt32LE(80) <= 12 || b.length !== 84 + 50 * b.readUInt32LE(80)) {
    throw new Error(`Invalid binary STL: ${path}`)
  }
  return { bytes: b.length, triangles: b.readUInt32LE(80), hash: createHash('sha256').update(b).digest('hex') }
}

function checkReport(path, count) {
  const r = JSON.parse(readFileSync(path, 'utf8'))
  if (!['ready', 'check'].includes(r.verdict) || !Array.isArray(r.timing) || r.timing.length !== count ||
      r.timing.some((t) => !Number.isFinite(t.ms)) ||
      r.findings.some((f) => f.level === 'error')) throw new Error(`Invalid or blocked report: ${path} ${JSON.stringify(r)}`)
  return { verdict: r.verdict, nodeMs: r.timing.reduce((sum, t) => sum + t.ms, 0), timing: r.timing }
}

const scratch = mkdtempSync(join(tmpdir(), 'stencil-perf-'))
let server
let browser
try {
  const results = {
    schema: 1, repeats,
    environment: { platform: process.platform, arch: process.arch, osRelease: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), node: process.version },
    cli: [], studio: [],
  }
  for (const [size, resolution] of [['small', 180], ['large', 2000]]) {
    const project = join(scratch, `${size}.json`)
    writeFileSync(project, JSON.stringify({
      version: 2, graph: graph(resolution),
      images: { picture: { name: 'holes.svg', base64: Buffer.from(svg).toString('base64') } },
    }))
    for (const threads of [1, 4]) {
      for (let iteration = 0; iteration < repeats; iteration++) {
        const out = join(scratch, `${size}-${threads}-${iteration}.stl`)
        const report = `${out}.json`
        const start = performance.now()
        execFileSync(binary, ['--project', project, '--threads', String(threads), '-o', out, '--report-file', report], { stdio: 'pipe' })
        const wallMs = performance.now() - start
        results.cli.push({ size, threads, iteration, wallMs, ...checkReport(report, 4), ...checkStl(out) })
      }
      for (let iteration = 0; iteration < repeats; iteration++) {
        const out = join(scratch, `sweep-${size}-${threads}-${iteration}`)
        const start = performance.now()
        execFileSync(binary, ['--project', project, '--threads', String(threads), '--sweep', 'sta.width_mm=90,100,110', '-o', out], { stdio: 'pipe' })
        const wallMs = performance.now() - start
        const rows = readFileSync(join(out, 'summary.csv'), 'utf8').trim().split('\n')
        if (rows.length !== 4 || rows.slice(1).some((r) => r.split(',')[1] !== 'ok')) throw new Error(`Sweep failed: ${rows.join('\n')}`)
        const runs = rows.slice(1).map((row) => {
          const dir = join(out, row.split(',')[0])
          const stls = readdirSync(dir).filter((name) => name.endsWith('.stl'))
          if (stls.length !== 1) throw new Error(`Expected one STL in ${dir}, got ${stls.length}`)
          return { ...checkReport(join(dir, 'report.json'), 4), ...checkStl(join(dir, stls[0])) }
        })
        if (new Set(runs.map((r) => r.hash)).size !== 3) throw new Error('Sweep did not produce three distinct outputs')
        results.cli.push({ size, threads, iteration, sweep: true, wallMs, runs })
      }
    }
  }

  server = await createServer({
    root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{ name: 'benchmark-page', configureServer(s) {
      s.middlewares.use('/__benchmark', (_req, res) => {
        res.setHeader('content-type', 'text/html')
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
        res.end('<!doctype html><title>Graph benchmark</title>')
      })
    } }],
  })
  await server.listen()
  const address = server.httpServer.address()
  const url = `http://127.0.0.1:${address.port}/__benchmark`
  browser = await chromium.launch()
  results.environment.browser = browser.version()
  for (const [size, resolution] of [['small', 180], ['large', 2000]]) {
    for (const fanout of [false, true]) {
      for (const mode of ['single', 'threaded']) {
        for (const split of [false, true]) {
          if (!fanout && split) continue
          for (let iteration = 0; iteration < repeats; iteration++) {
            const context = await browser.newContext()
            if (mode === 'single') await context.route('**/pkg-mt/**', (route) => route.abort())
            const page = await context.newPage()
            try {
              await page.goto(url)
              const sample = await page.evaluate(async ({ g, svg, split, fanout, mode }) => {
                const { api, engineStatus, artifactUrl } = await import('/src/api.ts')
                if (!crossOriginIsolated) throw new Error('Benchmark page must be cross-origin isolated')
                window.__noSplit = !split
                const image = await api.upload(new File([svg], 'holes.svg', { type: 'image/svg+xml' }))
                g.nodes[0].params.image_id = image.id
                const threads = await api.threads()
                if ((mode === 'single' && threads.n !== 1) || (mode === 'threaded' && threads.n < 2)) {
                  throw new Error(`Requested ${mode} engine, got ${JSON.stringify(threads)}`)
                }
                const run = async () => {
                  const states = {}
                  let ticks = 0
                  let maxGapMs = 0
                  let last = performance.now()
                  const timer = setInterval(() => {
                    const now = performance.now()
                    maxGapMs = Math.max(maxGapMs, now - last)
                    last = now
                    ticks++
                  }, 10)
                  const start = performance.now()
                  let r
                  try {
                    r = await api.run(g, undefined, (step) => {
                      if (step.state.state === 'done' || step.state.state === 'error') states[step.node] = step.state
                    })
                  } finally { clearInterval(timer) }
                  const wallMs = performance.now() - start
                  maxGapMs = Math.max(maxGapMs, performance.now() - last)
                  if (r.status !== 'done' || Object.keys(states).length !== g.nodes.length ||
                      Object.values(states).some((s) => s.state !== 'done')) throw new Error(`Failed graph: ${JSON.stringify({ r, states })}`)
                  const outputs = {}
                  for (const n of g.nodes.filter((n) => n.type === 'bridges')) {
                    const state = states[n.id]
                    const info = await api.info(state.key, 'solid')
                    const url = artifactUrl(state.key, 'solid')
                    if (!url || !state.outputs?.solid?.available || info.stats?.watertight !== true || info.stats?.islands_remaining !== 0) {
                      throw new Error(`Invalid output ${n.id}: ${JSON.stringify(info)}`)
                    }
                    const bytes = await (await fetch(url)).arrayBuffer()
                    const view = new DataView(bytes)
                    if (bytes.byteLength <= 84 || view.getUint32(80, true) <= 12 ||
                        info.stats.triangles !== view.getUint32(80, true) || bytes.byteLength !== 84 + 50 * view.getUint32(80, true)) {
                      throw new Error(`Invalid STL ${n.id}`)
                    }
                    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('')
                    outputs[n.id] = { hash, bytes: bytes.byteLength, triangles: view.getUint32(80, true) }
                  }
                  return { wallMs, states, outputs, workers: engineStatus().workers, ticks, maxGapMs }
                }
                const cold = await run()
                const warm = await run()
                if (JSON.stringify(cold.outputs) !== JSON.stringify(warm.outputs)) throw new Error('Warm output differs')
                g.nodes.find((n) => n.id === 'sta').params.width_mm = 120
                const edit = await run()
                if (edit.outputs.bra.hash === warm.outputs.bra.hash) throw new Error('Edit did not change output')
                if (fanout && edit.outputs.brb.hash !== warm.outputs.brb.hash) throw new Error('Edit changed unrelated branch')
                if (!split && (Object.values(warm.states).some((s) => !s.cached) ||
                    !edit.states.src.cached || !edit.states.thr.cached || edit.states.sta.cached || edit.states.bra.cached)) {
                  throw new Error(`Unexpected cache behavior: ${JSON.stringify({ warm: warm.states, edit: edit.states })}`)
                }
                let encoding
                if (!fanout && mode === 'single') {
                  const wasm = await import('/pkg/stencil_wasm.js')
                  await wasm.default()
                  const e = new wasm.Engine()
                  try {
                    const image = JSON.parse(e.add_image(new TextEncoder().encode(svg)))
                    if (image.id !== g.nodes[0].params.image_id) throw new Error('WASM image ID differs')
                    const r = JSON.parse(e.run(JSON.stringify(g), ''))
                    if (r.status !== 'done' || g.nodes.some((n) => r.nodes[n.id]?.state !== 'done')) throw new Error(`Encoding setup failed: ${JSON.stringify(r)}`)
                    encoding = {}
                    for (const [node, out] of [['src', 'image'], ['thr', 'mask'], ['bra', 'solid']]) {
                      const key = r.nodes[node].key
                      const start = performance.now()
                      const mime = e.mime(key, out)
                      const mimeMs = performance.now() - start
                      const startArtifact = performance.now()
                      const bytes = e.artifact(key, out)
                      const artifactMs = performance.now() - startArtifact
                      if (!mime || !bytes.length) throw new Error(`Missing encoded ${node}/${out}`)
                      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('')
                      if (node === 'bra' && (mime !== 'model/stl' || hash !== edit.outputs.bra.hash)) throw new Error('Direct WASM STL differs')
                      encoding[node] = { mime, bytes: bytes.length, mimeMs, artifactMs }
                    }
                  } finally { e.free() }
                }
                return { threads, cold, warm, edit, encoding }
              }, { g: graph(resolution, fanout), svg, split, fanout, mode })
              results.studio.push({ size, fanout, mode, split, iteration, ...sample })
              console.error(`studio ${size} fanout=${fanout} ${mode} split=${split} #${iteration + 1}: ${sample.cold.wallMs.toFixed(1)} ms`)
            } finally { await context.close() }
          }
        }
      }
    }
  }
  for (const size of ['small', 'large']) {
    const singles = results.cli.filter((r) => r.size === size && !r.sweep)
    if (new Set(singles.map((r) => r.hash)).size !== 1) throw new Error(`CLI output differs between runs: ${size}`)
    for (const sweep of results.cli.filter((r) => r.size === size && r.sweep)) {
      if (sweep.runs[1].hash !== singles[0].hash) throw new Error(`Sweep's 100 mm output differs from standalone: ${size}`)
    }
    for (const fanout of [false, true]) {
      const samples = results.studio.filter((r) => r.size === size && r.fanout === fanout)
      if (!fanout && samples.some((r) => r.cold.outputs.bra.hash !== singles[0].hash)) {
        throw new Error(`CLI and studio output differs: ${size}`)
      }
      for (const phase of ['cold', 'edit']) {
        if (new Set(samples.map((r) => JSON.stringify(r[phase].outputs))).size !== 1) {
          throw new Error(`Studio output differs between runs: ${size} fanout=${fanout} ${phase}`)
        }
      }
    }
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser?.close()
  await server?.close()
  rmSync(scratch, { recursive: true, force: true })
}
