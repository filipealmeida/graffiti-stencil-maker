import type { Engine } from '../pkg/stencil_wasm.js'
import { plan, type GEdge, type GNode } from './plan'
import { engineThreadBudget } from './threadBudget'
import { ARTIFACT_KEY_LIMIT } from './workerProtocol'
import { ProgressBatch } from './progressBatch'

import type { Artifact, ArtifactInfo, EngineRunResult, WorkerLog, WorkerRequest, WorkerResponse, WorkerResults, WorkerStep, WorkerSuccess } from './workerProtocol'

// Use the worker overload, not the Window.postMessage overload from the shared DOM compilation.
const send = (message: WorkerResponse, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: WorkerResponse, transfer: Transferable[]): void }).postMessage(message, transfer)
const result = <K extends WorkerRequest['op']>(m: { id: number; op: K }, ok: WorkerResults[K], transfer: Transferable[] = []) =>
  send({ kind: 'result', id: m.id, op: m.op, ok } as WorkerSuccess, transfer)

let engine: Engine | null = null
let threads = 1
let why = 'threaded build not tried'

// The threaded build needs shared memory, which only a cross-origin isolated page may use; otherwise (or if the
// pool cannot start) the single-threaded build runs the same engine.
const ready = (async () => {
  const n = engineThreadBudget(navigator.hardwareConcurrency || 1, self.name === 'stencil-helper')
  if (n < 2) why = 'thread budget is one'
  else if (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') why = 'page is not cross-origin isolated (needs COOP/COEP headers)'
  else {
    try {
      // relative to this worker (dist/assets/), so the site works from any sub-path
      const mtUrl = new URL('../pkg-mt/stencil_wasm.js', self.location.href).href
      const mt = await import(/* @vite-ignore */ mtUrl)
      await mt.default()
      await mt.initThreadPool(n)
      engine = new mt.Engine() as unknown as Engine
      threads = n
      why = 'threaded'
      return
    } catch (err) {
      why = 'threaded build missing or failed to start'
      console.warn(`${new Date().toISOString()} [warn] multi-threaded engine unavailable, using one thread`, err)
    }
  }
  const st = await import('../pkg/stencil_wasm.js')
  await st.default()
  engine = new st.Engine()
})()

function collect(outputs: { key: string; out: string }[]): Artifact[] {
  const e = engine!
  const out: Artifact[] = []
  for (const f of outputs) {
    const artifact = e.encoded_artifact(f.key, f.out)
    const mime = artifact.mime
    const bytes = artifact.into_bytes() as Uint8Array<ArrayBuffer>
    const infoText = e.info(f.key, f.out)
    const info: ArtifactInfo | null = infoText ? JSON.parse(infoText) : null
    const parts: Record<string, Uint8Array<ArrayBuffer>> = {}
    // cut sheet files (info.cut_files) are not extracted here: they are made on demand with the 'part' op
    for (const name of [...Object.keys(info?.files ?? {}), ...(info?.tile_files ?? [])]) parts[name] = e.part(f.key, f.out, name) as Uint8Array<ArrayBuffer>
    if (info?.kind === 'solid') parts.plate = bytes
    out.push({ key: f.key, out: f.out, mime, bytes, info, parts })
  }
  return out
}

let runToken = 0
const turn = () => new Promise<void>((r) => setTimeout(r, 0))
const isPoisoned = (err: unknown) => err instanceof WebAssembly.RuntimeError
  || (err instanceof Error && err.message.includes('recursive use of an object'))

function post(id: number, step: Omit<WorkerStep, 'artifacts'>, artifacts: Artifact[] = []) {
  const transfer = new Set<Transferable>()
  for (const a of artifacts) {
    transfer.add(a.bytes.buffer)
    for (const p of Object.values(a.parts)) transfer.add(p.buffer)
  }
  send({ kind: 'progress', id, step: { ...step, artifacts } }, [...transfer])
}

/**
 * Evaluates one node at a time and gives the message loop a turn in between, so a newer request can take over at the
 * next node boundary. Preparation and ancestor traversal happen once, not once per node.
 */
async function runGraph(m: Extract<WorkerRequest, { op: 'run' }>): Promise<WorkerResults['run']> {
  const e = engine!
  const mine = ++runToken
  const targets: string[] | null = m.targets ? JSON.parse(m.targets) : null
  const known = m.knownArtifacts ? new Set(m.knownArtifacts) : null
  if (targets?.length === 0) return { status: 'done', log: [] }
  let prepared
  try { prepared = e.prepare(m.graph, m.targets) } catch (err) {
    if (isPoisoned(err)) throw err
    return { status: 'error', error: err instanceof Error ? err.message : String(err), log: [] }
  }
  let crashed = false
  try {
    const graph: { nodes: GNode[]; edges: GEdge[] } = JSON.parse(prepared.schedule())
    const nodes = graph.nodes
    const order = plan(nodes, graph.edges, null, m.costs)
    const t0 = Date.now()
    if (!order) throw new Error('Invalid prepared graph schedule')
    const byId = new Map(nodes.map((n) => [n.id, n]))
    let n = 0
    for (const id of order) {
      await turn()
      if (mine !== runToken) throw new Error('superseded')
      const node = byId.get(id)!
      post(m.id, { node: id, state: { state: 'running' }, log: [], n, total: order.length })
      await turn()
      if (mine !== runToken) throw new Error('superseded')
      let last = performance.now()
      const progress = new ProgressBatch<WorkerLog>((label, frac, log) => {
        post(m.id, { node: id, state: { state: 'running', progress: frac, message: label }, log, n, total: order.length })
      })
      e.set_progress((label: string, frac: number) => {
        const now = performance.now()
        const line: WorkerLog = { at: Date.now(), t: (Date.now() - t0) / 1000, level: 'debug', node: id, type: node.type, msg: `↳ ${label}`, ms: Math.round(now - last) }
        last = now
        progress.push(label, frac, line, now)
      })
      let r: EngineRunResult
      // after a panic the module is poisoned and set_progress itself throws; the original error must win
      try { r = JSON.parse(e.step(prepared, id)) } finally {
        try { progress.flush(performance.now()) } finally {
          try { e.set_progress(undefined) } catch { /* poisoned module */ }
        }
      }
      if (r.status === 'error') return { status: 'error', error: r.error, log: [] }
      const state = r.nodes[id]
      const outputs = [...r.fresh ?? []]
      // Browser blobs have an independent lifetime. Re-send a missing cached output
      // without claiming it was freshly computed.
      if (state.cached && state.key && m.knownArtifacts !== undefined && !known?.has(state.key)) {
        for (const out of e.output_names(state.key)) outputs.push({ key: state.key, out })
      }
      post(m.id, { node: id, state, log: r.log ?? [], n: ++n, total: order.length }, collect(outputs))
      if (outputs.length && state.key && known) {
        known.delete(state.key)
        known.add(state.key)
        while (known.size > ARTIFACT_KEY_LIMIT) known.delete(known.values().next().value!)
      }
    }
    return { status: 'done', log: [] }
  } catch (err) {
    crashed = isPoisoned(err)
    throw err
  } finally {
    // A panic may leave this handle borrowed too; the fatal-error path discards the entire worker.
    if (!crashed) prepared.free()
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const m = ev.data
  try {
    await ready
    const e = engine!
    if (m.op === 'types') return result(m, JSON.parse(e.node_types()) as WorkerResults['types'])
    if (m.op === 'has') return result(m, e.has_image(m.imageId))
    if (m.op === 'imageinfo') return result(m, JSON.parse(e.image_info(m.imageId, m.resolution)) as WorkerResults['imageinfo'])
    if (m.op === 'image') return result(m, JSON.parse(e.add_image(new Uint8Array(m.bytes))) as WorkerResults['image'])
    if (m.op === 'model') return result(m, JSON.parse(e.add_model(new Uint8Array(m.bytes), m.format)) as WorkerResults['model'])
    if (m.op === 'modelinfo') return result(m, JSON.parse(e.model_info(m.modelId, m.format)) as WorkerResults['modelinfo'])
    if (m.op === 'modelpreview' || m.op === 'modelrepair') {
      const b = (m.op === 'modelpreview' ? e.model_preview(m.modelId, m.format) : e.repair_model(m.modelId, m.format, m.action, m.tolerance)) as Uint8Array<ArrayBuffer>
      return result(m, b, [b.buffer])
    }
    if (m.op === 'font') { e.add_font(m.name, new Uint8Array(m.bytes)); return result(m, true) }
    if (m.op === 'hasfont') return result(m, e.has_font(m.name))
    if (m.op === 'part') {
      const b = e.part(m.key, m.out, m.name) as Uint8Array<ArrayBuffer>
      return result(m, b, [b.buffer])
    }
    if (m.op === 'dxf') {
      const b = e.dxf(m.key, m.out) as Uint8Array<ArrayBuffer>
      return result(m, b, [b.buffer])
    }
    if (m.op === 'cancel') { runToken++; return }
    if (m.op === 'threads') return result(m, { n: threads, why, version: e.version() })
    if (m.op === 'cachestats') return result(m, JSON.parse(e.cache_stats()) as WorkerResults['cachestats'])
    result(m, await runGraph(m))
  } catch (err) {
    // a Rust panic surfaces as a WebAssembly.RuntimeError and leaves the module unusable; any call made on
    // the poisoned module afterwards throws wasm-bindgen's "recursive use of an object" borrow error instead
    const poisoned = isPoisoned(err)
    if (poisoned) {
      let reason = ''
      try { reason = engine?.last_panic() ?? '' } catch { /* the module is already dead */ }
      const detail = reason || (err instanceof Error ? err.message : String(err))
      return send({ kind: 'error', id: m.id, fatal: true, error: 'The engine crashed (' + detail + '). It was restarted; run again.' })
    }
    send({ kind: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) })
  }
}
