import { useEffect } from 'react'
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react'
import { artifactUrl, type Kind } from './api'
import { KIND_INFO, canLink, orderedPorts, visibleInputs, kindBackground, portText, portTitle } from './ports'
import { useStudio, type StudioNode } from './store'
import { deleteNodeWithUndo } from './NodeActions'
import Tooltip from './Tooltip'
import messages from './messages'
import { useNodeFindings } from './Findings'
import { runSummary } from './NodeActions'
import { etaSeconds, formatEta, nodeStarts, useNow } from './eta'
import CatalogueLabel from './CatalogueLabel'

export const KIND_COLOR = Object.fromEntries(Object.entries(KIND_INFO).map(([k, v]) => [k, v.colour])) as Record<Kind, string>

// A hover tooltip lists this many finding texts before folding the rest into a count.
const MAX_TITLE_LINES = 8

/** Elapsed time and estimated time left, without variable-length phase messages. */
function RunNote({ id, progress, ms }: { id: string; progress?: number; ms?: number }) {
  const now = useNow(true)
  const started = nodeStarts[id] ?? now
  const left = etaSeconds({ [id]: { state: 'running', progress, ms } }, now)
  return (
    <div className="runnote" aria-live="off">
      <span>{Math.max(0, Math.round((now - started) / 1000))} s{left !== null && left >= 3 ? ` · ${formatEta(left)}` : ''}</span>
    </div>
  )
}

export default function StudioNodeView({ id, data, selected }: NodeProps<StudioNode>) {
  const t = useStudio((s) => s.types[data.type])
  const run = useStudio((s) => s.runs[id])
  const badges = useNodeFindings(id)
  const drag = useStudio((s) => s.dragFrom)
  const linked = useStudio((s) => s.edges.filter((e) => e.target === id).map((e) => e.targetHandle).join(','))
  const from = useStudio((s) => (s.dragFrom ? s.types[s.nodes.find((x) => x.id === s.dragFrom!.node)?.data.type ?? ''] : undefined))
  const inputs = orderedPorts(data.type, 'in', visibleInputs(t?.inputs ?? [], linked.split(',')))
  const outputs = orderedPorts(data.type, 'out', t?.outputs ?? [])
  const inputNames = inputs.map((p) => p.name).join(',')
  const outputNames = outputs.map((p) => p.name).join(',')
  const updateInternals = useUpdateNodeInternals()
  useEffect(() => {
    updateInternals(id)
  }, [id, inputNames, outputNames, updateInternals])
  const fit = (dir: 'in' | 'out', kind: Kind) => {
    if (!drag) return ''
    if (drag.dir === dir || drag.node === id) return ' dim'
    const other = (drag.dir === 'out' ? from?.outputs : from?.inputs)?.find((x) => x.name === drag.port)?.type
    if (!other) return ''
    return (dir === 'in' ? canLink(other, kind) : canLink(kind, other)) ? ' fits' : ' dim'
  }
  if (!t) return <div className="node">unknown node {data.type}</div>
  const done = !!run?.key && run.state !== 'error'
  const running = run?.state === 'running'
  const findings = run?.state === 'error' ? [{ level: 'error' as const, text: run.error || 'Processing failed' }] : badges
  const counts = (['error', 'warn', 'info'] as const)
    .map((level) => ({ level, found: findings.filter((b) => b.level === level) }))
    .filter((c) => c.found.length > 0)
  const problem = badges.some((b) => b.level === 'error') || run?.state === 'error' ? ' problem-error' : badges.some((b) => b.level === 'warn') ? ' problem-warn' : ''
  const stale = run?.stale && run.state !== 'running' ? ' stale-node' : ''
  const summary = running ? `updating${run.key ? ' · previous result' : ''}` : runSummary(run)
  const detail = run?.error || runSummary(run)
  return (
    <div className={`node stage-${t.stage}${selected ? ' sel' : ''}${problem}${stale}`} aria-label={`${data.title || t.label} node${t.experimental ? ', Experimental' : ''}, ${run?.state ?? 'not run'}`} aria-busy={running}>
      <div className="node-head">
        <span className={`dot ${run?.state ?? 'idle'}`} role="img" aria-label={run?.error ?? run?.state ?? 'not run'} title={run?.error ?? run?.state ?? 'not run'} />
        <b title={`${data.title || t.label}${t.experimental ? ' · Experimental' : ''}`}><CatalogueLabel type={t} title={data.title} compact /></b>
        <Tooltip content={messages.actions.duplicateNode}><button className="node-del nodrag" aria-label="Duplicate node" onClick={(e) => { e.stopPropagation(); useStudio.getState().duplicate(id) }}>⧉</button></Tooltip>
        <Tooltip content={messages.actions.deleteNode}><button className="node-del nodrag" aria-label={messages.actions.deleteNode} onClick={(e) => { e.stopPropagation(); deleteNodeWithUndo(id) }}>×</button></Tooltip>
      </div>
      <div className="node-progress">
        {running && <div className="bar" role="progressbar" aria-label={`${data.title || t.label} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((run.progress ?? 0) * 100)}><i style={{ width: `${(run.progress ?? 0) * 100}%` }} /></div>}
      </div>
      <div className="node-body">
        <div className="node-port-head" aria-hidden="true"><span>Inputs</span><span>Outputs</span></div>
        <div className="node-ports">
          <div className="node-inputs">
            {inputs.map((p) => {
              const x = portText(data.type, 'in', p.name)
              return (
                <div className={`port in${fit('in', p.type)}`} key={p.name} title={portTitle(data.type, 'in', p.name, p.type, p.required)}>
                  <Handle type="target" position={Position.Left} id={p.name} className={`k-${p.type} shape-${KIND_INFO[p.type].shape}`} style={{ background: kindBackground(p.type) }} />
                  <span className="port-label">{x.or ? 'or ' : ''}{x.label}{!p.required && !x.either && <small className="port-optional">optional</small>}</span>
                </div>
              )
            })}
          </div>
          <div className="node-outputs">
            {outputs.map((p) => {
              const unavailable = done && !run.outputs?.[p.name]?.available
              return (
                <div className={`port out${fit('out', p.type)}${unavailable ? ' empty' : ''}`} key={p.name} title={`${portTitle(data.type, 'out', p.name, p.type, true)}${unavailable ? '. Unavailable for this result' : ''}`}>
                  <span className="port-label">{portText(data.type, 'out', p.name).label}{unavailable && <small className="port-optional">unavailable</small>}</span>
                  {['image', 'mask', 'shapes', 'regions', 'pattern', 'tiles', 'layer'].includes(p.type) && (
                    <span className="node-thumb">
                      {done && run.key && run.outputs?.[p.name]?.available && <img className={`thumb ${p.type}${run.stale ? ' stale' : ''}`} src={artifactUrl(run.key, p.name, 96)} alt="" draggable={false} />}
                    </span>
                  )}
                  <Handle type="source" position={Position.Right} id={p.name} className={`k-${p.type} shape-${KIND_INFO[p.type].shape}`} style={{ background: kindBackground(p.type) }} />
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div className="node-foot">
        <div className="node-status">
          <Tooltip content={detail}><span className="node-summary nodrag" tabIndex={0}>{summary}</span></Tooltip>
          <span className="pct">{running ? `${Math.round((run.progress ?? 0) * 100)}%` : ''}</span>
        </div>
        <div className="node-detail">
          {findings.length > 0 && (
            <ul className="badges" aria-label="Findings">
              {counts.map((c) => {
                const noun = { error: 'error', warn: 'warning', info: 'note' }[c.level]
                const texts = c.found.slice(0, MAX_TITLE_LINES).map((b) => b.text)
                if (c.found.length > MAX_TITLE_LINES) texts.push(`+${c.found.length - MAX_TITLE_LINES} more in the inspector`)
                return (
                  <li key={c.level} className={`badge ${c.level}`} aria-label={`${c.found.length} ${noun}${c.found.length > 1 ? 's' : ''}`} title={texts.join('\n')}>
                    <span aria-hidden="true">{c.level === 'error' ? '✖' : c.level === 'warn' ? '▲' : 'ℹ'} {c.found.length > 99 ? '99+' : c.found.length}</span>
                  </li>
                )
              })}
            </ul>
          )}
          {running && <RunNote id={id} progress={run.progress} ms={run.ms} />}
        </div>
      </div>
    </div>
  )
}
