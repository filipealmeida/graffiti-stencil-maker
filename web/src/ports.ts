import type { Kind, Stage } from './api'

export type Shape = 'circle' | 'square' | 'diamond' | 'hex' | 'oct' | 'tri'

export interface KindInfo { name: string; what: string; colour: string; shape: Shape }

/**
 * One colour and handle shape per kind: 2D raster is round, vector is square, the plan is a diamond, 3D is a polygon.
 * Colours follow the Okabe–Ito colour-blind-safe palette (layer is the Okabe–Ito blue, brightened for the dark UI).
 */
export const KIND_INFO: Record<Kind, KindInfo> = {
  image: { name: 'Image', what: 'a picture', colour: '#56B4E9', shape: 'circle' },
  mask: { name: 'Paint mask', what: 'a black and white map of where the paint goes', colour: '#E69F00', shape: 'circle' },
  shapes: { name: 'Outlines', what: 'vector outlines of the paint (curves)', colour: '#009E73', shape: 'square' },
  regions: { name: 'Colour regions', what: 'vector colour boundaries with a physical artwork size', colour: '#CC79A7', shape: 'square' },
  pattern: { name: 'Vector pattern', what: 'a reusable lattice with physical cell and member sizes', colour: '#56B4E9', shape: 'square' },
  tiles: { name: 'Tile plan', what: 'how the plate is divided into tiles, planned before it is built', colour: '#CC79A7', shape: 'diamond' },
  solid: { name: 'Solid', what: 'one 3D model', colour: '#F0E442', shape: 'hex' },
  parts: { name: 'Parts', what: 'a set of 3D models: tiles, slabs or hardware', colour: '#D55E00', shape: 'oct' },
  body: { name: 'Solid or parts', what: 'either one 3D model or a set of parts', colour: '#F0E442', shape: 'hex' },
  layer: { name: 'Layer', what: 'a picture, paint mask or outlines with a position and size on a canvas', colour: '#1A7FC2', shape: 'tri' },
  item: { name: 'Picture, paint, outlines or layer', what: 'a picture, a paint mask, outlines, or a placed layer', colour: '#cfd6df', shape: 'circle' },
  any: { name: 'Image or mask', what: 'a picture or a paint mask', colour: '#999999', shape: 'circle' },
}

export const kindBackground = (k: Kind) =>
  k === 'body' ? `linear-gradient(90deg, ${KIND_INFO.solid.colour} 50%, ${KIND_INFO.parts.colour} 50%)`
  : k === 'item' ? `conic-gradient(${KIND_INFO.image.colour} 0 25%, ${KIND_INFO.mask.colour} 0 50%, ${KIND_INFO.shapes.colour} 0 75%, ${KIND_INFO.layer.colour} 0)`
  : KIND_INFO[k].colour

export const STAGE_LABEL: Record<Stage, string> = { trace: 'prepare', stencil: 'build', post: 'finish' }

interface PortText { label?: string; hint?: string; or?: boolean; either?: boolean; auxiliary?: boolean }
type Table = Record<string, { in?: Record<string, PortText>; out?: Record<string, PortText> }>

const paint = { label: 'paint', hint: 'Where the paint goes' }
const outlines = { label: 'outlines' }
const plan = { label: 'tile plan', hint: 'From a Tile plan node' }

/** Display names and hints for ports. The port ids never change, so saved projects keep working. */
const TABLE: Table = {
  colour_regions: { in: { image: { label: 'original', hint: 'Source artwork' } }, out: { regions: { label: 'regions', hint: 'Authoritative vector colour boundaries' }, image: { label: 'flat preview', hint: 'Raster colour preview, not the vector boundaries', auxiliary: true } } },
  vector_tone_patterns: { in: { regions: { label: 'regions', hint: 'From Build colour regions' }, pattern: { label: 'pattern', hint: 'Reusable physical lattice' } }, out: { shapes: { label: 'pattern', hint: 'Vector paint openings at the artwork size' }, regions: { label: 'regions', hint: 'The original vector colour boundaries', auxiliary: true } } },
  lattice_pattern: { out: { pattern: { label: 'pattern', hint: 'Connect to Apply vector tone patterns' } } },
  text: { out: { mask: paint } },
  threshold: { in: { image: { label: 'picture' } }, out: { mask: paint } },
  tone_patterns: { in: { image: { label: 'picture', hint: 'A reduced image' } }, out: { mask: paint, tones: { label: 'tone map', hint: 'The picture with every tone shown as a flat colour', auxiliary: true } } },
  smooth: { in: { mask: paint }, out: { mask: paint } },
  morphology: { in: { mask: paint }, out: { mask: paint } },
  trace: { in: { mask: paint }, out: { shapes: outlines } },
  round_corners: { in: { shapes: outlines }, out: { shapes: outlines, rounded: { label: 'rounded tips', hint: 'Only the corners that were rounded, for checking', auxiliary: true } } },
  remove_islands: { in: { shapes: outlines }, out: { shapes: outlines, removed: { label: 'removed', hint: 'Only what was removed, for checking', auxiliary: true } } },
  shapes_to_mask: { in: { shapes: outlines }, out: { mask: paint } },
  stencil: { in: { mask: { ...paint, hint: 'Connect this, or a tile plan', either: true }, tiles: { ...plan, or: true } }, out: { solid: { label: 'solid', hint: 'The whole plate as one 3D model' }, parts: { label: 'parts', hint: 'One part per tile (with a tile plan), otherwise the plate' } } },
  vector_stencil: { in: { shapes: { ...outlines, hint: 'Connect this, or a tile plan', either: true }, tiles: { ...plan, or: true } }, out: { solid: { label: 'solid', hint: 'The whole plate as one 3D model' }, parts: { label: 'parts', hint: 'One part per tile (with a tile plan), otherwise the plate' } } },
  cut_sheet: { in: { tiles: { ...plan, hint: 'Connect this or outlines', either: true }, shapes: { ...outlines, hint: 'Connect this or a tile plan', or: true } }, out: { sheet: { label: 'sheet', hint: 'The cut lines of every part on the sheets, in millimetres' } } },
  tile_layout: { in: { mask: { ...paint, hint: 'Connect this or outlines', either: true }, shapes: { ...outlines, hint: 'Connect this or paint', or: true } } },
  bridges: { out: { solid: { label: 'solid', hint: 'The bridged model (with a solid in)' }, parts: { label: 'parts', hint: 'The bridged tiles' } } },
  transform_3d: {
    in: { body: { label: 'body', hint: 'A solid or set of parts to transform' } },
    out: { solid: { label: 'solid', hint: 'The transformed model (with a solid in)' }, parts: { label: 'parts', hint: 'The transformed STL files (with parts in)' } },
  },
  roll_up_seams: {
    in: { body: { label: 'body', hint: 'A flat plate at least 3 mm thick. Run Bridges and any split before Roll-up seams' } },
    out: {
      parts: { label: 'parts', hint: 'The parts with roll-up seams' },
      stiffeners: { label: 'stiffeners', hint: 'The separate stiffener parts (rails). Rails are experimental', auxiliary: true },
      solid: { label: 'solid', hint: 'The model with roll-up seams' },
    },
  },
  place: { in: { item: { label: 'content', hint: 'A picture, a paint mask, outlines, or another placed layer' } }, out: { layer: { label: 'layer', hint: 'The content with its position and size, for a Collage' } } },
  repeat: { in: { item: { label: 'content', hint: 'The picture, paint mask or outlines to repeat' } }, out: { image: { label: 'picture', hint: 'The grid of copies. Masks and outlines are drawn dark on white' }, mask: { label: 'paint', hint: 'Only when the content is a paint mask or outlines' }, shapes: { label: 'outlines', hint: 'Only when the content is outlines and the copies do not overlap' } } },
  canvas: { out: { image: { label: 'picture', hint: 'The combined picture. Masks and outlines are drawn dark on white' }, mask: { label: 'paint', hint: 'Only when every layer is a paint mask or outlines' }, shapes: { label: 'outlines', hint: 'Only when every layer is outlines and none overlap' } } },
  colour_set: { out: { parts: { label: 'plates', hint: 'One registered plate per colour' } } },
}

const plain = (n: string) => n.replace(/_/g, ' ')

export function portText(node: string, dir: 'in' | 'out', name: string): { label: string; hint: string; or: boolean; either: boolean } {
  const t = TABLE[node]?.[dir]?.[name]
  return { label: t?.label ?? plain(name), hint: t?.hint ?? '', or: !!t?.or, either: !!(t?.or || t?.either) }
}

export function portTitle(node: string, dir: 'in' | 'out', name: string, kind: Kind, required: boolean): string {
  const k = KIND_INFO[kind]
  const { label, hint, either } = portText(node, dir, name)
  const head = `${label}: ${k.name.toLowerCase()}, ${k.what}`
  const take = dir === 'in' ? (kind === 'body' ? '. Takes a solid or parts' : kind === 'item' ? '. Takes a picture, a paint mask, outlines or a placed layer' : kind === 'any' ? '. Takes an image or a mask' : '') + (either ? '. Alternative input' : required ? '. Required' : '. Optional') : ''
  return `${head}${take}${hint ? `. ${hint}` : ''}`
}

/** Primary inputs/results precede optional inputs and diagnostic outputs, preserving catalogue order within each group. */
export function orderedPorts<T extends { name: string; required?: boolean }>(node: string, dir: 'in' | 'out', ports: T[]): T[] {
  const rank = (p: T) => dir === 'in'
    ? Number(!p.required && !portText(node, dir, p.name).either)
    : Number(!!TABLE[node]?.out?.[p.name]?.auxiliary)
  return [...ports].sort((a, b) => rank(a) - rank(b))
}

/** Whether an output of kind `o` can feed an input of kind `i`. */
export const canLink = (o: Kind, i: Kind) => i === o || (i === 'item' && (o === 'image' || o === 'mask' || o === 'shapes' || o === 'layer')) || (i === 'any' && (o === 'image' || o === 'mask')) || (i === 'body' && (o === 'solid' || o === 'parts'))

/** Numbered inputs (layer_1, layer_2, ...) show one empty slot after the last linked one, so a node takes as many as you connect. */
export function visibleInputs<T extends { name: string }>(inputs: T[], linked: (string | null)[]): T[] {
  const num = (name: string) => /^(.+)_(\d+)$/.exec(name)
  const top: Record<string, number> = {}
  for (const l of linked) {
    const m = l && num(l)
    if (m) top[m[1]] = Math.max(top[m[1]] ?? 0, Number(m[2]))
  }
  return inputs.filter((i) => {
    const m = num(i.name)
    return !m || Number(m[2]) <= (top[m[1]] ?? 0) + 1
  })
}
