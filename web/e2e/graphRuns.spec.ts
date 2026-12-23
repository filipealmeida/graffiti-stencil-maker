import { expect, test } from '@playwright/test'
import type { GraphJson } from '../src/api'
import type { WorkerCommand, WorkerResponse, WorkerStep } from '../src/workerProtocol'
import { engineThreadBudget } from '../src/threadBudget'

interface Outcome { response: WorkerResponse; steps: WorkerStep[] }
declare global {
  interface Window {
    __graphWorkerUrl: string | URL
    __graphHarness: {
      worker: Worker
      call(command: WorkerCommand): Promise<Outcome>
      onStep?: (step: WorkerStep) => void
    }
  }
}

const graph: GraphJson = {
  nodes: [
    { id: 'root', type: 'text', params: { text: 'O', size: 20 } },
    { id: 'middle', type: 'morphology', params: { radius: 1 } },
    { id: 'end', type: 'morphology', params: { radius: 1 } },
    { id: 'branch', type: 'morphology', params: { radius: 2 } },
  ],
  edges: [
    { from: ['root', 'mask'], to: ['middle', 'mask'] },
    { from: ['middle', 'mask'], to: ['end', 'mask'] },
    { from: ['root', 'mask'], to: ['branch', 'mask'] },
  ],
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        window.__graphWorkerUrl = url
      }
    }
  })
  await page.goto('/')
  await page.waitForFunction(() => !!window.__graphWorkerUrl)
  await page.evaluate(() => {
    const worker = new Worker(window.__graphWorkerUrl, { type: 'module' })
    let seq = 0
    const pending = new Map<number, { steps: WorkerStep[]; resolve: (outcome: Outcome) => void }>()
    window.__graphHarness = {
      worker,
      call(command) {
        const id = ++seq
        return new Promise<Outcome>((resolve) => {
          pending.set(id, { steps: [], resolve })
          worker.postMessage({ ...command, id })
        })
      },
    }
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const m = event.data
      const p = pending.get(m.id)
      if (!p) return
      if (m.kind === 'progress') {
        p.steps.push(m.step)
        window.__graphHarness.onStep?.(m.step)
      } else {
        pending.delete(m.id)
        p.resolve({ response: m, steps: p.steps })
      }
    }
  })
})

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.__graphHarness.worker.terminate())
})

test('named helper uses its budget and falls back when the threaded module fails', async ({ page }) => {
  const primary = await page.evaluate(() => window.__graphHarness.call({ op: 'threads' }))
  const helperThreads = async () => page.evaluate(() => new Promise<WorkerResponse>((resolve, reject) => {
    const worker = new Worker(window.__graphWorkerUrl, { type: 'module', name: 'stencil-helper' })
    worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message)) }
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => { worker.terminate(); resolve(event.data) }
    worker.postMessage({ id: 1, op: 'threads' })
  }))
  const helper = await helperThreads()
  expect(primary.response.kind).toBe('result')
  expect(helper.kind).toBe('result')
  if (primary.response.kind !== 'result' || primary.response.op !== 'threads' || helper.kind !== 'result' || helper.op !== 'threads') throw new Error('Missing thread status')
  const cores = await page.evaluate(() => navigator.hardwareConcurrency || 1)
  if (process.env.EXPECT_THREADS && engineThreadBudget(cores, false) >= 2) {
    expect(primary.response.ok.n).toBe(engineThreadBudget(cores, false))
    expect(helper.ok.n).toBe(engineThreadBudget(cores, true))
  } else {
    expect(helper.ok.n).toBeLessThanOrEqual(engineThreadBudget(cores, true))
  }
  await page.route('**/pkg-mt/**', (route) => route.abort())
  const fallback = await helperThreads()
  expect(fallback).toMatchObject({ kind: 'result', op: 'threads', ok: { n: 1 } })
})

test('primary and helper fall back when shared memory is unavailable', async ({ page, browser }) => {
  const context = await browser.newContext()
  try {
    await context.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'document') return route.continue()
      const response = await route.fetch()
      const headers = response.headers()
      delete headers['cross-origin-opener-policy']
      delete headers['cross-origin-embedder-policy']
      await route.fulfill({ response, headers })
    })
    await context.addInitScript(() => {
      const Original = window.Worker
      window.Worker = class extends Original {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options)
          window.__graphWorkerUrl = url
        }
      }
    })
    const other = await context.newPage()
    await other.goto(page.url())
    await other.waitForFunction(() => !!window.__graphWorkerUrl)
    const status = await other.evaluate(async () => {
      const threads = (name: string) => new Promise<WorkerResponse>((resolve, reject) => {
        const worker = new Worker(window.__graphWorkerUrl, { type: 'module', name })
        worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message)) }
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => { worker.terminate(); resolve(event.data) }
        worker.postMessage({ id: 1, op: 'threads' })
      })
      return { isolated: crossOriginIsolated, primary: await threads('stencil-primary'), helper: await threads('stencil-helper') }
    })
    expect(status.isolated).toBe(false)
    for (const response of [status.primary, status.helper]) {
      expect(response).toMatchObject({ kind: 'result', op: 'threads', ok: { n: 1 } })
    }
  } finally { await context.close() }
})

test('worker steps chains and cost-ordered branches with target-only and warm artifact semantics', async ({ page }) => {
  const runs = await page.evaluate(async (graph) => {
    const h = window.__graphHarness
    const command = { op: 'run' as const, graph: JSON.stringify(graph), targets: JSON.stringify(['end']) }
    const target = await h.call(command)
    const coldBranch = await h.call({ ...command, targets: '', costs: { middle: 100, branch: 1 } })
    const warm = await h.call({ ...command, targets: '' })
    const emptyTargets = await h.call({ ...command, targets: '[]' })
    const unknownTarget = await h.call({ ...command, targets: '["absent"]' })
    return { target, coldBranch, warm, emptyTargets, unknownTarget }
  }, graph)
  const done = (r: Outcome) => r.steps.filter((s) => s.state.state === 'done')
  expect(done(runs.target).map((s) => s.node)).toEqual(['root', 'middle', 'end'])
  expect(done(runs.target).every((s) => s.artifacts.length > 0 && s.artifacts.every((a) => a.mime && a.bytes.length > 0))).toBe(true)
  expect(done(runs.coldBranch).map((s) => s.node)).toEqual(['root', 'branch', 'middle', 'end'])
  expect(done(runs.coldBranch).filter((s) => !s.state.cached).map((s) => s.node)).toEqual(['branch'])
  expect(runs.warm.response).toMatchObject({ kind: 'result', ok: { status: 'done' } })
  expect(done(runs.warm)).toHaveLength(4)
  expect(done(runs.warm).every((s) => s.state.cached && s.artifacts.length === 0)).toBe(true)
  expect(done(runs.warm).map((s) => s.n)).toEqual([1, 2, 3, 4])
  expect(done(runs.warm).every((s) => s.total === 4 && s.log.length === 1 && s.log[0].node === s.node)).toBe(true)
  expect(runs.emptyTargets.steps).toEqual([])
  expect(runs.emptyTargets.response).toMatchObject({ kind: 'result', ok: { status: 'done' } })
  expect(runs.unknownTarget.steps).toEqual([])
  expect(runs.unknownTarget.response).toMatchObject({ kind: 'result', ok: { status: 'done' } })
})

test('warm graphs beyond the old limit restore evicted browser blobs without recomputing', async ({ page }) => {
  const runs = await page.evaluate(async () => {
    const graph: GraphJson = {
      nodes: [{ id: 'n0', type: 'text', params: { text: 'O', size: 20 } }], edges: [],
    }
    for (let i = 1; i < 80; i++) {
      graph.nodes.push({ id: `n${i}`, type: 'morphology', params: { radius: 1 } })
      graph.edges.push({ from: [`n${i - 1}`, 'mask'], to: [`n${i}`, 'mask'] })
    }
    const h = window.__graphHarness
    const command = { op: 'run' as const, graph: JSON.stringify(graph), targets: '' }
    const cold = await h.call(command)
    const done = (r: Outcome) => r.steps.filter((s) => s.state.state === 'done')
    const bytes = new Map(done(cold).flatMap((s) => s.artifacts.map((a) =>
      [a.key, JSON.stringify(Array.from(a.bytes))] as const)))
    const warm = await h.call(command)
    const restored = await h.call({
      ...command, knownArtifacts: done(cold).slice(-48).map((s) => s.state.key!),
    })
    const concurrent = await h.call({ ...command, knownArtifacts: null })
    for (const r of [restored, concurrent]) {
      for (const s of done(r)) for (const a of s.artifacts) {
        if (JSON.stringify(Array.from(a.bytes)) !== bytes.get(a.key)) throw new Error('Restored artifact differs')
      }
    }
    const stats = await h.call({ op: 'cachestats' })
    return {
      cold: done(cold).length, warm: done(warm).map((s) => ({ cached: s.state.cached, artifacts: s.artifacts.length })),
      restored: done(restored).map((s) => ({ cached: s.state.cached, artifacts: s.artifacts.length })),
      concurrent: done(concurrent).map((s) => ({ cached: s.state.cached, artifacts: s.artifacts.length })),
      stats: stats.response,
    }
  })
  expect(runs.cold).toBe(80)
  expect(runs.warm).toHaveLength(80)
  expect(runs.warm.every((s) => s.cached && s.artifacts === 0)).toBe(true)
  for (const run of [runs.restored, runs.concurrent]) {
    expect(run).toHaveLength(80)
    expect(run.every((s) => s.cached && s.artifacts === 1)).toBe(true)
  }
  expect(runs.stats).toMatchObject({ kind: 'result', op: 'cachestats', ok: { entries: 80, misses: 80, hits: 240 } })
})

test('cached artifact restoration includes hidden panel metadata and on-demand files', async ({ page }) => {
  const runs = await page.evaluate(async () => {
    const graph: GraphJson = {
      nodes: [
        { id: 'text', type: 'text', params: { text: 'O', size: 20 } },
        { id: 'trace', type: 'trace', params: {} },
        { id: 'cut', type: 'cut_sheet', params: {} },
      ],
      edges: [
        { from: ['text', 'mask'], to: ['trace', 'mask'] },
        { from: ['trace', 'shapes'], to: ['cut', 'shapes'] },
      ],
    }
    const h = window.__graphHarness
    const command = { op: 'run' as const, graph: JSON.stringify(graph), targets: '' }
    const cold = await h.call(command)
    const restored = await h.call({ ...command, knownArtifacts: null })
    const cut = (r: Outcome) => r.steps.find((s) => s.node === 'cut' && s.state.state === 'done')!
    const before = cut(cold), after = cut(restored)
    const metadata = after.artifacts.find((a) => a.out === 'cuts')
    const files = metadata?.info?.cut_files
    if (!Array.isArray(files) || typeof files[0] !== 'string') throw new Error('Cut panel metadata was not restored')
    const part = await h.call({ op: 'part', key: after.state.key!, out: 'cuts', name: files[0] })
    if (part.response.kind !== 'result' || part.response.op !== 'part') throw new Error('On-demand cut file unavailable')
    return {
      cached: after.state.cached,
      before: before.artifacts.map((a) => ({ out: a.out, bytes: Array.from(a.bytes), info: a.info })),
      after: after.artifacts.map((a) => ({ out: a.out, bytes: Array.from(a.bytes), info: a.info })),
      part: part.response.ok.length,
    }
  })
  expect(runs.cached).toBe(true)
  expect(runs.after).toEqual(runs.before)
  expect(runs.after.map((a) => a.out)).toEqual(['sheet', 'cuts'])
  expect(runs.part).toBeGreaterThan(0)
})

test('invalid graphs fail before artifacts; node failures propagate without stopping independent branches', async ({ page }) => {
  const results = await page.evaluate(async (graph) => {
    const call = (g: GraphJson) => window.__graphHarness.call({ op: 'run', graph: JSON.stringify(g), targets: '' })
    const unknown = structuredClone(graph)
    unknown.nodes[3].type = 'unknown'
    const duplicate = structuredClone(graph)
    duplicate.nodes[3].id = 'root'
    const badPort = structuredClone(graph)
    badPort.edges[0].from[1] = 'solid'
    const cycle = structuredClone(graph)
    cycle.edges.push({ from: ['end', 'mask'], to: ['middle', 'mask'] })
    const invalid = []
    for (const g of [unknown, duplicate, badPort, cycle]) invalid.push(await call(g))
    const failed = structuredClone(graph)
    failed.nodes[1] = { id: 'middle', type: 'source', params: { image_id: 'missing' } }
    failed.edges = [
      { from: ['middle', 'image'], to: ['end', 'image'] },
      { from: ['root', 'mask'], to: ['branch', 'mask'] },
    ]
    failed.nodes[2].type = 'threshold'
    return { invalid, failed: await call(failed), recovered: await call(graph) }
  }, graph)
  for (const [i, error] of ['unknown node type', 'duplicate node', 'invalid connection', 'cycle'].entries()) {
    expect(results.invalid[i].response).toMatchObject({ kind: 'result', ok: { status: 'error', error: expect.stringContaining(error) } })
    expect(results.invalid[i].steps).toEqual([])
  }
  const terminal = results.failed.steps.filter((s) => s.state.state !== 'running')
  expect(terminal.find((s) => s.node === 'middle')?.state.state).toBe('error')
  expect(terminal.find((s) => s.node === 'end')?.state.error).toContain('earlier node failed')
  expect(terminal.find((s) => s.node === 'branch')?.state.state).toBe('done')
  expect(results.recovered.steps.filter((s) => s.state.state === 'done')).toHaveLength(4)
})

test('incremental geometry forwards node progress and clears the hook for warm reruns', async ({ page }) => {
  const runs = await page.evaluate(async (root) => {
    const graph: GraphJson = {
      nodes: [root, { id: 'solid', type: 'stencil', params: { width_mm: 50 } }],
      edges: [{ from: [root.id, 'mask'], to: ['solid', 'mask'] }],
    }
    const command = { op: 'run' as const, graph: JSON.stringify(graph), targets: '' }
    return { cold: await window.__graphHarness.call(command), warm: await window.__graphHarness.call(command) }
  }, graph.nodes[0])
  const progress = runs.cold.steps.filter((s) => s.state.progress !== undefined)
  expect(progress.length).toBeGreaterThan(0)
  for (const step of progress) {
    expect(step.node).toBe('solid')
    expect(step.state.state).toBe('running')
    expect(step.state.progress).toBeGreaterThanOrEqual(0)
    expect(step.state.progress).toBeLessThanOrEqual(1)
    expect(step.log.length).toBeGreaterThan(0)
    expect(step.log.every((l) => l.node === 'solid' && l.level === 'debug' && l.type === 'stencil')).toBe(true)
    expect(step.log.at(-1)?.msg).toBe(`↳ ${step.state.message}`)
  }
  expect(progress.at(-1)?.state.message).toBe('write STL')
  expect(runs.cold.steps.at(-1)).toMatchObject({ node: 'solid', state: { state: 'done' }, n: 2, total: 2 })
  expect(runs.warm.steps.filter((s) => s.state.progress !== undefined)).toEqual([])
  expect(runs.warm.steps.filter((s) => s.state.state === 'done').every((s) => s.state.cached)).toBe(true)
})

test('cancellation and supersession release only their own prepared state and retain completed cache', async ({ page }) => {
  const results = await page.evaluate(async (graph) => {
    const h = window.__graphHarness
    for (let i = 0; i < 16; i++) {
      graph.nodes.push({ id: `tail${i}`, type: 'morphology', params: { radius: 1 } })
      graph.edges.push({ from: [i ? `tail${i - 1}` : 'end', 'mask'], to: [`tail${i}`, 'mask'] })
    }
    const command = { op: 'run' as const, graph: JSON.stringify(graph), targets: '' }
    h.onStep = (step) => {
      if (step.state.state !== 'done') return
      h.onStep = undefined
      h.worker.postMessage({ op: 'cancel', id: -1 })
    }
    const cancelled = await h.call(command)
    const afterCancel = await h.call(command)
    let newer: Promise<Outcome> | undefined
    h.onStep = (step) => {
      if (step.state.state !== 'running') return
      h.onStep = undefined
      newer = h.call({ ...command, targets: '["end"]' })
    }
    const superseded = await h.call(command)
    if (!newer) throw new Error('Replacement run did not start')
    return { cancelled, afterCancel, superseded, newer: await newer }
  }, graph)
  expect(results.cancelled.response).toMatchObject({ kind: 'error', error: 'superseded' })
  const completed = results.cancelled.steps.filter((s) => s.state.state === 'done').map((s) => s.node)
  expect(completed[0]).toBe('root')
  expect(completed.length).toBeLessThan(20)
  const resumed = results.afterCancel.steps.filter((s) => s.state.state === 'done')
  expect(resumed).toHaveLength(20)
  expect(resumed.find((s) => s.node === 'root')?.state.cached).toBe(true)
  expect(resumed.filter((s) => s.state.cached).map((s) => s.node)).toEqual(completed)
  expect(results.superseded.response).toMatchObject({ kind: 'error', error: 'superseded' })
  expect(results.newer.response).toMatchObject({ kind: 'result', ok: { status: 'done' } })
  expect(results.newer.steps.filter((s) => s.state.state === 'done').map((s) => s.node)).toEqual(['root', 'middle', 'end'])
})
