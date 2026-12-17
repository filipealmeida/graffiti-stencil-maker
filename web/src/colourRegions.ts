export interface ColourRegionsInfo {
  kind: 'regions'
  width: number
  height: number
  width_mm: number
  height_mm: number
  colours: { id: string; hex: string; area_mm2: number; regions: number }[]
  regions: { colour: string; path: string }[]
}

export type PatternOverrides = Record<string, string | number>

export function parseColourMap<T>(value: unknown): Record<string, T> {
  try {
    const map: unknown = JSON.parse(String(value || '{}'))
    if (!map || typeof map !== 'object' || Array.isArray(map)) return {}
    return Object.fromEntries(Object.entries(map).filter(([key]) => /^#[0-9a-f]{6}$/i.test(key))) as Record<string, T>
  } catch { return {} }
}

/** Repoint existing merges as well, so merging an already merged colour cannot create a cycle. */
export function mergeColours(value: unknown, selected: string[], target: string): string {
  const map = parseColourMap<string>(value)
  const sources = new Set(selected)
  sources.add(target)
  const reachesSource = (colour: string) => {
    const seen = new Set<string>()
    while (map[colour] && !seen.has(colour)) {
      if (sources.has(colour)) return true
      seen.add(colour)
      colour = map[colour]
    }
    return sources.has(colour)
  }
  for (const colour of Object.keys(map)) if (reachesSource(colour)) map[colour] = target
  for (const colour of selected) if (colour !== target) map[colour] = target
  delete map[target]
  return Object.keys(map).length ? JSON.stringify(map) : ''
}

export function assignColour(value: unknown, colour: string, patch: PatternOverrides | null): string {
  const map = parseColourMap<PatternOverrides>(value)
  if (patch === null) delete map[colour]
  else map[colour] = { ...(map[colour] && typeof map[colour] === 'object' ? map[colour] : {}), ...patch }
  return Object.keys(map).length ? JSON.stringify(map) : ''
}

export function phaseAfterDrag(angle: number, x: number, y: number, dx: number, dy: number) {
  const radians = angle * Math.PI / 180
  const clamp = (v: number) => Math.round(Math.max(-50, Math.min(50, v)) * 100) / 100
  return {
    phase_x_mm: clamp(x + dx * Math.cos(radians) + dy * Math.sin(radians)),
    phase_y_mm: clamp(y - dx * Math.sin(radians) + dy * Math.cos(radians)),
  }
}
