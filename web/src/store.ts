import { migrateProject } from './migrate'
import { randomName } from './names'
import { create } from 'zustand'
import {
  addEdge, applyEdgeChanges, applyNodeChanges,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange,
} from '@xyflow/react'
import { api, type GraphJson, type LogLine, type NodeRun, type NodeType } from './api'
import { nodeFindings } from './badges'
import { rememberedAiParams } from './aiImage'
import { nodeStarts } from './eta'
import { visibleInputs } from './ports'

export interface StudioData extends Record<string, unknown> {
  type: string
  params: Record<string, unknown>
  title?: string
}
export type StudioNode = Node<StudioData, 'studio'>
export interface TemplateInput { nodeId: string; output: string }

export const STORE_KEY = 'studio.graph.v1'
/** Left edge and width of the column new nodes of a stage are placed in. */
const COLUMNS = { trace: { x: 0, w: 1150 }, stencil: { x: 1180, w: 530 }, post: { x: 1740, w: 400 } }
export function stageColumn(stage: 'trace' | 'stencil' | 'post') { return COLUMNS[stage] }
export const WORLD_END = 2140
const NODE_W = 300
/** First spot at or below/right of `want` inside the column that overlaps no existing node. */
export function freeSpot(nodes: StudioNode[], span: { x: number; w: number }, want: { x: number; y: number }, type: NodeType) {
  const { types, edges } = useStudio.getState()
  // Match graph.css before React Flow has measured a newly created card.
  const height = (t: NodeType, linked: (string | null)[] = []) => 127 + 44 * Math.max(visibleInputs(t.inputs, linked).length, t.outputs.length)
  const nodeHeight = height(type)
  const box = (n: StudioNode) => ({
    x: n.position.x, y: n.position.y, w: n.measured?.width ?? NODE_W,
    h: n.measured?.height ?? (types[n.data.type] ? height(types[n.data.type], edges.filter((e) => e.target === n.id).map((e) => e.targetHandle ?? null)) : nodeHeight),
  })
  const boxes = nodes.map(box)
  const hits = (x: number, y: number) => boxes.some((b) => x < b.x + b.w + 16 && b.x < x + NODE_W + 16 && y < b.y + b.h + 16 && b.y < y + nodeHeight + 16)
  const x0 = Math.min(Math.max(want.x, span.x + 10), Math.max(span.x + 10, span.x + span.w - NODE_W))
  const columns = Math.max(1, Math.floor((span.x + span.w - x0) / (NODE_W + 24)))
  for (let row = 0; row < 60; row++) {
    for (let col = 0; col < columns; col++) {
      const x = x0 + col * (NODE_W + 24)
      const y = want.y + row * 40
      if (!hits(x, y)) return { x, y }
    }
  }
  return want
}
let counter = 0
const USAGE_KEY = 'stencil-usage'
/** How often each node type was added on this browser, kept to sort the "+ All" menu by popularity. */
function loadUsage(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}') } catch { return {} }
}

let clip: { nodes: StudioNode[]; edges: Edge[] } | null = null
let pasteCount = 0
const uid = (t: string) => `${t}-${Date.now().toString(36)}${(counter++).toString(36)}`

export interface Toast { id: number; text: string; level: 'info' | 'error'; undo?: () => void }
let toastId = 1

interface State {
  types: Record<string, NodeType>
  nodes: StudioNode[]
  edges: Edge[]
  runs: Record<string, NodeRun>
  selected: string | null
  showHelp: boolean
  /** Project file name (no extension), the base of every download. */
  pname: string
  setPname: (n: string) => void
  /** Time of the last save to a file; the project counts as unsaved while it differs from the graph. */
  savedSig: string | null
  savedAt: string | null
  markSaved: () => void
  toasts: Toast[]
  toast: (text: string, opts?: { undo?: () => void; level?: 'info' | 'error' }) => void
  dismissToast: (id: number) => void
  setShowHelp: (on: boolean) => void
  busy: boolean
  /** The last run was stopped by the user: nodes that had not finished stay as they were until the next run. */
  stopped: boolean
  error: string | null
  logs: (LogLine & { id: number })[]
  consoleOpen: boolean
  bench: string | null
  progress: { done: number; total: number }
  /** The results on screen come from a quick coarse pass, made while a slider is being dragged. */
  draft: boolean
  addLogs: (l: LogLine[]) => void
  clearLogs: () => void
  setConsole: (o: boolean) => void
  openBench: (id: string | null) => void
  setTypes: (t: NodeType[]) => void
  onNodesChange: (c: NodeChange<StudioNode>[]) => void
  onEdgesChange: (c: EdgeChange[]) => void
  connect: (c: Connection) => void
  /** Splits an edge and routes it through a node: source -> node input, node output -> target. */
  insertOnEdge: (nodeId: string, edgeId: string, input: string, output: string) => void
  select: (id: string | null) => void
  usage: Record<string, number>
  perfOpen: boolean
  /** The port a new link is being dragged from, so compatible ports can light up. */
  dragFrom: { node: string; port: string; dir: 'in' | 'out' } | null
  setPerf: (o: boolean) => void
  reportOpen: boolean
  /** Bumped whenever the undo history changes, so a list of it can redraw. */
  hv: number
  setReport: (o: boolean) => void
  addNode: (type: string, params?: Record<string, unknown>, pos?: { x: number; y: number }, title?: string) => string
  setParam: (id: string, name: string, value: unknown) => void
  removeNode: (id: string) => void
  copy: () => boolean
  paste: () => void
  duplicate: (id?: string) => void
  removeEdge: (id: string) => void
  load: (nodes: StudioNode[], edges: Edge[]) => void
  starter: (imageId: string, title: string, input?: TemplateInput) => void
  colourStarter: (imageId: string, title: string, input?: TemplateInput) => void
  vectorStarter: (imageId: string, title: string, input?: TemplateInput) => void
  collageStarter: (imageId: string, title: string, input?: TemplateInput) => void
  colourSetStarter: (imageId: string, title: string, input?: TemplateInput) => void
  tiledStarter: (imageId: string, title: string, input?: TemplateInput) => void
  tilesFirstStarter: (imageId: string, title: string, input?: TemplateInput) => void
  cutSheetStarter: (imageId: string, title: string, input?: TemplateInput) => void
  graph: () => GraphJson
  setRuns: (r: Record<string, NodeRun>, busy: boolean, error?: string | null) => void
  canUndo: boolean
  canRedo: boolean
}

/** Printer fit of the bolt and nut: one value for the whole project, so parts from different nodes still mate. */
export const SHARED_FIT = ['nut_clearance', 'tip_taper', 'tip_pitches']

export const useStudio = create<State>((set, get) => ({
  canUndo: false, canRedo: false,
  types: {}, nodes: [], edges: [], runs: {}, selected: null,
  showHelp: localStorage.getItem('studio.showHelp') === '1',
  pname: localStorage.getItem('studio.pname') || randomName(),
  setPname: (n) => { try { localStorage.setItem('studio.pname', n) } catch { /* a convenience only */ } set({ pname: n }); logAction(`Project name: ${n}`) },
  savedSig: null,
  savedAt: null,
  markSaved: () => set({ savedSig: signature(get()), savedAt: new Date().toTimeString().slice(0, 5) }),
  toasts: [],
  toast: (text, opts = {}) => {
    const id = toastId++
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, level: opts.level ?? 'info', undo: opts.undo }] }))
    setTimeout(() => get().dismissToast(id), opts.undo ? 8000 : 4000)
    logAction(text, '', opts.level === 'error' ? 'error' : 'debug')
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setShowHelp: (on) => { localStorage.setItem('studio.showHelp', on ? '1' : '0'); set({ showHelp: on }) }, busy: false, stopped: false, error: null,
  logs: [], usage: loadUsage(), perfOpen: localStorage.getItem('stencil-perf') === '1', dragFrom: null, consoleOpen: false, reportOpen: false, hv: 0, bench: null, progress: { done: 0, total: 0 }, draft: false,
  addLogs: (l) => set((s) => ({
    logs: [...s.logs, ...l.map((x, i) => ({ ...x, id: s.logs.length + i + Math.random() }))].slice(-500),
    consoleOpen: s.consoleOpen || l.some((x) => x.level === 'error'),
  })),
  clearLogs: () => set({ logs: [] }),
  setConsole: (consoleOpen) => set({ consoleOpen }),
  setReport: (reportOpen) => set({ reportOpen }),
  setPerf: (perfOpen) => { localStorage.setItem('stencil-perf', perfOpen ? '1' : '0'); set({ perfOpen }) },
  openBench: (bench) => set({ bench, selected: bench ?? get().selected }),
  setTypes: (t) => set({ types: Object.fromEntries(t.map((x) => [x.id, x])) }),
  onNodesChange: (c) => set((s) => ({ nodes: applyNodeChanges(c, s.nodes) })),
  onEdgesChange: (c) => set((s) => ({ edges: applyEdgeChanges(c, s.edges) })),
  connect: (c) => {
    const old = get().edges.find((e) => e.target === c.target && e.targetHandle === c.targetHandle && (e.source !== c.source || e.sourceHandle !== c.sourceHandle))
    // an input takes one connection: a new one replaces the old
    set((s) => ({
      edges: addEdge({ ...c, id: `${c.source}.${c.sourceHandle}->${c.target}.${c.targetHandle}` },
        s.edges.filter((e) => !(e.target === c.target && e.targetHandle === c.targetHandle))),
    }))
    if (old) {
      const prev = old
      get().toast(`An input takes one link: the previous one to "${c.targetHandle}" was replaced.`, {
        undo: () => set((s) => ({ edges: [...s.edges.filter((e) => !(e.target === c.target && e.targetHandle === c.targetHandle)), prev] })),
      })
    }
  },
  insertOnEdge: (nodeId, edgeId, input, output) => set((s) => {
    const e = s.edges.find((x) => x.id === edgeId)
    if (!e) return {}
    const a = { source: e.source, sourceHandle: e.sourceHandle ?? null, target: nodeId, targetHandle: input }
    const b = { source: nodeId, sourceHandle: output, target: e.target, targetHandle: e.targetHandle ?? null }
    const id = (c: { source: string; sourceHandle: string | null; target: string; targetHandle: string | null }) => `${c.source}.${c.sourceHandle}->${c.target}.${c.targetHandle}`
    return { edges: [...s.edges.filter((x) => x.id !== edgeId), { ...a, id: id(a) }, { ...b, id: id(b) }] }
  }),
  select: (id) => set({ selected: id }),
  addNode: (type, params, pos, title) => {
    const t = get().types[type]
    const id = uid(type)
    const span = stageColumn(t.stage)
    const position = freeSpot(get().nodes, span, pos ?? { x: span.x + 30, y: 40 }, t)
    const defaults = Object.fromEntries(t.params.map((p) => [p.name, p.default]))
    const shared: Record<string, unknown> = {}
    for (const name of SHARED_FIT) {
      const peer = get().nodes.find((n) => name in n.data.params)
      if (peer && name in defaults) shared[name] = peer.data.params[name]
    }
    const node: StudioNode = { id, type: 'studio', position, data: { type, params: { ...defaults, ...shared, ...(type === 'source' ? { resolution_percent: 100 } : {}), ...(type === 'ai_image' ? rememberedAiParams() : {}), ...params }, title } }
    const usage = { ...get().usage, [type]: (get().usage[type] ?? 0) + 1 }
    try { localStorage.setItem(USAGE_KEY, JSON.stringify(usage)) } catch { /* the count is a convenience */ }
    set((s) => ({ nodes: [...s.nodes, node], selected: id, usage }))
    return id
  },
  setParam: (id, name, value) => set((s) => ({
    nodes: s.nodes.map((n) =>
      n.id === id || (SHARED_FIT.includes(name) && name in n.data.params)
        ? { ...n, data: { ...n.data, params: { ...n.data.params, [name]: value } } }
        : n),
  })),
  copy: () => {
    const { nodes, edges, selected } = get()
    let picked = nodes.filter((n) => n.selected)
    if (!picked.length && selected) picked = nodes.filter((n) => n.id === selected)
    if (!picked.length) { logAction('Copy: nothing selected'); return false }
    const ids = new Set(picked.map((n) => n.id))
    clip = {
      nodes: picked.map((n) => ({ ...n, data: { ...n.data, params: structuredClone(n.data.params) } })),
      edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    }
    pasteCount = 0
    logAction(`Copied ${picked.length} node(s) and ${clip.edges.length} connection(s)`)
    return true
  },
  paste: () => {
    if (!clip) { logAction('Paste: clipboard is empty'); return }
    const { types, nodes } = get()
    pasteCount++
    const map = new Map<string, string>()
    clip.nodes.forEach((n) => map.set(n.id, uid(n.data.type)))
    const fresh: StudioNode[] = []
    for (const n of clip.nodes) {
      const t = types[n.data.type]
      if (!t) continue
      // a single node goes to the nearest free spot of its column; a group keeps its shape and shifts as a block
      const want = { x: n.position.x + 40 * pasteCount, y: n.position.y + 40 * pasteCount }
      const position = clip.nodes.length === 1 ? freeSpot(nodes, stageColumn(t.stage), want, t) : want
      fresh.push({ ...n, id: map.get(n.id)!, position, selected: true, measured: undefined, data: { ...n.data, params: structuredClone(n.data.params) } })
    }
    if (!fresh.length) { logAction('Paste failed: none of the copied node types are available', '', 'error'); return }
    const kept = new Set(fresh.map((n) => n.id))
    const edges = clip.edges
      .filter((e) => kept.has(map.get(e.source)!) && kept.has(map.get(e.target)!))
      .map((e) => {
        const [source, target] = [map.get(e.source)!, map.get(e.target)!]
        return { ...e, id: `${source}.${e.sourceHandle}->${target}.${e.targetHandle}`, source, target, selected: false }
      })
    set((s) => ({
      nodes: [...s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...fresh],
      edges: [...s.edges, ...edges],
      selected: fresh[fresh.length - 1].id,
    }))
    logAction(`Pasted ${fresh.length} node(s) and ${edges.length} connection(s)`)
  },
  duplicate: (id) => {
    const { nodes, selected } = get()
    if (id) set({ nodes: nodes.map((n) => ({ ...n, selected: n.id === id })), selected: id })
    else if (!nodes.some((n) => n.selected) && selected) set({ nodes: nodes.map((n) => ({ ...n, selected: n.id === selected })) })
    if (get().copy()) get().paste()
  },
  removeEdge: (id) => set((s) => ({ edges: s.edges.filter((e) => e.id !== id) })),
  removeNode: (id) => set((s) => ({
    nodes: s.nodes.filter((n) => n.id !== id),
    edges: s.edges.filter((e) => e.source !== id && e.target !== id),
    selected: s.selected === id ? null : s.selected,
    bench: s.bench === id ? null : s.bench,
  })),
  load: (nodes, edges) => {
    const m = migrateProject(nodes, edges)
    // a migrated Bridges node has only the settings it was given; fill in the rest
    const types = get().types
    const filled = m.nodes.map((n) => {
      const t = types[n.data.type]
      if (!t) return n
      const defaults = Object.fromEntries(t.params.map((p) => [p.name, p.default]))
      return { ...n, data: { ...n.data, params: { ...defaults, ...n.data.params } } }
    })
    set({ nodes: filled, edges: m.edges, runs: {}, selected: null })
    logAction(`Loaded graph: ${filled.length} node(s), ${m.edges.length} connection(s)`)
  },
  starter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const thr = addNode('threshold', {}, { x: 420, y: 60 })
    const st = addNode('stencil', {}, { x: stageColumn('stencil').x + 30, y: 60 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: thr, targetHandle: 'image' })
    const br = addNode('bridges', {}, { x: stageColumn('post').x + 30, y: 60 })
    connect({ source: thr, sourceHandle: 'mask', target: st, targetHandle: 'mask' })
    connect({ source: st, sourceHandle: 'solid', target: br, targetHandle: 'body' })
    set({ selected: st })
  },
  colourStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const regions = addNode('colour_regions', {}, { x: 380, y: 60 })
    const tp = addNode('vector_tone_patterns', { polarity: 'retained material' }, { x: 720, y: 60 })
    const st = addNode('vector_stencil', { margin_mm: 8, layer_height_mm: 0.2 }, { x: stageColumn('stencil').x + 30, y: 60 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: regions, targetHandle: 'image' })
    connect({ source: regions, sourceHandle: 'regions', target: tp, targetHandle: 'regions' })
    const br = addNode('bridges', { raised_bridges: true, z_bridging: 'easy' }, { x: stageColumn('post').x + 30, y: 60 })
    connect({ source: tp, sourceHandle: 'shapes', target: st, targetHandle: 'shapes' })
    connect({ source: st, sourceHandle: 'solid', target: br, targetHandle: 'body' })
    set({ selected: tp, bench: tp })
  },
  colourSetStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const split = addNode('split_colours', { colours: 2 }, { x: 400, y: 60 })
    const sp = stageColumn('stencil')
    const plate = { width_mm: 100, margin_mm: 10 }
    const bridge = { raised_bridges: true, z_bridging: 'easy' }
    const a = addNode('stencil', plate, { x: sp.x + 30, y: 60 }, 'Colour 1')
    const b = addNode('stencil', plate, { x: sp.x + 30, y: 300 }, 'Colour 2')
    const px = stageColumn('post').x + 30
    const ba = addNode('bridges', bridge, { x: px, y: 60 }, 'Bridges 1')
    const bb = addNode('bridges', bridge, { x: px, y: 300 }, 'Bridges 2')
    const set_ = addNode('colour_set', {}, { x: px + 300, y: 180 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: split, targetHandle: 'image' })
    connect({ source: split, sourceHandle: 'colour_1', target: a, targetHandle: 'mask' })
    connect({ source: split, sourceHandle: 'colour_2', target: b, targetHandle: 'mask' })
    connect({ source: a, sourceHandle: 'solid', target: ba, targetHandle: 'body' })
    connect({ source: b, sourceHandle: 'solid', target: bb, targetHandle: 'body' })
    connect({ source: ba, sourceHandle: 'solid', target: set_, targetHandle: 'colour_1' })
    connect({ source: bb, sourceHandle: 'solid', target: set_, targetHandle: 'colour_2' })
    set({ selected: set_ })
  },
  tiledStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const thr = addNode('threshold', {}, { x: 420, y: 60 })
    const st = addNode('stencil', { width_mm: 400, margin_mm: 12, thickness_mm: 6 }, { x: stageColumn('stencil').x + 30, y: 60 })
    const px = stageColumn('post').x + 30
    const tiles = addNode('tiles', { max_x: 200, max_y: 200 }, { x: px, y: 60 })
    const br = addNode('bridges', {}, { x: px, y: 300 })
    const pads = addNode('pads', {}, { x: px, y: 540 })
    const hw = addNode('hardware', {}, { x: px, y: 780 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: thr, targetHandle: 'image' })
    connect({ source: thr, sourceHandle: 'mask', target: st, targetHandle: 'mask' })
    connect({ source: st, sourceHandle: 'solid', target: tiles, targetHandle: 'solid' })
    connect({ source: tiles, sourceHandle: 'parts', target: br, targetHandle: 'body' })
    connect({ source: br, sourceHandle: 'parts', target: pads, targetHandle: 'parts' })
    connect({ source: pads, sourceHandle: 'parts', target: hw, targetHandle: 'parts' })
    set({ selected: tiles })
  },
  tilesFirstStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const thr = addNode('threshold', {}, { x: 400, y: 60 })
    const lay = addNode('tile_layout', { width_mm: 400, margin_mm: 12, max_x: 200, max_y: 200 }, { x: stageColumn('stencil').x + 30, y: 60 })
    const st = addNode('stencil', { thickness_mm: 6 }, { x: stageColumn('stencil').x + 30, y: 360 })
    const px = stageColumn('post').x + 30
    const br = addNode('bridges', {}, { x: px, y: 60 })
    const pads = addNode('pads', {}, { x: px, y: 300 })
    const hw = addNode('hardware', {}, { x: px, y: 540 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: thr, targetHandle: 'image' })
    connect({ source: thr, sourceHandle: 'mask', target: lay, targetHandle: 'mask' })
    connect({ source: thr, sourceHandle: 'mask', target: st, targetHandle: 'mask' })
    connect({ source: lay, sourceHandle: 'tiles', target: st, targetHandle: 'tiles' })
    connect({ source: st, sourceHandle: 'parts', target: br, targetHandle: 'body' })
    connect({ source: br, sourceHandle: 'parts', target: pads, targetHandle: 'parts' })
    connect({ source: pads, sourceHandle: 'parts', target: hw, targetHandle: 'parts' })
    set({ selected: lay })
  },
  cutSheetStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const thr = addNode('threshold', {}, { x: 400, y: 60 })
    const tr = addNode('trace', {}, { x: 700, y: 60 })
    const lay = addNode('tile_layout', { width_mm: 400, margin_mm: 12, max_x: 200, max_y: 200, connector: 'none' }, { x: stageColumn('stencil').x + 30, y: 60 })
    const cut = addNode('cut_sheet', { sheet_w: 600, sheet_h: 600 }, { x: stageColumn('post').x + 30, y: 60 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: thr, targetHandle: 'image' })
    connect({ source: thr, sourceHandle: 'mask', target: tr, targetHandle: 'mask' })
    connect({ source: tr, sourceHandle: 'shapes', target: lay, targetHandle: 'shapes' })
    connect({ source: lay, sourceHandle: 'tiles', target: cut, targetHandle: 'tiles' })
    set({ selected: cut })
  },
  collageStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const place = addNode('place', { move_x: 40, move_y: 40, scale_w_pct: 60, scale_h_pct: 60 }, { x: 330, y: 330 })
    const col = addNode('canvas', {}, { x: 640, y: 60 })
    const thr = addNode('threshold', {}, { x: 900, y: 60 })
    const st = addNode('stencil', {}, { x: stageColumn('stencil').x + 30, y: 60 })
    const br = addNode('bridges', {}, { x: stageColumn('post').x + 30, y: 60 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: col, targetHandle: 'layer_1' })
    connect({ source: src.nodeId, sourceHandle: src.output, target: place, targetHandle: 'item' })
    connect({ source: place, sourceHandle: 'layer', target: col, targetHandle: 'layer_2' })
    connect({ source: col, sourceHandle: 'image', target: thr, targetHandle: 'image' })
    connect({ source: thr, sourceHandle: 'mask', target: st, targetHandle: 'mask' })
    connect({ source: st, sourceHandle: 'solid', target: br, targetHandle: 'body' })
    set({ selected: col })
  },
  vectorStarter: (imageId, title, input) => {
    const { addNode, connect } = get()
    const src = beginTemplate(imageId, title, input)
    const thr = addNode('threshold', {}, { x: 400, y: 60 })
    const tr = addNode('trace', {}, { x: 760, y: 60 })
    const st = addNode('vector_stencil', {}, { x: stageColumn('stencil').x + 30, y: 60 })
    connect({ source: src.nodeId, sourceHandle: src.output, target: thr, targetHandle: 'image' })
    connect({ source: thr, sourceHandle: 'mask', target: tr, targetHandle: 'mask' })
    const br = addNode('bridges', {}, { x: stageColumn('post').x + 30, y: 60 })
    connect({ source: tr, sourceHandle: 'shapes', target: st, targetHandle: 'shapes' })
    connect({ source: st, sourceHandle: 'solid', target: br, targetHandle: 'body' })
    set({ selected: tr })
  },
  graph: () => ({
    nodes: get().nodes.map((n) => ({ id: n.id, type: n.data.type, params: n.data.params })),
    edges: get().edges.map((e) => ({ from: [e.source, e.sourceHandle ?? ''] as [string, string], to: [e.target, e.targetHandle ?? ''] as [string, string] })),
  }),
  setRuns: (runs, busy, error = null) => set({ runs, busy, error }),
}))

function beginTemplate(imageId: string, title: string, input?: TemplateInput): TemplateInput {
  const state = useStudio.getState()
  if (!input) {
    useStudio.setState({ nodes: [], edges: [], runs: {}, selected: null, bench: null })
    const nodeId = useStudio.getState().addNode('source', { image_id: imageId }, { x: 40, y: 60 }, title)
    return { nodeId, output: 'image' }
  }

  const node = state.nodes.find((n) => n.id === input.nodeId)
  const output = node && state.types[node.data.type]?.outputs.find((o) => o.name === input.output)
  if (!node || output?.type !== 'image')
    throw new Error('The selected node does not have an image output.')

  const keep = new Set([input.nodeId])
  let changed = true
  while (changed) {
    changed = false
    for (const edge of state.edges) {
      if (keep.has(edge.target) && !keep.has(edge.source)) {
        keep.add(edge.source)
        changed = true
      }
    }
  }
  useStudio.setState({
    nodes: state.nodes.filter((n) => keep.has(n.id)).map((n) => ({ ...n, selected: false })),
    edges: state.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
    runs: Object.fromEntries(Object.entries(state.runs).filter(([id]) => keep.has(id))),
    selected: null,
    bench: state.bench && keep.has(state.bench) ? state.bench : null,
  })
  return input
}

export function logAction(msg: string, node = '', level: LogLine['level'] = 'debug') {
  useStudio.getState().addLogs([{
    ts: new Date().toISOString(), ms: null, t: 0, level, node,
    type: node ? useStudio.getState().nodes.find((n) => n.id === node)?.data.type ?? 'Action' : 'Action',
    msg,
  }])
}

let reportingError = false
export function reportError(error: unknown, node = '') {
  const message = String(error instanceof Error ? error.message : error)
  logAction(message, node, 'error')
  reportingError = true
  try { useStudio.setState({ error: message }) } finally { reportingError = false }
}

useStudio.subscribe((state, previous) => {
  if (!reportingError && state.error && state.error !== previous.error) logAction(state.error, state.bench ?? state.selected ?? '', 'error')
  if (state.bench !== previous.bench) logAction(state.bench ? 'Opened preview' : 'Closed preview', state.bench ?? previous.bench ?? '')
  if (state.selected !== previous.selected && state.selected) logAction('Selected node', state.selected)
})

interface Snap { nodes: StudioNode[]; edges: Edge[]; key: string }
const snapKey = (nodes: StudioNode[], edges: Edge[]) =>
  JSON.stringify([nodes.map((n) => [n.id, n.data.type, n.data.params, n.data.title, Math.round(n.position.x), Math.round(n.position.y)]),
    edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle])])
const snap = (): Snap => {
  const { nodes, edges } = useStudio.getState()
  return { nodes, edges, key: snapKey(nodes, edges) }
}
const HISTORY_LIMIT = 100
const history = { past: [] as Snap[], future: [] as Snap[], base: null as Snap | null, timer: 0 as ReturnType<typeof setTimeout> | 0 }
const flags = () => useStudio.setState((p) => ({ canUndo: history.past.length > 0 || pending(), canRedo: history.future.length > 0, hv: p.hv + 1 }))
const pending = () => !!history.base && snap().key !== history.base.key

/** Edits that settle within 400 ms (a slider drag, a node drag) become one undo step. */
function commit() {
  if (history.timer) clearTimeout(history.timer)
  history.timer = 0
  const cur = snap()
  // only a real change bumps the history version, or a list that reads the history while drawing would redraw forever
  if (!history.base) {
    history.base = cur
    flags()
  } else if (cur.key !== history.base.key) {
    logGraphChanges(history.base, cur)
    history.past.push(history.base)
    if (history.past.length > HISTORY_LIMIT) history.past.shift()
    history.base = cur
    history.future = []
    flags()
  }
}
/** Closes the open undo step, so the edit that follows is undone on its own. */
export const checkpoint = commit
export function resetHistory() {
  if (history.timer) clearTimeout(history.timer)
  history.timer = 0
  history.past = []; history.future = []; history.base = snap()
  flags()
}
function restore(to: Snap) {
  history.base = to
  useStudio.setState({ nodes: to.nodes, edges: to.edges, selected: null })
  flags()
}
export function undo() {
  commit()
  const prev = history.past.pop()
  if (!prev || !history.base) { logAction('Undo: nothing to restore'); return flags() }
  history.future.push(history.base)
  restore(prev)
  logAction('Undo: restored previous graph')
}
export function redo() {
  commit()
  const next = history.future.pop()
  if (!next || !history.base) { logAction('Redo: nothing to restore'); return flags() }
  history.past.push(history.base)
  restore(next)
  logAction('Redo: restored next graph')
}
const nameOf = (n: StudioNode) => n.data.title || n.data.type.replace(/_/g, ' ')
/** A short description of what changed between two states. */
function describe(a: Snap, b: Snap): string {
  const before = new Map(a.nodes.map((n) => [n.id, n]))
  const after = new Map(b.nodes.map((n) => [n.id, n]))
  const added = b.nodes.filter((n) => !before.has(n.id))
  const removed = a.nodes.filter((n) => !after.has(n.id))
  if (added.length) return `Add ${added.map(nameOf).join(', ')}`
  if (removed.length) return `Delete ${removed.map(nameOf).join(', ')}`
  for (const n of b.nodes) {
    const o = before.get(n.id)
    if (!o) continue
    const keys = Object.keys({ ...o.data.params, ...n.data.params }).filter((k) => JSON.stringify(o.data.params[k]) !== JSON.stringify(n.data.params[k]))
    if (keys.length) return `Edit ${nameOf(n)}: ${keys.slice(0, 3).join(', ')}${keys.length > 3 ? '…' : ''}`
    if (o.data.title !== n.data.title) return `Rename ${nameOf(o)}`
  }
  if (a.edges.length !== b.edges.length) return b.edges.length > a.edges.length ? 'Connect nodes' : 'Disconnect nodes'
  const ek = (x: Snap) => x.edges.map((e) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`).sort().join()
  return ek(a) !== ek(b) ? 'Rewire a connection' : 'Move nodes'
}

function logGraphChanges(a: Snap, b: Snap) {
  const before = new Map(a.nodes.map((n) => [n.id, n]))
  const after = new Set(b.nodes.map((n) => n.id))
  for (const n of a.nodes) if (!after.has(n.id)) logAction(`Deleted ${nameOf(n)}`)
  for (const n of b.nodes) {
    const old = before.get(n.id)
    if (!old) { logAction(`Added ${nameOf(n)}`, n.id); continue }
    const keys = Object.keys({ ...old.data.params, ...n.data.params }).filter((k) => JSON.stringify(old.data.params[k]) !== JSON.stringify(n.data.params[k]))
    if (keys.length) logAction(`Edit applied: ${keys.map((k) => `${k}=${JSON.stringify(n.data.params[k])}`).join(', ')}`, n.id)
    if (old.data.title !== n.data.title) logAction(`Renamed ${nameOf(old)} to ${nameOf(n)}`, n.id)
    if (Math.round(old.position.x) !== Math.round(n.position.x) || Math.round(old.position.y) !== Math.round(n.position.y))
      logAction(`Moved to ${Math.round(n.position.x)}, ${Math.round(n.position.y)}`, n.id)
  }
  const key = (e: Edge) => `${e.source}.${e.sourceHandle} → ${e.target}.${e.targetHandle}`
  const old = new Set(a.edges.map(key)), next = new Set(b.edges.map(key))
  for (const e of old) if (!next.has(e)) logAction(`Disconnected ${e}`)
  for (const e of next) if (!old.has(e)) logAction(`Connected ${e}`)
}
/** Every state in order, oldest first, with what led to it and which one is on screen. */
export function historyItems(): { label: string; current: boolean }[] {
  commit()
  const line = [...history.past, ...(history.base ? [history.base] : []), ...[...history.future].reverse()]
  return line.map((s, i) => ({ label: i === 0 ? 'Start' : describe(line[i - 1], s), current: i === history.past.length }))
}
/** Moves to a state of `historyItems()` by stepping back or forward. */
export function jumpTo(index: number) {
  commit()
  while (history.past.length > index) undo()
  while (history.past.length < index && history.future.length) redo()
}
let seen: [StudioNode[], Edge[]] = [[], []]
useStudio.subscribe((s) => {
  if (s.nodes === seen[0] && s.edges === seen[1]) return
  seen = [s.nodes, s.edges]
  if (!history.base) history.base = snap()
  if (history.timer) clearTimeout(history.timer)
  history.timer = setTimeout(commit, 400)
  useStudio.setState((p) => (p.canUndo === true ? p : { canUndo: true }))
})

/** Parameters, wiring and node types decide what a run computes; positions and selection never trigger one. */
export const signature = (s: Pick<State, 'nodes' | 'edges'>) =>
  JSON.stringify([s.nodes.map((n) => [n.id, n.data.type, n.data.params]), s.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle])])

let token = 0
let runningSig: string | null = null
let doneSig: string | null = null

/** Settings that make a run cheaper while a slider is dragged: the same graph at low resolution and without stepped bridges. */
const DRAFT_RESOLUTION = 250
export function coarsen(g: GraphJson): GraphJson {
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const p = { ...n.params }
      if (n.type === 'source') {
        const percent = Number(p.resolution_percent)
        if (percent > 0) p.resolution_percent = Math.max(1, Math.floor(percent / 4))
        else if (Number(p.resolution) > DRAFT_RESOLUTION) p.resolution = DRAFT_RESOLUTION
      }
      if (n.type === 'bridges' && (p.z_bridging === 'steps' || p.z_bridging === 'ramp' || p.z_bridging === 'chamfered')) p.z_bridging = 'easy'
      if (n.type === 'vector_stencil' && Number(p.detail) > 2) p.detail = 2
      return { ...n, params: p }
    }),
  }
}

/** Stops the running evaluation now. Finished nodes keep their results; the rest are marked stale until the next run. */
export function stopRunning() {
  const st = useStudio.getState()
  if (!st.busy) return
  token++
  runningSig = doneSig = null
  api.stop()
  const runs: Record<string, NodeRun> = {}
  for (const [id, r] of Object.entries(st.runs)) {
    runs[id] = r.state === 'running' || r.state === 'pending'
      ? (r.key ? { ...r, state: 'done', stale: true, progress: undefined, message: undefined } : { state: 'pending', message: 'stopped' })
      : r
  }
  useStudio.setState({ runs, busy: false, stopped: true, error: null, draft: false })
  st.addLogs([{ ts: new Date().toISOString(), ms: null, t: 0, level: 'debug', node: '', type: '', msg: 'Processing stopped by the user' }])
}

/**
 * Evaluates the whole graph. A run for a graph that is already running or already evaluated is skipped.
 * A draft run uses coarser settings (see `coarsen`) and is skipped when that would change nothing.
 */
/** Runs the graph again even if nothing changed; nodes whose inputs are the same still come from the cache. */
export function rerun() {
  logAction('Rerun requested')
  doneSig = null
  return runGraph()
}
/** Logs a finished node's findings so warnings and notes land in the console with the run. */
function logFindings(id: string, runs: Record<string, NodeRun>) {
  const st = useStudio.getState()
  const type = st.nodes.find((n) => n.id === id)?.data.type ?? ''
  const ts = new Date().toISOString()
  st.addLogs(nodeFindings({ nodes: st.nodes, edges: st.edges, runs, types: st.types }, id)
    .map((b) => ({ ts, ms: null, t: 0, level: b.level, node: id, type, msg: b.text })))
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`)

export async function runGraph(draft = false) {
  const st = useStudio.getState()
  const full = st.graph()
  if (!full.nodes.length) { token++; runningSig = doneSig = null; api.cancel(); return st.setRuns({}, false) }
  const g = draft ? coarsen(full) : full
  if (draft && JSON.stringify(g) === JSON.stringify(full)) return
  const targets = st.bench ? [st.bench] : undefined
  const sig = draft ? `draft:${JSON.stringify(g)}` : signature(st)
  const runSig = `${sig}:${targets ? JSON.stringify(targets) : 'all'}`
  if (runSig === runningSig || (!targets && sig === doneSig && !st.error)) return
  const mine = ++token
  runningSig = runSig
  doneSig = null
  for (const k of Object.keys(nodeStarts)) delete nodeStarts[k]
  // results of the previous run stay on screen, marked stale, until each node has its new one
  const merged: Record<string, NodeRun> = {}
  for (const n of g.nodes) {
    const prev = st.runs[n.id]
    merged[n.id] = prev ? { ...prev, stale: true } : { state: 'pending' }
  }
  useStudio.setState({ runs: merged, busy: true, stopped: false, error: null, progress: { done: 0, total: g.nodes.length } })
  const runStart = performance.now()
  try {
    const r = await api.run(g, targets, (step) => {
      if (mine !== token) return
      const prev = merged[step.node]
      if (step.state.state === 'running' && nodeStarts[step.node] === undefined) nodeStarts[step.node] = performance.now()
      merged[step.node] = step.state.state === 'running' && prev?.key ? { ...step.state, key: prev.key, outputs: prev.outputs, stale: true, ms: prev.ms } : step.state
      if (step.log.length) useStudio.getState().addLogs(step.log)
      useStudio.setState({ runs: { ...merged }, progress: { done: step.n + (step.state.state === 'running' ? step.state.progress ?? 0 : 0), total: step.total || g.nodes.length } })
    })
    if (mine !== token) return
    runningSig = null
    // a draft is never final: the full run must still happen
    if (r.status === 'done' && !draft && !targets) doneSig = sig
    useStudio.setState({ busy: false, error: r.error ?? null, draft: draft && r.status === 'done' })
    if (r.status === 'done' && !draft) {
      // findings are logged once the whole run settled, so errors a downstream node resolves arrive softened
      for (const n of g.nodes) logFindings(n.id, merged)
      const states = Object.values(merged)
      const computed = states.filter((x) => x.state === 'done' && !x.cached).length
      const cached = states.filter((x) => x.state === 'done' && x.cached).length
      const failed = states.filter((x) => x.state === 'error').length
      logAction(`Run finished in ${fmtMs(performance.now() - runStart)}: ${computed} node(s) computed, ${cached} from cache${failed ? `, ${failed} failed` : ''}`)
    }
  } catch (e) {
    if (mine !== token) return
    runningSig = null
    if (!(e instanceof Error && e.message === 'superseded')) useStudio.setState({ busy: false, error: String(e instanceof Error ? e.message : e) })
  }
}
