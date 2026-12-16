import { api } from './api'
import type { StudioNode } from './store'

export interface ToneColour {
  slot: number
  hex: string
}

/** Match the engine's luminance ordering while keeping the displayed list dark to light. */
export function tonePalette(node: StudioNode, key?: string): ToneColour[] | undefined {
  if (node.data.type !== 'tone_patterns' || !key) return undefined
  const raw: unknown = api.peekInfo(key, 'palette')?.colours
  if (!Array.isArray(raw) || !raw.length || raw.length > 10 ||
      !raw.every((c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))) return undefined
  const colours = raw.map(([r, g, b]: number[]) => ({
    hex: `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`,
    brightness: 0.299 * r + 0.587 * g + 0.114 * b,
  }))
  const order = [...colours].sort((a, b) => node.data.params.invert === true
    ? b.brightness - a.brightness : a.brightness - b.brightness)
  return colours.sort((a, b) => a.brightness - b.brightness)
    .map((colour) => ({ slot: order.indexOf(colour) + 1, hex: colour.hex }))
}
