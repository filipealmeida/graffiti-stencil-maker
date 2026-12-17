import { useEffect, useState, type ReactNode } from 'react'
import { api, type NodeType } from './api'
import { Field } from './ParamForm'
import { assignColour, mergeColours, parseColourMap, type ColourRegionsInfo, type PatternOverrides } from './colourRegions'
import { reportError, useStudio, type StudioNode } from './store'

export const isColourWorkflow = (type: string) => type === 'colour_regions' || type === 'vector_tone_patterns'

export default function ColourRegionPanel({ node, type, info, selected, onSelect, before }: {
  node: StudioNode; type: NodeType; info: ColourRegionsInfo | null; selected: string[]
  onSelect: (colour: string, additive?: boolean) => void; before?: ReactNode
}) {
  const setParam = useStudio((s) => s.setParam)
  const showHelp = useStudio((s) => s.showHelp)
  const setShowHelp = useStudio((s) => s.setShowHelp)
  const run = useStudio((s) => s.runs[node.id])
  const patternEdge = useStudio((s) => s.edges.find((e) => e.target === node.id && e.targetHandle === 'pattern'))
  const patternKey = useStudio((s) => patternEdge ? s.runs[patternEdge.source]?.key : undefined)
  const [linkedPattern, setLinkedPattern] = useState<PatternOverrides>({})
  const [diagnostics, setDiagnostics] = useState<{ colours?: { colour: string; member_mm: number; paint_coverage_pct: number; cutout_components: number }[]; unused_assignments?: string[] } | null>(null)
  useEffect(() => {
    let active = true
    setLinkedPattern({})
    if (patternKey) api.info(patternKey, patternEdge?.sourceHandle ?? 'pattern').then((value) => {
      if (active && value.kind === 'pattern') {
        const { kind: _, ...params } = value
        // The value's kind identifies its port type; pattern_kind names the lattice.
        setLinkedPattern({ ...params, ...(typeof value.pattern_kind === 'string' ? { kind: value.pattern_kind } : {}) })
      }
    }).catch((error) => { if (active) reportError(`Could not read reusable pattern: ${error}`, node.id) })
    return () => { active = false }
  }, [patternKey, patternEdge?.sourceHandle])
  useEffect(() => {
    let active = true
    setDiagnostics(null)
    if (type.id === 'vector_tone_patterns' && run?.key) api.info(run.key, 'diagnostics').then((value) => {
      if (active) setDiagnostics(value)
    }).catch((error) => { if (active) reportError(`Could not read vector pattern diagnostics: ${error}`, node.id) })
    return () => { active = false }
  }, [type.id, run?.key])
  const [target, setTarget] = useState('')
  const build = type.id === 'colour_regions'
  const colour = selected[0]
  const assignments = parseColourMap<PatternOverrides>(node.data.params.assignments)
  const override = colour && assignments[colour] && typeof assignments[colour] === 'object' ? assignments[colour] : {}
  const available = info?.colours ?? []
  const mergeTarget = available.some((c) => c.id === target) ? target : available[0]?.id ?? ''
  const globalFields = type.params.filter((p) => p.name !== 'merges' && p.name !== 'assignments' && p.kind !== 'text')
  const relevant = (name: string, values: PatternOverrides) => {
    const coverage = (values.size_mode ?? linkedPattern.size_mode ?? node.data.params.size_mode ?? type.params.find((p) => p.name === 'size_mode')?.default ?? 'member width') === 'paint coverage'
    if (name === 'member_mm') return !coverage
    if (name === 'coverage_pct') return coverage
    if (name === 'rim_mm') return (values.boundary ?? linkedPattern.boundary ?? node.data.params.boundary ?? type.params.find((p) => p.name === 'boundary')?.default ?? 'exact clip') === 'boundary rim'
    return true
  }
  const update = (patch: PatternOverrides | null) => {
    if (colour) setParam(node.id, 'assignments', assignColour(node.data.params.assignments, colour, patch))
  }
  const mode = override.kind ?? linkedPattern.kind ?? node.data.params.default_kind ?? 'auto'
  const choices = type.params.find((p) => p.name === 'default_kind')?.choices ?? []
  const patternKinds = choices.filter((kind) => !['auto', 'solid', 'empty'].includes(kind))
  const achieved = diagnostics?.colours?.find((c) => c.colour === colour)
  return <div className={`colour-region-panel${showHelp ? ' show-help' : ''}`}>
    <p className="mut doc">{type.doc}</p>
    <button className="help-toggle" aria-pressed={showHelp} onClick={() => setShowHelp(!showHelp)}>
      {showHelp ? 'Hide help' : 'Show help'}
    </button>
    {before}
    <h3>{build ? 'Select colours to merge' : 'Colour treatment'}</h3>
    <p className="mut">{build ? 'Click palette colours to select several. Shift-click artwork to add colours.' : 'Click the artwork or a palette colour to edit every region of that colour.'}</p>
    <div className="region-palette" role="group" aria-label="Region colours">
      {available.map((c) => <button key={c.id} aria-pressed={selected.includes(c.id)} onClick={() => onSelect(c.id, build)}
        aria-label={`Select colour ${c.id}`} title={`${c.area_mm2.toFixed(2)} mm² · ${c.regions} regions`}>
        <span className="tone-swatch" style={{ backgroundColor: c.hex }} />{c.hex}<small>{c.area_mm2.toFixed(1)} mm² · {c.regions} regions</small>
      </button>)}
    </div>
    {!info && <p className="mut">Run Build colour regions to select vector colours.</p>}
    {build ? <>
      <label className="row">Merge target<select aria-label="Merge target" value={mergeTarget} onChange={(e) => setTarget(e.target.value)}>
        {available.map((c) => <option key={c.id} value={c.id}>{c.hex}</option>)}
      </select><small className="help">Choose the colour that selected regions will be merged into.</small></label>
      <button className="btn" disabled={!selected.some((c) => c !== mergeTarget) || !mergeTarget}
        onClick={() => setParam(node.id, 'merges', mergeColours(node.data.params.merges, selected, mergeTarget))}>Merge selected into target</button>
      {!!node.data.params.merges && <button className="btn" onClick={() => setParam(node.id, 'merges', '')}>Reset merges</button>}
      <p className="mut">Merges are saved in the project by hex colour ID. Changing the colour count may produce new IDs.</p>
      {globalFields.filter((p) => !(node.data.params.mode === 'preserve shading' && ['flatten', 'edge_sensitivity'].includes(p.name))).map((p) => <Field key={p.name} p={p} value={node.data.params[p.name] ?? p.default} nodeType={type.id} onChange={(v) => setParam(node.id, p.name, v)} />)}
    </> : <>
      {colour && <fieldset><legend>Selected {colour}</legend>
        <label className="row">Treatment<select aria-label="Colour treatment" value={['auto', 'solid', 'empty'].includes(String(mode)) ? mode : 'pattern'}
          onChange={(e) => update({ kind: e.target.value === 'pattern' ? patternKinds[0] ?? 'lines' : e.target.value })}>
          <option value="auto">Automatic</option><option value="solid">Open to paint</option><option value="empty">Keep material</option><option value="pattern">Pattern</option>
        </select></label>
        {mode === 'auto' && <p className="mut">Automatic: darkest opens to paint, lightest keeps material, middle colours use a lattice.</p>}
        {!['solid', 'empty'].includes(String(mode)) && <>
          <label className="row">Pattern kind<select aria-label="Pattern kind" value={mode === 'auto' ? '' : mode}
            onChange={(e) => update({ kind: e.target.value })}>
            <option value="" disabled>Automatic lattice</option>{patternKinds.map((kind) => <option key={kind}>{kind}</option>)}
          </select></label>
        </>}
        {mode !== 'empty' && globalFields.filter((p) => p.name !== 'default_kind' && relevant(p.name, override)
          && (mode !== 'solid' || ['boundary', 'rim_mm'].includes(p.name))).map((p) => <Field key={p.name} p={p}
          value={override[p.name] ?? linkedPattern[p.name] ?? node.data.params[p.name] ?? p.default} nodeType={type.id}
          onChange={(v) => update({ [p.name]: v as string | number })} />)}
        <button className="btn" onClick={() => update({ kind: 'auto' })}>Use automatic treatment</button>
        <button className="btn" disabled={!assignments[colour]} onClick={() => update(null)}>Reset colour to defaults</button>
        {achieved && <p className="mut" aria-live="polite">{run?.stale ? 'Previous result: ' : ''}Achieved clipped paint coverage: {achieved.paint_coverage_pct.toFixed(1)}% · member {achieved.member_mm.toFixed(3)} mm · {achieved.cutout_components} opening components</p>}
      </fieldset>}
      {patternEdge && <p className="mut">A reusable pattern supplies lattice kind, cell, member, rotation and origin. Colour overrides take precedence. <button className="btn" onClick={() => useStudio.getState().openBench(patternEdge.source)}>Edit reusable pattern</button></p>}
      <details><summary>Default pattern settings</summary>
        {globalFields.filter((p) => relevant(p.name, {}) && !(patternEdge && ['default_kind', 'cell_mm', 'member_mm', 'angle', 'phase_x_mm', 'phase_y_mm'].includes(p.name))).map((p) => <Field key={p.name} p={p} value={node.data.params[p.name] ?? p.default} nodeType={type.id} onChange={(v) => setParam(node.id, p.name, v)} />)}
      </details>
      {!!diagnostics?.unused_assignments?.length && <p className="mut">{diagnostics.unused_assignments.length} saved colour overrides no longer match the palette.</p>}
      {!!node.data.params.assignments && <button className="btn" onClick={() => setParam(node.id, 'assignments', '')}>Reset all colour overrides</button>}
      <p className="mut help">Cell and member sizes are physical millimetres. Paint coverage mode solves member width on a canonical cell; clipping can change achieved coverage. The preview shows vector paint openings, not a raster approximation.</p>
      <p className="mut">Exact clipping can leave loose pieces. Inspect the downstream Vector stencil, add Bridges where needed, and validate the final mesh before printing. A vector preview does not guarantee a connected or manifold stencil.</p>
    </>}
  </div>
}
