import { useRef, useState } from 'react'
import type { ColourRegionsInfo } from './colourRegions'

export default function RegionView({ info, selected, onSelect, pattern, onPhaseMove }: {
  info: ColourRegionsInfo; selected: string[]; onSelect: (colour: string, additive?: boolean) => void; pattern?: string
  onPhaseMove?: (dx: number, dy: number) => void
}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const svg = useRef<SVGSVGElement>(null)
  const [phaseDelta, setPhaseDelta] = useState<{ x: number; y: number }>()
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean; phase: boolean }>()
  const dragged = useRef(false)
  const width = info.width / zoom, height = info.height / zoom
  return <div className="region-view">
    <div className="region-tools" role="group" aria-label="Artwork zoom">
      <button onClick={() => setZoom(Math.max(1, zoom / 1.4))} aria-label="Zoom out">−</button>
      <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}>Fit artwork</button>
      <button onClick={() => setZoom(Math.min(32, zoom * 1.4))} aria-label="Zoom in">+</button>
      <span>{Math.round(zoom * 100)}% · drag to pan · click a colour to select{onPhaseMove && ' · Alt-drag to move selected pattern origin'}</span>
      {phaseDelta && <span role="status">Origin move {phaseDelta.x.toFixed(2)}, {phaseDelta.y.toFixed(2)} mm · release to apply</span>}
    </div>
    <svg ref={svg} role="group" aria-label={pattern ? 'Vector pattern artwork' : 'Vector colour regions'}
      viewBox={`${pan.x} ${pan.y} ${width} ${height}`}
      onWheel={(e) => { e.preventDefault(); setZoom((z) => Math.min(32, Math.max(1, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)))) }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        dragged.current = false
        drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false, phase: !!onPhaseMove && e.altKey }
      }}
      onPointerMove={(e) => {
        const d = drag.current, box = svg.current?.getBoundingClientRect()
        if (!d || !box) return
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
          d.moved = true
          dragged.current = true
          svg.current?.setPointerCapture(e.pointerId)
        }
        if (d.moved) {
          const scale = Math.max(width / box.width, height / box.height)
          if (d.phase) setPhaseDelta({ x: (e.clientX - d.x) * scale * info.width_mm / info.width, y: (e.clientY - d.y) * scale * info.height_mm / info.height })
          else setPan({ x: d.px - (e.clientX - d.x) * scale, y: d.py - (e.clientY - d.y) * scale })
        }
      }}
      onPointerUp={() => {
        if (drag.current?.phase && drag.current.moved && phaseDelta) onPhaseMove?.(phaseDelta.x, phaseDelta.y)
        drag.current = undefined
        setPhaseDelta(undefined)
      }}
      onPointerCancel={() => { drag.current = undefined; setPhaseDelta(undefined) }}
      onLostPointerCapture={() => { drag.current = undefined; setPhaseDelta(undefined) }}>
      <rect width={info.width} height={info.height} fill="white" />
      {pattern && <image href={pattern} width={info.width} height={info.height} preserveAspectRatio="none" />}
      {info.regions.map((r, i) => <path key={i} d={r.path} fill={pattern ? 'transparent' : r.colour} fillRule="evenodd"
        role="button" tabIndex={0} aria-label={`Select colour ${r.colour}`} aria-pressed={selected.includes(r.colour)}
        onClick={(e) => { if (!dragged.current) onSelect(r.colour, e.shiftKey || e.ctrlKey || e.metaKey) }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r.colour, e.shiftKey) } }} />)}
      {info.regions.filter((r) => selected.includes(r.colour)).map((r, i) => <path key={`selection-${i}`}
        d={r.path} fill="#29b6f633" fillRule="evenodd" stroke="#009dff" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
    </svg>
    <p className="mut">{pattern ? 'Vector paint openings' : 'Authoritative vector colour boundaries'} · artwork {info.width_mm.toFixed(1)} × {info.height_mm.toFixed(1)} mm</p>
  </div>
}
