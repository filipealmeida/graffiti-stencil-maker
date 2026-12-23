import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import init, { Engine } from '../pkg/stencil_wasm.js'
import type { GraphJson, NodeStep, StoredImage } from '../src/api'
import { plan } from '../src/plan'
import type { WorkerRequest } from '../src/workerProtocol'

declare global {
  interface Window {
    __assetProbe: { uploads: string[]; done: string[] }
  }
}

test('studio reload and later projects restore referenced images and models without replaying the library', async ({ page }) => {
  await init({ module_or_path: readFileSync(new URL('../pkg/stencil_wasm_bg.wasm', import.meta.url)) })
  const engine = new Engine()
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="10"/></svg>')
  const spare = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="20" height="20"/></svg>')
  const model = Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n')
  const spareId = JSON.parse(engine.add_image(spare)).id as string
  engine.free()
  await page.addInitScript(() => {
    window.__assetProbe = { uploads: [], done: [] }
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args)
        this.addEventListener('message', (event) => {
          if (event.data.kind === 'progress' && event.data.step.state.state === 'done') window.__assetProbe.done.push(event.data.step.node)
        })
      }
      postMessage(message: WorkerRequest, transfer: Transferable[] = []) {
        if (['image', 'model', 'font'].includes(message.op)) window.__assetProbe.uploads.push(message.op)
        super.postMessage(message, transfer)
      }
    }
  })
  const node = (id: string, type: string, params: Record<string, unknown>, x = 0) => ({
    id, type: 'studio', position: { x, y: 0 }, data: { type, params },
  })
  await page.goto('/')
  await page.locator('#open-project').setInputFiles({
    name: 'assets.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 2, graph: { nodes: [
        node('image', 'source', { image_id: 'old-image', resolution: 32 }),
        node('model', 'mesh_import', { model_id: 'old-model', format: 'obj' }, 320),
      ], edges: [] },
      images: {
        'old-image': { name: 'image.svg', base64: image.toString('base64') },
        spare: { name: 'spare.svg', base64: spare.toString('base64') },
      },
      models: { 'old-model': { name: 'model.obj', format: 'obj', base64: model.toString('base64') } },
    })),
  })
  await expect.poll(() => page.evaluate(() => window.__assetProbe.done.includes('image') && window.__assetProbe.done.includes('model'))).toBe(true)
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const r = indexedDB.open('stencil-studio', 1)
    r.onerror = () => reject(r.error)
    r.onsuccess = () => {
      const tx = r.result.transaction('images', 'readwrite')
      tx.objectStore('images').put({ name: 'broken-unrelated.svg', bytes: new ArrayBuffer(16) }, 'broken-unrelated')
      tx.oncomplete = () => { r.result.close(); resolve() }
      tx.onerror = () => reject(tx.error)
    }
  }))
  await page.reload()
  await expect.poll(() => page.evaluate(() => window.__assetProbe.done.includes('image') && window.__assetProbe.done.includes('model'))).toBe(true)
  expect(await page.evaluate(() => window.__assetProbe.uploads.sort())).toEqual(['image', 'model'])
  await page.locator('#open-project').setInputFiles({
    name: 'later.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 2, graph: { nodes: [node('later', 'source', { image_id: spareId, resolution: 40 })], edges: [] } })),
  })
  await expect.poll(() => page.evaluate(() => window.__assetProbe.done.includes('later'))).toBe(true)
  expect(await page.evaluate(() => window.__assetProbe.uploads)).toEqual(['image', 'model', 'image'])
})

test('missing sources and system fonts are explicit studio errors', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [] }))
  await page.goto('/')
  for (const [type, params, error] of [
    ['source', { image_id: 'absent-image' }, "image 'absent-image' is no longer stored"],
    ['mesh_import', { model_id: 'absent-model', format: 'obj' }, "model 'absent-model' is no longer stored"],
    ['text', { text: 'O', system_font: 'Absent-Font' }, "font 'Absent-Font' is not installed"],
  ] as const) {
    await page.locator('#open-project').setInputFiles({
      name: `${type}.stencil.json`, mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ version: 2, graph: {
        nodes: [{ id: type, type: 'studio', position: { x: 0, y: 0 }, data: { type, params } }], edges: [],
      } })),
    })
    await expect(page.getByText(error, { exact: false }).first()).toBeVisible()
  }
})

test('assets follow graph targets and engine lifetimes, not the stored collection', async () => {
  // The API owns workers for the lifetime of its module; isolate this fake-worker session.
  const moduleUrl = new URL('../src/api.ts', import.meta.url)
  moduleUrl.searchParams.set('test', 'asset-restore')
  const { api }: typeof import('../src/api') = await import(moduleUrl.href)
  const saved = new Map(['window', 'Worker', 'indexedDB'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const bytes = (s: string) => new TextEncoder().encode(s).buffer
  const stored = new Map<string, StoredImage>()
  for (let i = 0; i < 100; i++) stored.set(`unused-${i}`, { name: `${i}.svg`, bytes: bytes(`unused-${i}`) })
  for (const id of ['first', 'later', 'shared', 'replacement']) stored.set(id, { name: `${id}.svg`, bytes: bytes(id) })
  stored.set('mesh', { name: 'mesh.obj', modelFormat: 'obj', bytes: bytes('mesh') })
  const reads: string[] = []
  const workers: FakeWorker[] = []
  const fontReads: string[] = []
  const messages: { worker: number; message: WorkerRequest; transferred: number }[] = []
  let hold = false
  let crash = false
  let storageFailure = false
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    terminated = false
    images = new Set<string>()
    fonts = new Set<string>()
    index = workers.length
    constructor() { workers.push(this) }
    terminate() { this.terminated = true }
    send(data: unknown) { if (!this.terminated) this.onmessage?.(new MessageEvent('message', { data })) }
    postMessage(command: WorkerRequest, transfer: Transferable[] = []) {
      const m = structuredClone(command, { transfer })
      messages.push({ worker: this.index, message: m, transferred: transfer.length })
      queueMicrotask(() => {
        if (this.terminated || m.op === 'cancel') return
        const result = (ok: unknown) => this.send({ kind: 'result', id: m.id, op: m.op, ok })
        if (m.op === 'image' || m.op === 'model') {
          const id = new TextDecoder().decode(m.bytes)
          this.images.add(id)
          return result(m.op === 'image' ? { id, width: 32, height: 32 } : { id })
        }
        if (m.op === 'font') { this.fonts.add(m.name); return result(true) }
        if (m.op === 'types') return result([])
        if (m.op !== 'run') return result({})
        if (crash) {
          crash = false
          return this.send({ kind: 'error', id: m.id, fatal: true, error: 'test crash' })
        }
        const graph: GraphJson = JSON.parse(m.graph)
        const order = plan(graph.nodes, graph.edges, m.targets ? JSON.parse(m.targets) : null)!
        for (const id of order) {
          const node = graph.nodes.find((n) => n.id === id)!
          const asset = node.params.image_id ?? node.params.model_id
          if (asset && !this.images.has(String(asset))) throw new Error(`Worker ${this.index} lacks ${asset}`)
          if (node.params.system_font && !this.fonts.has(String(node.params.system_font))) throw new Error('Font not restored')
          this.send({ kind: 'progress', id: m.id, step: { node: id, state: { state: 'running' }, n: 0, total: order.length, log: [], artifacts: [] } })
          if (hold || this.terminated) return
          this.send({ kind: 'progress', id: m.id, step: { node: id, state: { state: 'done', ms: 600 }, n: 1, total: order.length, log: [], artifacts: [] } })
        }
        result({ status: 'done', log: [] })
      })
    }
  }
  const request = <T,>(result: T) => {
    const r = { result, onsuccess: null as (() => void) | null }
    queueMicrotask(() => r.onsuccess?.())
    return r
  }
  const graph = (image: string, font = 'Active'): GraphJson => ({
    nodes: [
      { id: 'source', type: 'ai_image', params: { image_id: image } },
      { id: 'mask', type: 'threshold', params: {} },
      { id: 'model', type: 'mesh_import', params: { model_id: 'mesh', format: 'obj' } },
      { id: 'text', type: 'text', params: { system_font: font } },
      { id: 'dormant', type: 'source', params: { image_id: 'missing-dormant' } },
    ],
    edges: [{ from: ['source', 'image'], to: ['mask', 'image'] }],
  })
  const run = (g: GraphJson, targets = ['mask', 'model', 'text'], onStep: (s: NodeStep) => void = () => {}) => api.run(g, targets, onStep)
  try {
    const win = { __noSplit: true, queryLocalFonts: async () => ['Active', 'Unused'].map((name) => ({
      postscriptName: name, fullName: name, family: name, style: 'Regular',
      blob: async () => { fontReads.push(name); return new Blob([bytes(name)]) },
    })) }
    Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker })
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
      open: () => request({
        close() {},
        transaction: () => {
          const tx = {
            oncomplete: null as (() => void) | null, onerror: null as (() => void) | null,
            error: new Error('Storage unavailable'),
            objectStore: () => ({
              get: (id: string) => {
                reads.push(id)
                queueMicrotask(() => storageFailure ? tx.onerror?.() : tx.oncomplete?.())
                return { result: structuredClone(stored.get(id)) }
              },
              put: (value: StoredImage, id: string) => {
                stored.set(id, structuredClone(value))
                queueMicrotask(() => tx.oncomplete?.())
                return { result: id }
              },
              getAllKeys: () => { throw new Error('Must not enumerate the stored collection') },
            }),
          }
          return tx
        },
      }),
    } })
    await api.nodeTypes()
    expect(reads).toEqual([])
    expect(workers).toHaveLength(1)
    await run(graph('missing'), [])
    expect(reads).toEqual([])

    await run(graph('first'))
    expect(reads).toEqual(['first', 'mesh'])
    expect(fontReads).toEqual(['Active'])
    const firstLoads = messages.filter((m) => ['image', 'model', 'font'].includes(m.message.op))
    expect(firstLoads).toHaveLength(3)
    expect(firstLoads.every((m) => m.transferred === 1)).toBe(true)
    await run(graph('first'))
    expect(reads).toEqual(['first', 'mesh'])
    await run(graph('later'))
    expect(reads).toEqual(['first', 'mesh', 'later'])
    expect(await api.storedImage('unused-99')).toBeDefined()
    expect(stored.get('first')!.bytes.byteLength).toBeGreaterThan(0)

    await Promise.all([api.imageInfo('shared', 32), api.imageInfo('shared', 64)])
    expect(reads.filter((id) => id === 'shared')).toHaveLength(1)
    await Promise.all([api.modelInfo('mesh', 'obj'), api.modelPreview('mesh', 'obj')])
    await api.useFont('Unused')
    win.__noSplit = false
    await run(graph('later'))
    expect(workers).toHaveLength(2)
    expect(workers[1].images.has('missing-dormant')).toBe(false)
    expect(workers[1].fonts.has('Unused')).toBe(false)
    expect([...workers[1].images].every((id) => ['later', 'mesh'].includes(id))).toBe(true)
    const helperLoads = messages.filter((m) => m.worker === 1 && ['image', 'model', 'font'].includes(m.message.op)).length
    await run(graph('later'))
    expect(messages.filter((m) => m.worker === 1 && ['image', 'model', 'font'].includes(m.message.op))).toHaveLength(helperLoads)
    await api.upload(new File([bytes('uploaded')], 'uploaded.svg'))
    await api.uploadModel(new File([bytes('uploaded-mesh')], 'uploaded.obj'))
    expect(workers[1].images.has('uploaded')).toBe(false)
    expect(workers[1].images.has('uploaded-mesh')).toBe(false)
    const imported = await api.importProject({
      version: 2, graph: { nodes: [
        { id: 'i', type: 'studio', position: { x: 0, y: 0 }, data: { type: 'source', params: { image_id: 'old-image' } } },
        { id: 'm', type: 'studio', position: { x: 320, y: 0 }, data: { type: 'mesh_import', params: { model_id: 'old-model', format: 'obj' } } },
      ], edges: [] },
      images: { 'old-image': { name: 'import.svg', base64: btoa('imported') } },
      models: { 'old-model': { name: 'import.obj', format: 'obj', base64: btoa('imported-mesh') } },
    })
    expect(imported.nodes.map((n) => n.data.params)).toEqual([{ image_id: 'imported' }, { model_id: 'imported-mesh', format: 'obj' }])
    expect(workers[1].images.has('imported')).toBe(false)
    expect(await api.exportProject(imported)).toMatchObject({ images: { imported: { base64: btoa('imported') } }, models: { 'imported-mesh': { base64: btoa('imported-mesh') } } })

    const shared: GraphJson = {
      nodes: [
        { id: 'common', type: 'source', params: { image_id: 'uploaded' } },
        { id: 'left', type: 'threshold', params: {} },
        { id: 'right', type: 'threshold', params: {} },
      ],
      edges: [
        { from: ['common', 'image'], to: ['left', 'image'] },
        { from: ['common', 'image'], to: ['right', 'image'] },
      ],
    }
    win.__noSplit = true
    await api.run(shared, undefined, () => {})
    win.__noSplit = false
    await api.run(shared, undefined, () => {})
    expect(workers[1].images.has('uploaded')).toBe(true)
    shared.nodes[0].params.image_id = 'first'
    await api.run(shared, undefined, () => {})
    expect(workers[1].images.has('first')).toBe(true)

    win.__noSplit = true
    hold = true
    const stopped = run(graph('first'), undefined, (s) => { if (s.state.state === 'running') api.stop() })
    await expect(stopped).rejects.toThrow('superseded')
    expect(workers[0].terminated).toBe(true)
    expect(workers).toHaveLength(3)
    expect(workers[2].images.size).toBe(0)
    hold = false
    await run(graph('first'))
    expect([...workers[2].images].sort()).toEqual(['first', 'mesh'])
    expect([...workers[2].fonts]).toEqual(['Active'])
    expect(fontReads).toEqual(['Active', 'Unused'])
    crash = true
    await expect(run(graph('first'))).rejects.toThrow('test crash')
    expect(workers[2].terminated).toBe(true)
    expect(workers[3].images.size).toBe(0)
    await run(graph('replacement'))
    expect([...workers[3].images].sort()).toEqual(['mesh', 'replacement'])

    await expect(run(graph('missing'))).rejects.toThrow("image 'missing' is no longer stored")
    stored.set('missing', { name: 'missing.svg', bytes: bytes('missing') })
    await run(graph('missing'))
    await expect(run(graph('missing', 'Not installed'))).rejects.toThrow("font 'Not installed' is not installed")
    await expect(api.modelInfo('absent-model', 'obj')).rejects.toThrow("model 'absent-model' is no longer stored")
    stored.set('corrupt', { name: 'corrupt.svg', bytes: bytes('different-id') })
    await expect(api.imageInfo('corrupt', 32)).rejects.toThrow('does not match its contents')
    await expect(api.imageInfo('mesh', 32)).rejects.toThrow('is not an image')
    storageFailure = true
    await expect(api.imageInfo('unused-0', 32)).rejects.toThrow('Storage unavailable')
    storageFailure = false
    await api.imageInfo('unused-0', 32)

    // A newer graph/cancel during IDB restoration must not dispatch the obsolete run.
    const start = messages.length
    const stale = run(graph('unused-1'))
    const latest = run(graph('unused-2'))
    await expect(stale).rejects.toThrow('superseded')
    await latest
    const runs = messages.slice(start).filter((m) => m.message.op === 'run')
    expect(runs).toHaveLength(1)
    expect(runs[0].message).toMatchObject({ graph: expect.stringContaining('unused-2') })
    const cancelled = run(graph('unused-3'))
    api.stop()
    await expect(cancelled).rejects.toThrow('superseded')
  } finally {
    workers.forEach((worker) => worker.terminate())
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
