import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { MeshMarkers } from './api'
import { logAction, useStudio } from './store'
import { layoutPlateMeta, type PlateMeta } from './plateMeta'
export type { PlateMeta } from './plateMeta'

export interface Part { name: string; url: string }
export interface VolumeMeta { parts: { file: string; origin: [number, number, number]; size: [number, number, number] }[] }
interface Scene3D {
  meshes: THREE.Mesh[]
  geos: { hi: THREE.BufferGeometry; lo?: THREE.BufferGeometry; sm?: THREE.BufferGeometry; lod: boolean; base?: THREE.BufferAttribute | null; frag?: THREE.BufferAttribute | null; fragOn?: boolean }[]
  centers: THREE.Vector3[]
  boxes: THREE.Box3[]
  center: THREE.Vector3
  box: THREE.Box3
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  r: number
}

/**
 * A coarser copy for use while the camera moves: vertices are merged per cell of a regular grid, and triangles that
 * collapse are dropped. One pass over the triangles, so it stays quick on meshes of millions of triangles.
 */
/** Per-vertex colours that darken the up-facing floors below the part's top face, so shallow pockets stand out. */
function shadePockets(g: THREE.BufferGeometry) {
  const pos = g.attributes.position
  const n = pos.count
  let top = -Infinity
  for (let i = 0; i < n; i++) top = Math.max(top, pos.getZ(i))
  const col = new Float32Array(n * 3).fill(1)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let t = 0; t + 2 < n; t += 3) {
    a.fromBufferAttribute(pos, t); b.fromBufferAttribute(pos, t + 1); c.fromBufferAttribute(pos, t + 2)
    const nz = b.clone().sub(a).cross(c.clone().sub(a)).normalize().z
    if (nz > 0.99 && (a.z + b.z + c.z) / 3 < top - 0.05) col.fill(0.35, t * 3, t * 3 + 9)
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
}

/**
 * Colours every watertight piece apart from the largest one (which keeps the base colour): triangles are grouped by shared (welded) vertices.
 * Returns null when the mesh is a single piece.
 */
function fragmentColors(g: THREE.BufferGeometry, base: THREE.Color): THREE.BufferAttribute | null {
  const pos = g.attributes.position
  const n = pos.count
  const ids = new Map<string, number>()
  const vid = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * 1000)},${Math.round(pos.getY(i) * 1000)},${Math.round(pos.getZ(i) * 1000)}`
    let id = ids.get(k)
    if (id === undefined) { id = ids.size; ids.set(k, id) }
    vid[i] = id
  }
  const parent = new Int32Array(ids.size).map((_, i) => i)
  const find = (a: number) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a] } return a }
  for (let t = 0; t + 2 < n; t += 3) {
    const a = find(vid[t])
    for (const b of [find(vid[t + 1]), find(vid[t + 2])]) if (a !== b) parent[b] = find(a)
  }
  const count = new Map<number, number>()
  for (let t = 0; t + 2 < n; t += 3) { const r = find(vid[t]); count.set(r, (count.get(r) ?? 0) + 1) }
  if (count.size < 2) return null
  let main = -1, best = -1
  for (const [r, c] of count) if (c > best) { best = c; main = r }
  const hue = new Map<number, THREE.Color>()
  let k = 0
  const col = new Float32Array(n * 3)
  for (let t = 0; t + 2 < n; t += 3) {
    const r = find(vid[t])
    let c = base
    if (r !== main) {
      if (!hue.has(r)) hue.set(r, new THREE.Color().setHSL(((k++ * 0.382) % 1) * 0.9, 0.95, 0.5))
      c = hue.get(r)!
    }
    for (let v = 0; v < 3; v++) col.set([c.r, c.g, c.b], (t + v) * 3)
  }
  return new THREE.BufferAttribute(col, 3)
}

function coarse(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = (src.index ? src.toNonIndexed() : src).attributes.position.array as Float32Array
  src.computeBoundingBox()
  const b = src.boundingBox!
  const cell = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z) / 150 || 1
  const ids = new Map<number, number>()
  const sum: number[] = []
  const cnt: number[] = []
  const tri = new Uint32Array(pos.length / 3)
  for (let v = 0; v < tri.length; v++) {
    const ix = Math.floor((pos[3 * v] - b.min.x) / cell), iy = Math.floor((pos[3 * v + 1] - b.min.y) / cell), iz = Math.floor((pos[3 * v + 2] - b.min.z) / cell)
    const key = (ix * 65536 + iy) * 65536 + iz
    let id = ids.get(key)
    if (id === undefined) { id = ids.size; ids.set(key, id); sum.push(0, 0, 0); cnt.push(0) }
    sum[3 * id] += pos[3 * v]; sum[3 * id + 1] += pos[3 * v + 1]; sum[3 * id + 2] += pos[3 * v + 2]; cnt[id]++
    tri[v] = id
  }
  const out: number[] = []
  for (let t = 0; t < tri.length; t += 3) {
    const [a, c, d] = [tri[t], tri[t + 1], tri[t + 2]]
    if (a === c || c === d || a === d) continue
    for (const id of [a, c, d]) out.push(sum[3 * id] / cnt[id], sum[3 * id + 1] / cnt[id], sum[3 * id + 2] / cnt[id])
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
  g.computeVertexNormals()
  return g
}

/** Orbitable STL viewer: wireframe, Z-clip (scrub through layers) and an exploded view for tiled parts. */
// the camera survives regenerations so a finished run doesn't reset the user's view
let savedCam: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null

export default function Viewer3D({ parts, plate: metadata, volume, defects }: { parts: Part[]; plate?: PlateMeta | null; volume?: VolumeMeta | null; defects?: MeshMarkers }) {
  const plate = useMemo(() => layoutPlateMeta(metadata), [metadata])
  const host = useRef<HTMLDivElement>(null)
  const sc = useRef<Scene3D | null>(null)
  const [wire, setWire] = useState(false)
  const [showDefects, setShowDefects] = useState(true)
  const [shading, setShading] = useState<'smooth' | 'flat'>('smooth')
  const [frags, setFrags] = useState(false)
  const [detail, setDetail] = useState<'auto' | 'high' | 'low'>('auto')
  const [interacting, setInteracting] = useState(false)
  const [explode, setExplode] = useState(0)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  // the selection to go back to when "only" is clicked a second time on the same part
  const beforeOnly = useRef<{ name: string; hidden: Set<string> } | null>(null)
  const only = (name: string) => {
    const solo = new Set(parts.filter((q) => q.name !== name).map((q) => q.name))
    const isSolo = hidden.size === solo.size && [...solo].every((n) => hidden.has(n))
    if (isSolo && beforeOnly.current?.name === name) { setHidden(beforeOnly.current.hidden); beforeOnly.current = null; return }
    beforeOnly.current = { name, hidden }
    setHidden(solo)
  }
  const [clip, setClip] = useState(1)
  const [layout, setLayout] = useState(true)
  const [status, setStatus] = useState('loading…')
  const [ready, setReady] = useState(0)
  const [dims, setDims] = useState<{ total: string; parts: Record<string, string> }>({ total: '', parts: {} })
  const urls = parts.map((p) => p.url).join('|')
  const tileRe = /_r(\d+)c(\d+)\.stl$/
  const isTile = (n: string) => tileRe.test(n)
  const tiled = !!volume?.parts.length || parts.some((p) => isTile(p.name))
  const colorOf = (i: number) => (parts.length > 1 ? new THREE.Color().setHSL((i * 0.137) % 1, 0.55, 0.62) : new THREE.Color(0xffffff))
  useEffect(() => { beforeOnly.current = null; setHidden(new Set()); setExplode(tiled ? 12 : 0) }, [urls])

  useEffect(() => {
    const el = host.current!
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true })
    } catch (e) {
      const message = `WebGL is unavailable in this browser: ${e instanceof Error ? e.message : String(e)}`
      setStatus(message)
      logAction(message, useStudio.getState().bench ?? '', 'error')
      return
    }
    renderer.localClippingEnabled = true
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x16191e)
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e6)
    camera.up.set(0, 0, 1)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.1))
    const dl = new THREE.DirectionalLight(0xffffff, 1.6)
    dl.position.set(-1, -1.5, 2)
    scene.add(dl)
    el.appendChild(renderer.domElement)
    const controls = new OrbitControls(camera, renderer.domElement)
    let idle: number | null = null
    controls.addEventListener('start', () => setInteracting(true))
    controls.addEventListener('end', () => {
      if (idle) window.clearTimeout(idle)
      idle = window.setTimeout(() => setInteracting(false), 80)
    })
    controls.addEventListener('change', () => { savedCam = { pos: camera.position.clone(), target: controls.target.clone() } })
    const ro = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = el
      renderer.setSize(w, h)
      camera.aspect = w / Math.max(h, 1)
      camera.updateProjectionMatrix()
    })
    ro.observe(el)
    let alive = true
    setStatus('loading…')
    const loader = new STLLoader()
    Promise.all(parts.map((p) => loader.loadAsync(p.url))).then((geos) => {
      if (!alive) return
      const box = new THREE.Box3()
      const group = new THREE.Group()
      const meshes: THREE.Mesh[] = []
      const geoms: Scene3D['geos'] = []
      const centers: THREE.Vector3[] = []
      const boxes: THREE.Box3[] = []
      const tris = geos.reduce((a, g) => a + (g.index ? g.index.count : g.attributes.position.count) / 3, 0)
      const wantLod = tris > 200_000
      geos.forEach((raw, i) => {
        const hi = raw.clone()
        hi.computeVertexNormals()
        if (/^ring_\d+_/.test(parts[i].name)) shadePockets(hi)
        hi.computeBoundingBox()
        const volumePart = volume?.parts.find((p) => p.file === parts[i].name)
        if (!volume || volumePart) box.union(volumePart ? hi.boundingBox!.clone().translate(new THREE.Vector3(...volumePart.origin)) : hi.boundingBox!)
        centers.push(hi.boundingBox!.getCenter(new THREE.Vector3()))
        boxes.push(hi.boundingBox!.clone())
        geoms.push({ hi, lod: wantLod })
        const color = colorOf(i)
        const m = new THREE.Mesh(hi, new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.1 }))
        meshes.push(m)
        group.add(m)
      })
      const center = box.getCenter(new THREE.Vector3())
      group.position.copy(center).negate()
      scene.add(group)
      const r = box.getSize(new THREE.Vector3()).length() / 2
      if (savedCam) {
        camera.position.copy(savedCam.pos)
        controls.target.copy(savedCam.target)
      } else camera.position.set(0, -r * 2.2, r * 1.6)
      controls.update()
      sc.current = { meshes, geos: geoms, centers, boxes, center, box, camera, controls, r }
      setStatus('')
      setReady((n) => n + 1)
      logAction(`3D preview loaded: ${parts.length} part(s), ${tris} triangles`, useStudio.getState().bench ?? '')
    }).catch((e) => {
      if (!alive) return
      const message = `could not load the mesh: ${e instanceof Error ? e.message : String(e)}`
      setStatus(message)
      logAction(message, useStudio.getState().bench ?? '', 'error')
    })
    let raf = 0
    const tick = () => { raf = requestAnimationFrame(tick); controls.update(); renderer.render(scene, camera) }
    tick()
    return () => {
      alive = false
      sc.current?.geos.forEach((g) => { g.hi.dispose(); g.lo?.dispose(); g.sm?.dispose() })
      sc.current = null
      cancelAnimationFrame(raf)
      ro.disconnect()
      renderer.dispose()
      el.replaceChildren()
    }
  }, [urls, volume])

  useEffect(() => {
    const s = sc.current
    if (!s) return
    const low = detail === 'low' || (detail === 'auto' && interacting)
    const zmin = s.box.min.z - s.center.z, h = s.box.max.z - s.box.min.z
    const planes = clip < 1 ? [new THREE.Plane(new THREE.Vector3(0, 0, -1), zmin + clip * h + 1e-4)] : []
    const info = parts.map((p) => p.name.match(tileRe))
    const tiles = info.flatMap((m, i) => (m ? [i] : []))
    // each tile STL sits at its own origin: place it by the summed widths/heights of the tiles before it plus the gap
    const rowSet = [...new Set(tiles.map((i) => +info[i]![1]))].sort((x, y) => x - y)
    const colSet = [...new Set(tiles.map((i) => +info[i]![2]))].sort((x, y) => x - y)
    const colW = new Map<number, number>(), rowH = new Map<number, number>()
    tiles.forEach((i) => {
      const r = +info[i]![1], c = +info[i]![2]
      colW.set(c, Math.max(colW.get(c) ?? 0, s.boxes[i].max.x))
      rowH.set(r, Math.max(rowH.get(r) ?? 0, s.boxes[i].max.y))
    })
    const colX = new Map<number, number>(), rowY = new Map<number, number>()
    let acc = 0
    colSet.forEach((c) => { colX.set(c, acc); acc += colW.get(c)! + explode })
    acc = 0
    ;[...rowSet].reverse().forEach((r) => { rowY.set(r, acc); acc += rowH.get(r)! + explode })
    // loose parts (joiner/extender plates, rods) lay out in a row below the tiles
    let ax = 0
    const ay = -15
    const slabRe = /^ring_(\d+)_/
    const isSlab = (i: number) => !!(tiles.length && plate && slabRe.test(parts[i].name))
    const loose = parts.map((_, i) => i).filter((i) => tiles.length && !info[i] && !isSlab(i)).sort((a, b) => parts[a].name.localeCompare(parts[b].name))
        s.meshes.forEach((m, i) => {
      const mat = m.material as THREE.MeshStandardMaterial
      const g = s.geos[i]
      if (g.fragOn !== frags) {
        if (g.base === undefined) g.base = g.hi.getAttribute('color') as THREE.BufferAttribute | null
        if (frags && g.frag === undefined) g.frag = fragmentColors(g.hi, colorOf(i))
        const use = frags ? g.frag : g.base
        if (use) g.hi.setAttribute('color', use)
        else g.hi.deleteAttribute('color')
        g.sm?.dispose(); g.sm = undefined
        g.lo?.dispose(); g.lo = undefined
        g.fragOn = frags
      }
      mat.color.set(frags && g.frag ? 0xffffff : colorOf(i))
      if (low && g.lod && !g.lo) g.lo = coarse(g.hi)
      // STL triangles are not shared, so plain vertex normals are flat: smooth shading needs normals averaged over gentle edges
      if (shading === 'smooth' && !g.sm && g.hi.attributes.position.count <= 900_000) g.sm = toCreasedNormals(g.hi, Math.PI / 6)
      m.geometry = low && g.lo ? g.lo : shading === 'smooth' && g.sm ? g.sm : g.hi
      mat.vertexColors = !!m.geometry.getAttribute('color')
      mat.wireframe = wire
      mat.flatShading = shading === 'flat'
      mat.clippingPlanes = planes
      mat.side = clip < 1 || defects ? THREE.DoubleSide : THREE.FrontSide
      mat.needsUpdate = true
      m.visible = !hidden.has(parts[i].name)
      if (volume) {
        const part = volume.parts.find((entry) => entry.file === parts[i].name)
        if (part) {
          const pos = new THREE.Vector3(...part.origin)
          const direction = new THREE.Vector3(...part.origin).add(new THREE.Vector3(...part.size).multiplyScalar(0.5)).sub(s.center)
          if (direction.lengthSq() > 0) pos.add(direction.normalize().multiplyScalar(explode))
          m.position.copy(pos)
        } else {
          const sz = s.boxes[i].getSize(new THREE.Vector3())
          m.position.set(s.box.min.x + ax - s.boxes[i].min.x, s.box.min.y - 15 - sz.y - s.boxes[i].min.y, s.box.min.z - s.boxes[i].min.z)
          ax += sz.x + 8
        }
        return
      }
      const t = info[i]
      if (t) m.position.set(colX.get(+t[2])!, rowY.get(+t[1])!, 0)
      else if (isSlab(i)) {
        // margin slabs are modelled in the plate frame: sit them round the tiles, moving outward with the spacing
        const pl = plate!
        const lox = Math.min(...pl.parts.map((q) => q.origin[0])), loy = Math.min(...pl.parts.map((q) => q.origin[1]))
        const n = +parts[i].name.match(slabRe)![1]
        const c = s.centers[i]
        const near = (axis: 0 | 1) => {
          let bd = Infinity, shift = 0
          for (const q of pl.parts) {
            const mt = q.file.match(tileRe)
            if (!mt) continue
            const o = q.origin[axis], len = q.size[axis], v = axis ? c.y : c.x
            const dist = Math.max(o - v, v - (o + len), 0)
            if (dist < bd) { bd = dist; shift = (axis ? rowY.get(+mt[1])! : colX.get(+mt[2])!) - (o - (axis ? loy : lox))
            }
          }
          return shift
        }
        const outward = (v: number, lo: number, len: number) => (v < lo ? -n * explode : v > lo + len ? n * explode : 0)
        m.position.set(-lox + near(0) + outward(c.x, lox, pl.w), -loy + near(1) + outward(c.y, loy, pl.h), 0)
      } else if (tiles.length) m.position.set(0, 0, 0)
      else m.position.set((s.centers[i].x - s.center.x) * explode / 12, (s.centers[i].y - s.center.y) * explode / 12, 0)
    })
    const fmt = (x: number, y: number, z: number) => `${x.toFixed(1)} × ${y.toFixed(1)} × ${z.toFixed(1)} mm`
    const partDims: Record<string, string> = {}
    s.boxes.forEach((b, i) => { const d = b.getSize(new THREE.Vector3()); partDims[parts[i].name] = fmt(d.x, d.y, d.z) })
    let total: string
    if (tiles.length && !volume) {
      // assembled plate: tiles side by side without spacing
      const zmax = Math.max(...tiles.map((i) => s.boxes[i].getSize(new THREE.Vector3()).z))
      let tw = [...colW.values()].reduce((a, b) => a + b, 0), th = [...rowH.values()].reduce((a, b) => a + b, 0)
      const slabs = parts.map((_, i) => i).filter(isSlab)
      if (slabs.length && plate) {
        // the margin slabs grow the assembled size on every side they reach past the plate
        const lox = Math.min(...plate.parts.map((q) => q.origin[0])), loy = Math.min(...plate.parts.map((q) => q.origin[1]))
        const x0 = Math.min(lox, ...slabs.map((i) => s.boxes[i].min.x)), x1 = Math.max(lox + plate.w, ...slabs.map((i) => s.boxes[i].max.x))
        const y0 = Math.min(loy, ...slabs.map((i) => s.boxes[i].min.y)), y1 = Math.max(loy + plate.h, ...slabs.map((i) => s.boxes[i].max.y))
        tw += x1 - x0 - plate.w
        th += y1 - y0 - plate.h
      }
      total = fmt(tw, th, zmax)
    } else {
      const d = s.box.getSize(new THREE.Vector3())
      total = fmt(d.x, d.y, d.z)
    }
    setDims((o) => (o.total === total && JSON.stringify(o.parts) === JSON.stringify(partDims) ? o : { total, parts: partDims }))
    loose.forEach((i) => {
      const sz = s.boxes[i].getSize(new THREE.Vector3())
      s.meshes[i].position.set(ax + sz.x / 2 - s.centers[i].x, ay - sz.y / 2 - s.centers[i].y, -s.boxes[i].min.z)
      ax += sz.x + 8
    })
  }, [wire, frags, shading, detail, interacting, explode, clip, ready, hidden, plate, volume, defects])

  useEffect(() => {
    const mesh = sc.current?.meshes[0]
    if (!mesh || !defects || !showDefects) return
    const lines = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(defects.segments.flatMap((s) => s.map((p) => new THREE.Vector3(...p)))),
      new THREE.LineBasicMaterial({ color: 0xff4040, depthTest: false }),
    )
    const points = new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(defects.points.map((p) => new THREE.Vector3(...p))),
      new THREE.PointsMaterial({ color: 0xffbb33, size: 6, sizeAttenuation: false, depthTest: false }),
    )
    lines.renderOrder = points.renderOrder = 10
    mesh.add(lines, points)
    return () => {
      mesh.remove(lines, points)
      lines.geometry.dispose(); lines.material.dispose()
      points.geometry.dispose(); points.material.dispose()
    }
  }, [ready, defects, showDefects])

  // seams, connectors, pads, holes and joiner lines drawn on each tile, so they follow it as the spacing changes
  useEffect(() => {
    const s = sc.current
    if (!s || !plate) return
    const made: { owner: THREE.Object3D; obj: THREE.Object3D }[] = []
    const mat = (c: number) => new THREE.LineBasicMaterial({ color: c, depthTest: false, transparent: true })
    const seamMat = mat(0xffc400), connMat = mat(0x4fc3f7), padMat = mat(0x66ff66), holeMat = mat(0xff6e6e), joinMat = mat(0xd081ff)
    const ring = (cx: number, cy: number, r: number, z: number, m: THREE.Material) => {
      const pts: THREE.Vector3[] = []
      for (let i = 0; i < 40; i++) pts.push(new THREE.Vector3(cx + r * Math.cos((i / 40) * 2 * Math.PI), cy + r * Math.sin((i / 40) * 2 * Math.PI), z))
      return new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), m)
    }
    const poly = (pts: [number, number][], z: number, m: THREE.Material) => new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts.map(([x, y]) => new THREE.Vector3(x, y, z))), m)
    const seg = (a: [number, number], b: [number, number], z: number, m: THREE.Material) => new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a[0], a[1], z), new THREE.Vector3(b[0], b[1], z)]), m)
    const lox = Math.min(...plate.parts.map((p) => p.origin[0])), loy = Math.min(...plate.parts.map((p) => p.origin[1]))
    const hix = lox + plate.w, hiy = loy + plate.h
    parts.forEach((p, i) => {
      const t = plate.parts.find((q) => q.file === p.name)
      if (!t) return
      const [ox, oy] = t.origin, [w, h] = t.size
      const z = s.boxes[i].max.z + 0.05
      const add = (obj: THREE.Object3D) => { s.meshes[i].add(obj); made.push({ owner: s.meshes[i], obj }) }
      const near = (v: number, edge: number) => Math.abs(v - edge) < 0.01
      // only the borders that are seams, not the outer edge of the plate
      const edges: [boolean, [number, number], [number, number]][] = [
        [!near(oy, loy), [0, 0], [w, 0]], [!near(oy + h, hiy), [0, h], [w, h]],
        [!near(ox, lox), [0, 0], [0, h]], [!near(ox + w, hix), [w, 0], [w, h]],
      ]
      edges.forEach(([on, a, b]) => on && add(seg(a, b, z, seamMat)))
      const inside = (x: number, y: number) => x >= ox && x <= ox + w && y >= oy && y <= oy + h
      for (const c of plate.connectors ?? []) {
        const x0 = Math.max(c[0], ox), y0 = Math.max(c[1], oy), x1 = Math.min(c[2], ox + w), y1 = Math.min(c[3], oy + h)
        if (x0 < x1 && y0 < y1) add(poly([[x0 - ox, y0 - oy], [x1 - ox, y0 - oy], [x1 - ox, y1 - oy], [x0 - ox, y1 - oy]], z, connMat))
      }
      for (const q of plate.pads ?? []) if (inside(q.x, q.y)) add(ring(q.x - ox, q.y - oy, q.r, z, padMat))
      for (const q of plate.holes ?? []) if (inside(q.x, q.y)) add(ring(q.x - ox, q.y - oy, q.r, z, holeMat))
      for (const j of plate.joins ?? []) {
        // the joiner plate spans a seam: draw its line, clipped to this tile
        let t0 = 0, t1 = 1
        for (const [k, lo, hi] of [[0, ox, ox + w], [1, oy, oy + h]] as const) {
          const d = j.b[k] - j.a[k]
          if (Math.abs(d) < 1e-9) { if (j.a[k] < lo || j.a[k] > hi) t1 = -1; continue }
          const [u, v] = [(lo - j.a[k]) / d, (hi - j.a[k]) / d]
          t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v))
        }
        if (t0 < t1) {
          const at = (t: number): [number, number] => [j.a[0] + (j.b[0] - j.a[0]) * t - ox, j.a[1] + (j.b[1] - j.a[1]) * t - oy]
          add(seg(at(t0), at(t1), z, joinMat))
        }
      }
    })
    made.forEach((m) => { m.obj.visible = layout })
    return () => made.forEach((m) => { m.owner.remove(m.obj); (m.obj as THREE.Line).geometry?.dispose() })
  }, [ready, plate, layout])

  // frame the parts once when there is no earlier camera; after that the camera only moves when the user moves it
  const fitRef = useRef(-1)
  const hadCam = useRef(savedCam !== null)
  useEffect(() => {
    const s = sc.current
    if (!s) return
    if (fitRef.current !== -1 || hadCam.current) return
    fitRef.current = explode
    const b = new THREE.Box3()
    s.meshes.forEach((m) => { if (m.visible) { m.updateMatrixWorld(true); b.union(new THREE.Box3().setFromObject(m)) } })
    if (b.isEmpty()) return
    const c = b.getCenter(new THREE.Vector3()), R = b.getSize(new THREE.Vector3()).length() / 2
    const dir = s.camera.position.clone().sub(s.controls.target)
    if (dir.length() < 1e-6) return
    const d = Math.max(R * 2.8, s.r * 0.5)
    s.controls.target.copy(c)
    s.camera.position.copy(c).add(dir.setLength(d))
    s.controls.update()
  }, [ready])

  const view = (v: 'iso' | 'top' | 'bottom' | 'left' | 'right') => {
    const s = sc.current
    if (!s) return
    const e = s.r * 0.001, d = s.r * 3
    const pos: Record<string, [number, number, number]> = {
      iso: [0, -s.r * 2.2, s.r * 1.6], top: [0, -e, d], bottom: [0, -e, -d], left: [-d, 0, e], right: [d, 0, e],
    }
    s.camera.position.set(...pos[v])
    s.controls.target.set(0, 0, 0)
    s.controls.update()
  }
  return (
    <div className="v3">
      <div className="v3bar">
        <button onClick={() => view('iso')}>Iso</button>
        <button onClick={() => view('top')}>Top</button>
        <button onClick={() => view('bottom')}>Bottom</button>
        <button onClick={() => view('left')}>Left</button>
        <button onClick={() => view('right')}>Right</button>
        <label><input type="checkbox" checked={wire} onChange={(e) => setWire(e.target.checked)} /> wireframe</label>
        {defects && <label><input type="checkbox" checked={showDefects} onChange={(e) => setShowDefects(e.target.checked)} /> show defects ({defects.total}{defects.truncated ? ', markers limited' : ''})</label>}
        <label title="Colour every loose piece of each part apart from its largest one"><input type="checkbox" checked={frags} onChange={(e) => setFrags(e.target.checked)} /> colour fragments</label>
        <label>shading <select value={shading} onChange={(e) => setShading(e.target.value as 'smooth' | 'flat')}><option value="smooth">smooth</option><option value="flat">flat</option></select></label>
        <label>detail <select value={detail} onChange={(e) => setDetail(e.target.value as 'auto' | 'high' | 'low')}><option value="auto">auto</option><option value="high">high</option><option value="low">low</option></select></label>
        {plate && <label title="seams (yellow), connectors (blue), pads (green), holes (red), joiner plates (purple)"><input type="checkbox" checked={layout} onChange={(e) => setLayout(e.target.checked)} /> layout</label>}
        <label>layers up to <input type="range" min={0.01} max={1} step={0.01} value={clip} onChange={(e) => setClip(+e.target.value)} /></label>
        {parts.length > 1 && <label>{tiled ? 'spacing (mm)' : 'explode'} <input type="range" min={0} max={tiled ? 150 : 12} step={tiled ? 1 : 0.25} value={explode} onChange={(e) => setExplode(+e.target.value)} /></label>}
        <span className="mut">{parts.length > 1 ? `${parts.length} parts` : ''}</span>
      </div>
      {defects && <details className="mesh-legend"><summary>Defect markers · source coordinates</summary>
        <p className="mut" role="note">Source coordinates (before scaling). Red: boundary, non-manifold or winding-conflict edges. Amber: degenerate or duplicate faces. Markers remain visible through the surface.{defects.truncated ? ' Showing at most 2,000 face markers and 2,000 edge markers.' : ''}</p>
      </details>}
      <div className="v3main">
        <div className="v3host">
          <div className="viewer" ref={host} />
          {status && <div className="v3status">{status}</div>}
          {dims.total && !status && <div className="v3dims" title="width × depth × height of the model">{tiled ? 'Assembled' : parts.length > 1 ? 'Overall' : 'Size'}: <b>{dims.total}</b></div>}
        </div>
        {parts.length > 1 && (
          <aside className="v3parts">
            <div className="v3parts-head"><b>Files</b><button onClick={() => setHidden(new Set())}>all</button><button onClick={() => setHidden(new Set(parts.map((p) => p.name)))}>none</button></div>
            {parts.map((p, i) => (
              <div key={p.name} className={hidden.has(p.name) ? 'v3part off' : 'v3part'}>
                <label title={p.name}><input type="checkbox" checked={!hidden.has(p.name)} onChange={() => setHidden((h) => { const n = new Set(h); n.has(p.name) ? n.delete(p.name) : n.add(p.name); return n })} />
                  <i style={{ background: `#${colorOf(i).getHexString()}` }} />{p.name.replace(/\.stl$/, '')}</label>
                {dims.parts[p.name] && <span className="v3size">{dims.parts[p.name]}</span>}
                <button title="show only this part" onClick={() => only(p.name)}>only</button>
                <a className="btn" href={p.url} download={p.name.endsWith('.stl') ? p.name : `${p.name}.stl`} title="download this STL">⬇</a>
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  )
}
