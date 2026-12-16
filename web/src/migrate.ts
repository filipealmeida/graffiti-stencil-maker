import type { Edge } from '@xyflow/react'
import type { StudioNode } from './store'
import { validateGraphSnapshot } from './projectSchema'

/** Bridge settings the stencil and Split volume nodes used to have. */
const LEGACY = ['bridge_mm', 'bridges_per_island', 'bridge_spacing', 'bridge_min_angle_deg', 'bridge_max_length', 'bridge_passes', 'raised_bridges', 'z_bridging', 'bridge_islands', 'z_bridge_height_mm', 'bridge_height_mm']
const KEPT = ['bridge_mm', 'bridges_per_island', 'bridge_spacing', 'bridge_min_angle_deg', 'bridge_max_length', 'raised_bridges', 'z_bridging', 'bridge_height_mm']
const OWNERS = ['stencil', 'vector_stencil', 'tiles']

const edgeId = (e: { source: string; sourceHandle?: string | null; target: string; targetHandle?: string | null }) =>
  `${e.source}.${e.sourceHandle}->${e.target}.${e.targetHandle}`

/** Brings a project saved by an older version up to the current nodes (the engine does the same, see graph/migrate.rs). */
export function migrateProject(nodes: StudioNode[], edges: Edge[]): { nodes: StudioNode[]; edges: Edge[] } {
  validateGraphSnapshot({ nodes, edges })
  const renamed = new Set(nodes.filter((n) => n.data.type === 'bridge_fragments').map((n) => n.id))
  let ns = nodes.map((n) => {
    const t = n.data.type === 'complexity' ? 'remesh' : n.data.type === 'bridge_fragments' ? 'bridges' : n.data.type
    return t === n.data.type ? n : { ...n, data: { ...n.data, type: t } }
  })
  let es = edges.map((e) => (e.targetHandle === 'parts' && renamed.has(e.target) ? { ...e, targetHandle: 'body', id: edgeId({ ...e, targetHandle: 'body' }) } : e))
  for (const n of ns.filter((x) => OWNERS.includes(x.data.type) && LEGACY.some((k) => k in x.data.params))) {
    const params: Record<string, unknown> = {}
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(n.data.params)) {
      if (!LEGACY.includes(k)) rest[k] = v
      else if (k === 'z_bridge_height_mm' && !('bridge_height_mm' in params)) params.bridge_height_mm = v
      else if (KEPT.includes(k)) params[k] = v
    }
    const wanted = n.data.params.bridge_islands !== false
    ns = ns.map((x) => (x.id === n.id ? { ...x, data: { ...x.data, params: rest } } : x))
    if (!wanted) continue
    let id = `${n.id}-bridges`
    while (ns.some((x) => x.id === id)) id += '_'
    const tiled = es.some((e) => e.target === n.id && e.targetHandle === 'tiles')
    const port = n.data.type === 'tiles' || tiled ? 'parts' : 'solid'
    es = es.map((e) => {
      if (e.source !== n.id || (e.sourceHandle !== 'solid' && e.sourceHandle !== 'parts')) return e
      if (n.data.type === 'tiles' && e.sourceHandle === 'solid') return e
      const moved = { ...e, source: id }
      return { ...moved, id: edgeId(moved) }
    })
    const link = { source: n.id, sourceHandle: port, target: id, targetHandle: 'body' }
    es.push({ ...link, id: edgeId(link) })
    ns.push({ id, type: 'studio', position: { x: n.position.x + 300, y: n.position.y + 110 }, data: { type: 'bridges', params, title: undefined } })
  }
  ns = ns.map((n) => {
    if (n.data.type === 'tone_patterns') {
      const params = { ...n.data.params }
      const hasOldSettings = 'kind' in params || Array.from({ length: 8 }, (_, i) => i + 1)
        .some((k) => ['kind', 'spacing', 'cover'].some((name) => `${name}_${k}` in params))
      const legacy = params.tone_mode === 'classic' || (!('tone_mode' in params) && hasOldSettings)
      if (legacy) {
        if ('kind' in params) params.lattice_default = params.kind
        for (let k = 1; k <= 8; k++) {
          for (const name of ['kind', 'spacing', 'cover']) {
            if (`${name}_${k}` in params) params[`lattice_${name}_${k + 1}`] = params[`${name}_${k}`]
          }
        }
      }
      delete params.tone_mode
      delete params.kind
      for (let k = 1; k <= 8; k++) {
        for (const name of ['kind', 'spacing', 'cover']) delete params[`${name}_${k}`]
      }
      return { ...n, data: { ...n.data, params } }
    }
    if (n.data.type !== 'bridges') return n
    const params = { ...n.data.params }
    if (!('bridge_height_mm' in params) && 'z_bridge_height_mm' in params) params.bridge_height_mm = params.z_bridge_height_mm
    delete params.z_bridge_height_mm
    if (params.z_bridging === 'ramp') params.z_bridging = 'chamfered'
    if (!('bridge_min_contact_mm' in params)) params.bridge_min_contact_mm = 0
    return { ...n, data: { ...n.data, params } }
  })
  return { nodes: ns, edges: es }
}
