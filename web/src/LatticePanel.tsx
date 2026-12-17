import type { NodeType } from './api'
import { useStudio, type StudioNode } from './store'
import { tonePalette } from './tonePalette'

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
  const rows = Math.ceil(patterns.length / 7)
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
      <div className="lattice-grid">
        {patterns.map((name, position) => {
          const i = position < basic.length ? lattices.length + position : position - basic.length
          return (
            <button key={name} className="lattice-option" aria-pressed={selected === name}
              aria-label={`Apply ${name} to ${visibleTarget === 'default' ? 'default' : `colour ${visibleTarget}`}`}
              onClick={() => choose(name)}>
              <span className="lattice-thumb" aria-hidden="true" style={{
                backgroundImage: 'url("./lattices.png")',
                backgroundSize: `${7 * 100}% ${rows * 100}%`,
                backgroundPosition: `${(i % 7) * 100 / 6}% ${Math.floor(i / 7) * 100 / (rows - 1)}%`,
              }} />
              <span>{name}</span>
            </button>
          )
        })}
      </div>
    </aside>
  )
}
