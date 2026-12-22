import { Fragment, useEffect, useId, useState, type ReactNode } from 'react'
import { api, type NodeType, type ParamDef } from './api'
import { reportError, SHARED_FIT, useStudio, type StudioNode } from './store'
import SystemFont from './SystemFont'
import { helpFor, plainLabel, unitOf } from './help'
import { tonePalette } from './tonePalette'

const same = (a: unknown, b: unknown) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9)

/** A number box beside the slider: typing commits values in range at once, and the value is clamped when the box loses focus. */
function NumberBox({ p, value, onChange }: { p: ParamDef; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => { if (parseFloat(draft) !== value) setDraft(String(value)) }, [value])
  const inRange = (v: number) => Number.isFinite(v) && v >= (p.min ?? -Infinity) && v <= (p.max ?? Infinity)
  return (
    <input
      className="numbox" type="number" min={p.min} max={p.max} step={p.step} value={draft} aria-label={plainLabel(p.label)}
      onChange={(e) => { setDraft(e.target.value); const v = parseFloat(e.target.value); if (inRange(v)) onChange(v) }}
      onBlur={() => {
        const v = parseFloat(draft)
        const c = Number.isFinite(v) ? Math.min(p.max ?? v, Math.max(p.min ?? v, v)) : value
        setDraft(String(c))
        if (c !== value) onChange(c)
      }}
    />
  )
}

function Reset({ p, value, onChange }: { p: ParamDef; value: unknown; onChange: (v: unknown) => void }) {
  if (same(value, p.default)) return null
  const text = `Reset ${plainLabel(p.label)} to ${String(p.default)}`
  return <button className="reset" title={`Reset to ${String(p.default)}`} aria-label={text} onClick={(e) => { e.preventDefault(); onChange(p.default) }}>↺</button>
}

/** The one-line reason behind a setting: a tooltip on the whole row and a line that shows on hover or focus. */
function Help({ p, id, nodeType }: { p: ParamDef; id: string; nodeType: string }) {
  const text = helpFor(nodeType, p.name)
  return text ? <small className="help" id={id}>{text}</small> : null
}

export function Field({ p, value, onChange, nodeType }: { p: ParamDef; value: unknown; onChange: (v: unknown) => void; nodeType: string }) {
  const hid = `help-${useId()}`
  const fieldId = `field-${useId()}`
  const help = helpFor(nodeType, p.name)
  const tip = {}
  const desc = help ? { 'aria-describedby': hid } : {}
  if (p.kind === 'bool')
    return <label className="row chk" {...tip}><input type="checkbox" aria-label={plainLabel(p.label)} checked={!!value} onChange={(e) => onChange(e.target.checked)} {...desc} />{plainLabel(p.label)}<Reset p={p} value={value} onChange={onChange} /><Help p={p} id={hid} nodeType={nodeType} /></label>
  if (p.kind === 'choice')
    return <label className="row" htmlFor={fieldId} {...tip}><span>{plainLabel(p.label)}<Reset p={p} value={value} onChange={onChange} /></span><select id={fieldId} aria-label={plainLabel(p.label)} value={String(value)} onChange={(e) => onChange(e.target.value)} {...desc}>{p.choices!.map((c) => <option key={c}>{c}</option>)}</select><Help p={p} id={hid} nodeType={nodeType} /></label>
  if (p.kind === 'string')
    return <label className="row" htmlFor={fieldId} {...tip}><span>{plainLabel(p.label)}<Reset p={p} value={value} onChange={onChange} /></span><textarea id={fieldId} aria-label={plainLabel(p.label)} rows={2} value={String(value)} onChange={(e) => onChange(e.target.value)} {...desc} /><Help p={p} id={hid} nodeType={nodeType} /></label>
  if (p.kind === 'text') return null
  const unit = unitOf(p.label)
  return (
    <label className="row" {...tip}>
      <span>{plainLabel(p.label)} <em>{String(value)}{unit ? ` ${unit}` : ''}</em>{SHARED_FIT.includes(p.name) && <small className="shared-tag" title="One value for the whole project: every node that makes bolts and nuts uses it">shared</small>}<Reset p={p} value={value} onChange={onChange} /></span>
      <span className="sliderrow">
        <input type="range" min={p.min} max={p.max} step={p.step} value={Number(value)} onChange={(e) => onChange(+e.target.value)} aria-label={plainLabel(p.label)} aria-valuetext={`${value}${unit ? ` ${unit}` : ''}`} {...desc} />
        <NumberBox p={p} value={Number(value)} onChange={onChange} />
        {unit && <span className="unit" aria-hidden="true">{unit}</span>}
      </span>
      <Help p={p} id={hid} nodeType={nodeType} />
    </label>
  )
}

// settings that mean nothing when the connector is none (the depth stays: it still sets the smallest tile)
const NO_CONNECTOR = ['connector_d', 'clearance', 'spacing', 'volume_spacing', 'segments', 'reinforce']

export default function ParamForm({ node, type, layers, before, toneTarget, onToneTarget }: { node: StudioNode; type: NodeType; layers?: number; before?: ReactNode; toneTarget?: string; onToneTarget?: (target: string) => void }) {
  const setParam = useStudio((s) => s.setParam)
  const runKey = useStudio((s) => s.runs[node.id]?.key)
  const palette = tonePalette(node, runKey)
  const shapeSource = useStudio((s) => s.edges.find((e) => e.target === node.id && e.targetHandle === 'shapes'))
  const shapeKey = useStudio((s) => shapeSource ? s.runs[shapeSource.source]?.key : undefined)
  const physicalSource = useStudio((s) => s.nodes.find((n) => n.id === shapeSource?.source)?.data.type === 'vector_tone_patterns')
  const [artworkWidth, setArtworkWidth] = useState<number>()
  useEffect(() => {
    let active = true
    setArtworkWidth(undefined)
    if (type.id === 'vector_stencil' && shapeKey) api.info(shapeKey, shapeSource?.sourceHandle ?? 'shapes').then((info) => {
      if (active && typeof info.width_mm === 'number' && info.width_mm > 0) setArtworkWidth(info.width_mm)
    }).catch((error) => { if (active) reportError(`Could not read vector artwork width: ${error}`, node.id) })
    return () => { active = false }
  }, [type.id, shapeKey, shapeSource?.sourceHandle])
  const inheritedWidth = type.id === 'vector_stencil' && (physicalSource || artworkWidth !== undefined)
  // the picture of an Image node is not a setting
  const editable = type.params.filter((p) => p.kind !== 'text' && !(inheritedWidth && p.name === 'width_mm') && !(type.id === 'source' && (p.name === 'resolution' || p.name === 'resolution_percent')))
  const groups = palette ? ['', ...palette.map((c) => `Colour ${c.slot}`)] : [...new Set(editable.map((p) => p.group ?? ''))]
  const changed = editable.filter((p) => !same(node.data.params[p.name] ?? p.default, p.default))
  if (type.id === 'source' && Number(node.data.params.resolution_percent ?? 0) !== 100) {
    const percent = type.params.find((p) => p.name === 'resolution_percent')
    if (percent) changed.push({ ...percent, default: 100 })
  }
  const showHelp = useStudio((s) => s.showHelp)
  const setShowHelp = useStudio((s) => s.setShowHelp)
  return (
    <div className={showHelp ? 'show-help' : ''}>
      <p className="mut doc">{type.doc}</p>
      <button className="help-toggle" aria-pressed={showHelp} onClick={() => setShowHelp(!showHelp)}>
        {showHelp ? 'Hide help' : 'Show help'}
      </button>
      {before}
      {inheritedWidth && <p className="physical-width-note">Artwork width{artworkWidth !== undefined ? `: ${artworkWidth.toFixed(1)} mm` : ''} comes from the vector regions. Change artwork width in Build colour regions; the legacy plate width setting is ignored for this input.</p>}
      {groups.map((g, index) => {
        const target = g && (palette ? String(index) : type.id === 'tone_patterns' ? /^Colour (\d+)$/.exec(g)?.[1] : undefined)
        const title = palette && g ? <><span className="tone-swatch" style={{ backgroundColor: palette[index - 1].hex }} />Colour {index}</> : g
        return (
        <fieldset key={g}>
          {g && <legend>{target && onToneTarget
              ? <button type="button" className="tone-target" aria-pressed={toneTarget === target} onClick={() => onToneTarget(target)}>{title}</button>
              : title}</legend>}
          {editable.filter((p) => (p.group ?? '') === g
            && !(node.data.params.connector === 'none' && NO_CONNECTOR.includes(p.name))
            && !(type.id === 'tiles' && p.name === 'volume_spacing' && node.data.params.split_mode !== '3D object')
            && !(type.id === 'tiles' && p.name === 'max_z' && node.data.params.split_mode !== '3D object')
            && !(type.id === 'tiles' && p.name === 'reinforce' && node.data.params.split_mode === '3D object')).map((p) => {
            const v = node.data.params[p.name] ?? p.default
            const isLayer = layers && node.data.type === 'remesh' && (p.name === 'layer_from' || p.name === 'layer_to')
            if (!isLayer) {
              const field = <Field nodeType={type.id} key={p.name} p={p} value={v} onChange={(x) => setParam(node.id, p.name, x)} />
              return type.id === 'text' && p.name === 'font' ? <Fragment key={p.name}>{field}<SystemFont node={node} /></Fragment> : field
            }
            // layer_to = 0 means "the top one", shown as the real maximum of the stencil above
            const shown = p.name === 'layer_to' && Number(v) === 0 ? layers : Number(v)
            return (
              <Field nodeType={type.id} key={p.name} p={{ ...p, min: 1, max: layers, default: p.name === 'layer_to' ? layers : p.default }} value={Math.min(shown, layers)}
                onChange={(x) => setParam(node.id, p.name, p.name === 'layer_to' && x === layers ? 0 : x)} />
            )
          })}
        </fieldset>
      )})}
      {changed.length > 0 && (
        <button className="reset-all" title="Back to the node's own defaults, not to the values a template set" onClick={() => changed.forEach((p) => setParam(node.id, p.name, p.default))}>
          Reset {changed.length} changed setting{changed.length > 1 ? 's' : ''} to default
        </button>
      )}
    </div>
  )
}
