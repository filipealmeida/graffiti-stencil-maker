import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import init, { Engine } from '../pkg/stencil_wasm.js'
import type { WorkerResponse } from '../src/workerProtocol'

const graph = {
  nodes: [
    { id: 'text', type: 'text', params: { text: 'AO' } },
    { id: 'trace', type: 'trace', params: {} },
    { id: 'raster', type: 'tile_layout', params: { width_mm: 120, max_x: 70, max_y: 70 } },
    { id: 'vector', type: 'tile_layout', params: { width_mm: 120, max_x: 70, max_y: 70 } },
    { id: 'stencil', type: 'stencil', params: { width_mm: 100 } },
    { id: 'bridges', type: 'bridges', params: {} },
    { id: 'hardware', type: 'hardware', params: { segments: 24 } },
  ],
  edges: [
    { from: ['text', 'mask'], to: ['trace', 'mask'] },
    { from: ['text', 'mask'], to: ['raster', 'mask'] },
    { from: ['trace', 'shapes'], to: ['vector', 'shapes'] },
    { from: ['text', 'mask'], to: ['stencil', 'mask'] },
    { from: ['stencil', 'solid'], to: ['bridges', 'body'] },
  ],
}
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect width="100" height="80" fill="white"/><circle cx="50" cy="40" r="20"/></svg>')
function graphWithImage(engine: Engine) {
  const { id } = JSON.parse(engine.add_image(svg))
  return { id, graph: { ...graph, nodes: [...graph.nodes, { id: 'image', type: 'source', params: { image_id: id, resolution: 120 } }] } }
}

test('combined WASM encoding preserves the legacy MIME, bytes, parts and missing-artifact error', async () => {
  await init({ module_or_path: readFileSync(new URL('../pkg/stencil_wasm_bg.wasm', import.meta.url)) })
  const engine = new Engine()
  try {
    const { graph } = graphWithImage(engine)
    const run = JSON.parse(engine.run(JSON.stringify(graph), ''))
    for (const node of graph.nodes) expect(run.nodes[node.id], node.id).toMatchObject({ state: 'done' })
    for (const [node, out, mime] of [
      ['text', 'mask', 'image/png'],
      ['image', 'image', 'image/png'],
      ['trace', 'shapes', 'image/svg+xml'],
      ['raster', 'tiles', 'image/png'],
      ['vector', 'tiles', 'image/svg+xml'],
      ['stencil', 'solid', 'model/stl'],
      ['bridges', 'parts', 'model/stl'],
      ['hardware', 'parts', 'application/zip'],
    ]) {
      const key = run.nodes[node].key
      const encoded = engine.encoded_artifact(key, out)
      expect(encoded.mime).toBe(mime)
      expect(engine.mime(key, out)).toBe(mime)
      const bytes = encoded.into_bytes()
      const legacy = engine.artifact(key, out)
      if (mime === 'application/zip') {
        const files = unzipSync(bytes)
        expect(files).toEqual(unzipSync(legacy))
        expect(Object.keys(files).length).toBeGreaterThan(1)
        for (const [name, data] of Object.entries(files)) expect(data).toEqual(engine.part(key, out, name))
      } else {
        expect(bytes).toEqual(legacy)
        expect(bytes.length).toBeGreaterThan(0)
      }
      if (node === 'bridges') {
        const info = JSON.parse(engine.info(key, out))
        const [name] = Object.keys(info.files)
        expect(engine.part(key, out, name)).toEqual(bytes)
      }
      if (node === 'raster' || node === 'vector') {
        const info = JSON.parse(engine.info(key, out))
        expect(info.tile_files.length).toBeGreaterThan(0)
        expect(engine.part(key, out, info.tile_files[0]).length).toBeGreaterThan(0)
      }
    }
    expect(engine.mime('missing', 'missing')).toBe('')
    expect(() => engine.artifact('missing', 'missing')).toThrow('artifact not found')
    expect(() => engine.encoded_artifact('missing', 'missing')).toThrow('artifact not found')
  } finally {
    engine.free()
  }
})

test('byte-budget eviction is an explicit WASM miss and recomputes identical artifacts', async () => {
  await init({ module_or_path: readFileSync(new URL('../pkg/stencil_wasm_bg.wasm', import.meta.url)) })
  const engine = new Engine()
  try {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048"><circle cx="1024" cy="1024" r="700"/></svg>')
    const { id } = JSON.parse(engine.add_image(svg))
    const graph = { nodes: [{ id: 's', type: 'source', params: { image_id: id, resolution: 1976 } }], edges: [] }
    const run = () => JSON.parse(engine.run(JSON.stringify(graph), ''))
    const first = run()
    const key = first.nodes.s.key
    const expected = engine.artifact(key, 'image')
    for (let resolution = 1977; resolution < 2000; resolution++) {
      graph.nodes[0].params.resolution = resolution
      expect(run().nodes.s.cached).toBe(false)
    }
    const stats = JSON.parse(engine.cache_stats())
    expect(stats.evictions).toBeGreaterThan(0)
    expect(stats.estimated_bytes).toBeLessThanOrEqual(stats.budget_bytes)
    expect(engine.info(key, 'image')).toBe('')
    expect(() => engine.output_names(key)).toThrow('artifact not found')
    expect(() => engine.encoded_artifact(key, 'image')).toThrow('artifact not found')
    expect(() => engine.part(key, 'image', 'missing')).toThrow('part not found')
    graph.nodes[0].params.resolution = 1976
    const recomputed = run()
    expect(recomputed.nodes.s).toMatchObject({ key, cached: false, outputs: { image: { available: true } } })
    expect(recomputed.fresh).toHaveLength(1)
    expect(engine.artifact(key, 'image')).toEqual(expected)
    expect(run().fresh).toEqual([])
  } finally { engine.free() }
})

test('worker collection retains preview and download bytes and parts', async ({ page }) => {
  await init({ module_or_path: readFileSync(new URL('../pkg/stencil_wasm_bg.wasm', import.meta.url)) })
  const engine = new Engine()
  try {
    const { graph, id } = graphWithImage(engine)
    const run = JSON.parse(engine.run(JSON.stringify(graph), ''))
    await page.route('**/pkg-mt/**', (route) => route.abort())
    await page.addInitScript(() => {
      const state = window as unknown as { __artifacts: Record<string, unknown> }
      state.__artifacts = {}
      const WorkerClass = window.Worker
      window.Worker = class extends WorkerClass {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args)
          this.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
            if (event.data.kind !== 'progress') return
            for (const artifact of event.data.step.artifacts) {
              state.__artifacts[`${event.data.step.node}/${artifact.out}`] = artifact
            }
          })
        }
      }
    })
    await page.goto('/')
    await page.locator('#open-project').setInputFiles({
      name: 'artifacts.stencil.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        version: 2,
        graph: {
          nodes: graph.nodes.map((n, i) => ({ id: n.id, type: 'studio', position: { x: i * 250, y: 0 }, data: { type: n.type, params: n.params } })),
          edges: graph.edges.map((e, i) => ({ id: `e${i}`, source: e.from[0], sourceHandle: e.from[1], target: e.to[0], targetHandle: e.to[1] })),
        },
        images: { [id]: { name: 'image.svg', base64: svg.toString('base64') } }, models: {},
      })),
    })
    await page.waitForFunction(() => {
      const artifacts = (window as unknown as { __artifacts: Record<string, unknown> }).__artifacts
      return ['image/image', 'text/mask', 'trace/shapes', 'raster/tiles', 'vector/tiles', 'stencil/solid', 'bridges/parts', 'hardware/parts']
        .every((key) => key in artifacts)
    }, null, { timeout: 60_000 })
    const actual = await page.evaluate(async () => {
      const artifacts = (window as unknown as { __artifacts: Record<string, import('../src/workerProtocol').Artifact> }).__artifacts
      const hash = async (data: Uint8Array<ArrayBuffer>) =>
        [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((n) => n.toString(16).padStart(2, '0')).join('')
      return Object.fromEntries(await Promise.all(Object.entries(artifacts).map(async ([key, a]) => [
        key, { mime: a.mime, hash: await hash(a.bytes), zip: a.mime === 'application/zip' ? Array.from(a.bytes) : null, parts: Object.fromEntries(await Promise.all(
          Object.entries(a.parts).map(async ([name, data]) => [name, await hash(data)]),
        )) },
      ])))
    })
    const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    for (const [node, out] of [
      ['image', 'image'], ['text', 'mask'], ['trace', 'shapes'], ['raster', 'tiles'], ['vector', 'tiles'],
      ['stencil', 'solid'], ['bridges', 'parts'], ['hardware', 'parts'],
    ]) {
      const key = run.nodes[node].key
      const artifact = actual[`${node}/${out}`]
      const mime = engine.mime(key, out)
      expect(artifact.mime).toBe(mime)
      if (mime !== 'application/zip') expect(artifact.hash).toBe(hash(engine.artifact(key, out)))
      const info = JSON.parse(engine.info(key, out))
      const names = [...Object.keys(info.files ?? {}), ...(info.tile_files ?? [])]
      if (info.kind === 'solid') names.push('plate')
      if (mime !== 'application/zip') {
        for (const name of names) expect(artifact.parts[name], `${node}/${name}`).toBe(hash(engine.part(key, out, name)))
      }
      if (mime === 'application/zip') {
        expect(Object.keys(artifact.parts).length).toBeGreaterThan(1)
        const files = unzipSync(new Uint8Array(artifact.zip!))
        expect(Object.keys(files).sort()).toEqual(names.sort())
        for (const [name, bytes] of Object.entries(files)) expect(artifact.parts[name]).toBe(hash(bytes))
      }
    }
  } finally {
    engine.free()
  }
})
