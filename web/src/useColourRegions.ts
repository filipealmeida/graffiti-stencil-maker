import { useEffect, useState } from 'react'
import { api } from './api'
import { reportError, useStudio, type StudioNode } from './store'
import type { ColourRegionsInfo } from './colourRegions'

export function useColourRegions(node: StudioNode | undefined) {
  const edges = useStudio((s) => s.edges)
  const runs = useStudio((s) => s.runs)
  const nodes = useStudio((s) => s.nodes)
  const edge = edges.find((e) => e.target === node?.id && e.targetHandle === 'regions')
  const regionNode = node?.data.type === 'colour_regions' ? node : nodes.find((n) => n.id === edge?.source)
  const key = regionNode && runs[regionNode.id]?.key
  const out = node?.data.type === 'colour_regions' ? 'regions' : edge?.sourceHandle ?? 'regions'
  const [info, setInfo] = useState<ColourRegionsInfo | null>(null)
  useEffect(() => {
    let active = true
    setInfo(null)
    if (key) api.info(key, out).then((value) => {
      if (active && value.kind === 'regions') setInfo(value as ColourRegionsInfo)
    }).catch((error) => { if (active) reportError(`Could not read vector colour regions: ${error}`, node?.id) })
    return () => { active = false }
  }, [key, out])
  return { info, regionNode }
}
