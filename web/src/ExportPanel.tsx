import { useMemo, useRef } from 'react'
import { api, type Kind } from './api'
import { downloadFor } from './NodeActions'
import { safeName } from './project'
import { rerun, useStudio } from './store'
import { useReport } from './Report'
import useDialogFocus from './useDialogFocus'

interface ExportItem {
  id: string
  title: string
  output: string
  kind: Kind
  href: string
  label: string
  file: string
  dimensions?: string
}

export default function ExportPanel({ onClose, onReview }: { onClose: () => void; onReview: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  useDialogFocus(dialog)
  const nodes = useStudio((s) => s.nodes)
  const edges = useStudio((s) => s.edges)
  const runs = useStudio((s) => s.runs)
  const types = useStudio((s) => s.types)
  const busy = useStudio((s) => s.busy)
  const projectName = useStudio((s) => s.pname)
  const { findings, verdict, computed } = useReport()

  const items = useMemo(() => {
    const outputs: Omit<ExportItem, 'file'>[] = []
    for (const node of nodes) {
      const type = types[node.data.type]
      const run = runs[node.id]
      if (!type || run?.state !== 'done' || run.stale || !run.key) continue
      const key = run.key
      const available = type.outputs.filter((output) =>
        (output.type === 'solid' || output.type === 'parts')
        && run.outputs?.[output.name]?.available
        && !edges.some((edge) => edge.source === node.id && edge.sourceHandle === output.name),
      )
      const multipart = available.find((output) =>
        output.type === 'parts' && Object.keys(api.peekInfo(key, output.name)?.files ?? {}).length > 1,
      )
      const solids = available.filter((output) => output.type === 'solid')
      const chosen = multipart ? [multipart] : solids.length > 0 ? solids : available
      for (const output of chosen) {
        const info = api.peekInfo(key, output.name)
        const download = downloadFor(output.type, key, output.name, Object.keys(info?.files ?? {}).length)
        if (!download) continue
        const size = info?.stats?.size_mm
        outputs.push({
          id: `${node.id}:${output.name}`,
          title: node.data.title || type.label,
          output: output.name,
          kind: output.type,
          href: download.href,
          label: download.label,
          dimensions: Array.isArray(size)
            ? `${size.map((value: number) => Number(value).toFixed(1)).join(' × ')} mm`
            : undefined,
        })
      }
    }

    return outputs.map((item) => {
      const suffix = safeName(`${item.title}-${item.output}`)
      const extension = item.label === 'Download ZIP' ? '.zip' : '.stl'
      const file = outputs.length > 1
        ? `${safeName(projectName)}-${suffix}${extension}`
        : `${safeName(projectName)}${extension}`
      return { ...item, file }
    })
  }, [edges, nodes, projectName, runs, types])

  return (
    <div className="export-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section
        ref={dialog}
        className="export-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
      >
        <div className="export-head">
          <div>
            <h2 id="export-title">Export your result</h2>
            <p className={`verdict ${computed ? verdict : 'pending'}`}>
              {computed ? `Print readiness: ${verdict}` : 'No completed run yet'}
            </p>
          </div>
          <button aria-label="Close export" onClick={onClose}>×</button>
        </div>

        {verdict === 'blocked' && <p className="export-notice blocked">
          Some outputs have blocking findings. Downloads remain available, but review them before printing.
        </p>}
        {verdict === 'check' && <p className="export-notice warn">
          Review the warnings before printing. You can still download the current outputs.
        </p>}
        {findings.length > 0 && <button className="text-button export-review" onClick={onReview}>
          Review {findings.length} {findings.length === 1 ? 'finding' : 'findings'}
        </button>}

        {items.length > 0 ? (
          <ul className="export-list" aria-label="Final outputs">
            {items.map((item) => (
              <li key={item.id}>
                <div>
                  <b>{item.title}</b>
                  <small>{item.kind === 'parts' ? 'Multi-part output' : '3D stencil'} · {item.output}
                    {item.dimensions ? ` · ${item.dimensions}` : ''}
                  </small>
                </div>
                <a className="btn primary" href={item.href} download={item.file}>{item.label}</a>
              </li>
            ))}
          </ul>
        ) : (
          <div className="export-empty">
            <p>{busy ? 'The graph is still processing. Final outputs will appear when it finishes.' : 'No current printable outputs are available.'}</p>
            {!busy && <button className="btn primary" onClick={() => void rerun()}>Run graph</button>}
          </div>
        )}
      </section>
    </div>
  )
}
