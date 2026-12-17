import type { NodeType } from './api'

export default function CatalogueLabel({ type, title, compact }: { type: Pick<NodeType, 'label' | 'experimental'>; title?: string; compact?: boolean }) {
  const label = title || type.label
  return <>{compact ? <span className="node-title">{label}</span> : label}{type.experimental && <small className="tag experimental-tag">Experimental</small>}</>
}
