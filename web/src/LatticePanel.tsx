import type { NodeType } from './api'
import { useStudio, type StudioNode } from './store'
import { tonePalette } from './tonePalette'
import { assignColour, parseColourMap, type PatternOverrides } from './colourRegions'

function LatticeGrid({ patterns, catalogue, selected, target, disabled, onChoose }: {
  patterns: string[]; catalogue: string[]; selected: string; target: string; disabled?: boolean; onChoose: (name: string) => void
}) {
  const start = catalogue.indexOf('empty')
  const basic = start < 0 ? [] : catalogue.slice(1, start + 1)
  const lattices = start < 0 ? [] : catalogue.slice(start + 1)
  const sprite = [...lattices, ...basic]
  const rows = Math.ceil(sprite.length / 7)
  return <div className="lattice-grid">
    {patterns.map((name) => {
      const i = sprite.indexOf(name)
      return <button key={name} className="lattice-option" aria-pressed={selected === name} disabled={disabled}
        aria-label={`Apply ${name} to ${target}`} onClick={() => onChoose(name)}>
        {i >= 0 && <span className="lattice-thumb" aria-hidden="true" style={{
          backgroundImage: 'url("./lattices.png")',
          backgroundSize: `${7 * 100}% ${rows * 100}%`,
          backgroundPosition: `${(i % 7) * 100 / 6}% ${rows > 1 ? Math.floor(i / 7) * 100 / (rows - 1) : 0}%`,
        }} />}
        <span>{name}</span>
      </button>
    })}
  </div>
}

export default function LatticePanel({ node, type, target, onTargetChange }: { node: StudioNode; type: NodeType; target: string; onTargetChange: (target: string) => void }) {
  const setParam = useStudio((s) => s.setParam)
  const runKey = useStudio((s) => s.runs[node.id]?.key)
  const palette = tonePalette(node, runKey)
  const choices = type.params.find((p) => p.name === 'lattice_default')?.choices ?? []
  const start = choices.indexOf('empty')
  const basic = start < 0 ? [] : choices.slice(1, start + 1)
  const lattices = start < 0 ? [] : choices.slice(start + 1)
  const patterns = [...basic, ...lattices]
  const visibleTarget = target !== 'default' && palette && Number(target) > palette.length ? 'default' : target
  const slot = visibleTarget === 'default' ? undefined : palette?.[Number(visibleTarget) - 1]?.slot ?? Number(visibleTarget)
  const field = slot === undefined ? 'lattice_default' : `lattice_kind_${slot}`
  const selected = String(node.data.params[field] ?? 'auto')
  const choose = (kind: string) => {
    setParam(node.id, field, kind)
  }
  return (
    <aside className="bench-lattices" id="lattice-picker" aria-label="Lattice patterns">
      <h3>Lattice patterns</h3>
      <p className="mut">Examples use 25% paint coverage, except checker, solid and empty. Choose a pattern to apply it.</p>
      <label className="lattice-target">Apply to
        <select value={visibleTarget} onChange={(e) => onTargetChange(e.target.value)}>
          <option value="default">Default for all colours</option>
          {Array.from({ length: palette?.length ?? 10 }, (_, i) => <option key={i} value={String(i + 1)}>Colour {i + 1}{palette ? ` (${palette[i].hex})` : ''}</option>)}
        </select>
      </label>
      <button className="btn lattice-auto" aria-pressed={selected === 'auto'} onClick={() => choose('auto')}>Automatic</button>
      {patterns.length === 0 && <p className="err">Lattice catalogue is unavailable. Rebuild the engine.</p>}
      <LatticeGrid patterns={patterns} catalogue={choices} selected={selected}
        target={visibleTarget === 'default' ? 'default' : `colour ${visibleTarget}`} onChoose={choose} />
    </aside>
  )
}

export function VectorLatticePanel({ node, type, colour, colours, onSelect, linkedKind }: {
  node: StudioNode; type: NodeType; colour?: string; colours: { id: string; hex: string }[]
  onSelect: (colour: string) => void; linkedKind?: unknown
}) {
  const setParam = useStudio((s) => s.setParam)
  const catalogue = useStudio((s) => s.types.tone_patterns?.params.find((p) => p.name === 'lattice_default')?.choices ?? [])
  const patterns = (type.params.find((p) => p.name === 'default_kind')?.choices ?? [])
    .filter((name) => !['auto', 'solid', 'empty'].includes(name))
  const assignment = colour ? parseColourMap<PatternOverrides>(node.data.params.assignments)[colour] : undefined
  const selected = colour ? String(assignment?.kind ?? linkedKind ?? node.data.params.default_kind ?? 'auto') : ''
  const choose = (kind: string) => {
    if (colour) setParam(node.id, 'assignments', assignColour(node.data.params.assignments, colour, { kind }))
  }
  return <aside className="bench-lattices" id="lattice-picker" aria-label="Lattice patterns">
    <h3>Lattice patterns</h3>
    <p className="mut">Illustrative raster examples, not the current vector settings. See the artwork preview for the result.</p>
    <label className="lattice-target">Apply to
      <select value={colour ?? ''} onChange={(e) => onSelect(e.target.value)}>
        <option value="" disabled>Select a colour</option>
        {colours.map((c) => <option key={c.id} value={c.id}>{c.hex}</option>)}
      </select>
    </label>
    {colour && <p className="mut"><span className="tone-swatch" style={{ backgroundColor: colour }} /> {colour}</p>}
    {(!catalogue.length || !patterns.length) && <p className="err">Lattice catalogue is unavailable. Rebuild the engine.</p>}
    <LatticeGrid patterns={patterns} catalogue={catalogue} selected={selected} target={`colour ${colour ?? ''}`}
      disabled={!colour} onChoose={choose} />
  </aside>
}
