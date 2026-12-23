import { expect, test } from '@playwright/test'
import { ReactFlowProvider, type Edge } from '@xyflow/react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StudioNode } from '../src/store'
import { badgesFor, badgesForNode } from '../src/badges'
import { api, type NodeType } from '../src/api'
import CatalogueLabel from '../src/CatalogueLabel'
import CommandPalette, { paletteItems, type PaletteAction } from '../src/CommandPalette'
import { canLink, orderedPorts, portText, portTitle } from '../src/ports'
import { etaSeconds, formatEta, nodeStarts } from '../src/eta'
import { applyDrag, checkPocket, checkSeam, hitTest, isEmpty, parseEdits, stringify } from '../src/layoutEdit'
import type { LayoutInfo } from '../src/layoutEdit'
import { migrateProject } from '../src/migrate'
import { ancestorsOf, plan, splitPlan } from '../src/plan'
import { assignColour, mergeColours, parseColourMap, phaseAfterDrag, type ColourRegionsInfo } from '../src/colourRegions'
import RegionView from '../src/RegionView'
import { backendUrl, chatMessages, customWorkflow, imageSettings, imageSourceGraph, parseWorkflow } from '../src/aiImage'
import { hintFor } from '../src/findingAdvice'
import { engineThreadBudget } from '../src/threadBudget'
import { ProgressBatch } from '../src/progressBatch'

test('progress batches preserve phases, ordered logs and the last update before completion', () => {
  const sent: { label: string; fraction: number; logs: string[] }[] = []
  const batch = new ProgressBatch<string>((label, fraction, logs) => sent.push({ label, fraction, logs }))
  batch.push('tile 1/2: search 1/20', 0, 'a', 0)
  batch.push('tile 1/2: search 2/20', 0.1, 'b', 10)
  batch.push('tile 1/2: search 3/20', 0.2, 'c', 20)
  batch.push('tile 1/2: search 4/20', 0.3, 'd', 50)
  batch.push('tile 1/2: search 5/20', 0.4, 'e', 55)
  batch.push('tile 2/2: search 1/20', 0.5, 'f', 56)
  batch.push('tile 2/2: build', 0.8, 'g', 57)
  batch.push('tile 2/2: build', 0.9, 'h', 58)
  batch.flush(59)
  batch.flush(60)
  expect(sent).toEqual([
    { label: 'tile 1/2: search 1/20', fraction: 0, logs: ['a'] },
    { label: 'tile 1/2: search 4/20', fraction: 0.3, logs: ['b', 'c', 'd'] },
    { label: 'tile 1/2: search 5/20', fraction: 0.4, logs: ['e'] },
    { label: 'tile 2/2: search 1/20', fraction: 0.5, logs: ['f'] },
    { label: 'tile 2/2: build', fraction: 0.8, logs: ['g'] },
    { label: 'tile 2/2: build', fraction: 0.9, logs: ['h'] },
  ])
})

test('progress batches bound buffered logs even during a very fast phase', () => {
  const sent: number[][] = []
  const batch = new ProgressBatch<number>((_label, _fraction, logs) => sent.push(logs))
  for (let i = 0; i < 300; i++) batch.push(`building ${i}/300`, i / 300, i, 0)
  batch.flush(0)
  expect(sent.map((logs) => logs.length)).toEqual([1, 128, 128, 43])
  expect(sent.flat()).toEqual(Array.from({ length: 300 }, (_, i) => i))
})

test('engine thread budgets preserve the primary and reserve a core for the page where possible', () => {
  for (const [cores, primary, helper] of [[1, 1, 1], [2, 1, 1], [3, 1, 1], [4, 2, 1], [5, 2, 2], [8, 4, 3], [14, 7, 6], [16, 8, 7]]) {
    expect(engineThreadBudget(cores, false)).toBe(primary)
    expect(engineThreadBudget(cores, true)).toBe(helper)
    if (cores >= 3) expect(primary + helper).toBeLessThan(cores)
  }
})

test('print readiness advice links common findings to safe next actions', () => {
  expect(hintFor('10 pieces loose in 4 tiles')).toMatchObject({ add: 'bridges' })
  expect(hintFor('22 islands remain')).toMatchObject({ add: 'bridges' })
  expect(hintFor('mesh is not watertight')).toMatchObject({ hint: 'Add a Simplify mesh node or lower the smoothing.' })
  expect(hintFor('no actionable advice available')).toBeNull()
})

test('AI image settings reject unsafe URLs and invalid generation sizes or seeds', () => {
  expect(backendUrl('http://localhost:8188/')).toBe('http://localhost:8188')
  expect(backendUrl('https://images.example/api/')).toBe('https://images.example/api')
  for (const url of ['file:///tmp/image', 'https://key@images.example', 'https://images.example?key=secret'])
    expect(() => backendUrl(url)).toThrow()
  for (const params of [{ width: 513 }, { height: 128 }, { seed: -2 }, { seed: '' }, { steps: 0 }, { prompt: '' }])
    expect(() => imageSettings({ prompt: 'fern', ...params })).toThrow()
  expect(imageSettings({ prompt: 'fern', width: 512, height: 768, seed: 0 })).toMatchObject({ width: 512, height: 768, seed: 0 })
  expect(() => chatMessages([{ role: 'system', content: 'untrusted' }])).toThrow('Invalid AI chat history')
})

test('ComfyUI custom workflows take placeholders or bind the sampler, and reject editor-format files', () => {
  const api = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'old', clip: ['9', 0] } },
    '2': { class_type: 'EmptyLatentImage', inputs: { width: 1, height: 2, batch_size: 1 } },
    '3': { class_type: 'KSampler', inputs: { positive: ['1', 0], latent_image: ['2', 0], seed: 1, steps: 1 } },
    '4': { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
  }
  const base = { backend: 'comfyui', url: 'http://ai.test', model: '', prompt: 'a fern', width: 512, height: 768, seed: 7, steps: 9 } as const
  const bound = customWorkflow({ ...base, workflow: parseWorkflow(JSON.stringify(api)) })
  expect(bound.output).toBe('4')
  expect(bound.prompt['1']).toMatchObject({ inputs: { text: 'a fern' } })
  expect(bound.prompt['2']).toMatchObject({ inputs: { width: 512, height: 768 } })
  expect(bound.prompt['3']).toMatchObject({ inputs: { seed: 7, steps: 9 } })
  const marked = { ...api, '1': { class_type: 'CLIPTextEncode', inputs: { text: 'style, {{prompt}}' } }, '3': { ...api['3'], inputs: { ...api['3'].inputs, steps: '{{steps}}' } } }
  const filled = customWorkflow({ ...base, workflow: parseWorkflow(JSON.stringify(marked)) })
  expect(filled.prompt['1']).toMatchObject({ inputs: { text: 'style, a fern' } })
  expect(filled.prompt['3']).toMatchObject({ inputs: { steps: 9 } })
  expect(() => parseWorkflow(JSON.stringify({ nodes: [], links: [] }))).toThrow('Export (API)')
  expect(() => customWorkflow({ ...base, workflow: parseWorkflow(JSON.stringify({ '1': api['4'] })) })).toThrow('Cannot find the prompt')
})

test('AI graph evaluation uses only the saved image, never prompts or backend settings', () => {
  const graph = {
    nodes: [
      { id: 'ai', type: 'ai_image', params: { image_id: 'stored-png', prompt: 'fern', url: 'http://server', messages: [{ role: 'user', content: 'change' }] } },
      { id: 'mask', type: 'threshold', params: {} },
    ],
    edges: [{ from: ['ai', 'image'] as [string, string], to: ['mask', 'image'] as [string, string] }],
  }
  const evaluated = imageSourceGraph(graph)
  expect(evaluated.nodes[0]).toEqual({ id: 'ai', type: 'source', params: { image_id: 'stored-png', resolution_percent: 100 } })
  expect(evaluated.edges).toEqual(graph.edges)
  expect(graph.nodes[0].type).toBe('ai_image')
  expect(evaluated.nodes[1]).toBe(graph.nodes[1])
})

const studioNode = (id: string, type: string, params: Record<string, unknown> = {}, x = 0, y = 0): StudioNode => ({
  id, type: 'studio', position: { x, y }, data: { type, params },
})

const edge = (source: string, sourceHandle: string, target: string, targetHandle: string): Edge => ({
  id: `${source}.${sourceHandle}->${target}.${targetHandle}`, source, sourceHandle, target, targetHandle,
})

test('colour merges survive reload and merge existing aliases without cycles', () => {
  const first = mergeColours('', ['#111111', '#222222'], '#222222')
  const reloaded = JSON.parse(JSON.stringify({ merges: first }))
  const next = mergeColours(reloaded.merges, ['#222222', '#333333'], '#333333')
  expect(parseColourMap(next)).toEqual({ '#111111': '#333333', '#222222': '#333333' })
  expect(parseColourMap(mergeColours(next, ['#333333', '#111111'], '#111111')))
    .toEqual({ '#222222': '#111111', '#333333': '#111111' })
})

test('per-colour pattern overrides preserve neighbours and support explicit auto and reset', () => {
  let saved = assignColour('', '#111111', { kind: 'lines', member_mm: 0.8 })
  saved = assignColour(saved, '#eeeeee', { kind: 'empty' })
  saved = assignColour(saved, '#111111', { size_mode: 'paint coverage', coverage_pct: 35 })
  const automatic = assignColour(saved, '#111111', { kind: 'auto' })
  expect(parseColourMap(automatic)).toEqual({
    '#111111': { kind: 'auto', member_mm: 0.8, size_mode: 'paint coverage', coverage_pct: 35 },
    '#eeeeee': { kind: 'empty' },
  })

  expect(parseColourMap(assignColour(automatic, '#111111', null))).toEqual({ '#eeeeee': { kind: 'empty' } })
})

test('pattern origin drags use rotated local physical axes and respect the editable range', () => {
  expect(phaseAfterDrag(90, 2, 3, 10, 0)).toEqual({ phase_x_mm: 2, phase_y_mm: -7 })
  expect(phaseAfterDrag(0, 49, -49, 5, -5)).toEqual({ phase_x_mm: 50, phase_y_mm: -50 })
})

test('vector region selection highlights every boundary of the selected colour', () => {
  const info: ColourRegionsInfo = {
    kind: 'regions', width: 100, height: 50, width_mm: 200, height_mm: 100,
    colours: [{ id: '#112233', hex: '#112233', area_mm2: 100, regions: 2 }],
    regions: [{ colour: '#112233', path: 'M0 0h10v10Z' }, { colour: '#112233', path: 'M20 0h10v10Z' }],
  }
  const markup = renderToStaticMarkup(createElement(RegionView, { info, selected: ['#112233'], onSelect: () => {} }))
  expect(markup.match(/aria-pressed="true"/g)).toHaveLength(2)
  expect(markup.match(/pointer-events="none"/g)).toHaveLength(2)
  expect(markup).toContain('200.0 × 100.0 mm')
  expect(markup).toContain('Authoritative vector colour boundaries')
})

test('region controls expose only the active sizing mode and retain merge reset after a failed run', async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
  try {
    const { default: ColourRegionPanel } = await import('../src/ColourRegionPanel')
    const params: NodeType['params'] = [
      { name: 'default_kind', label: 'Default kind', kind: 'choice', default: 'auto', choices: ['auto', 'solid', 'empty', 'lines', 'native test lattice'] },
      { name: 'size_mode', label: 'Size mode', kind: 'choice', default: 'member width', choices: ['member width', 'paint coverage'] },
      { name: 'member_mm', label: 'Member width (mm)', kind: 'float', default: 0.6 },
      { name: 'coverage_pct', label: 'Paint coverage (%)', kind: 'float', default: 25 },
    ]
    const type: NodeType = { id: 'vector_tone_patterns', label: 'Apply vector tone patterns', stage: 'trace', inputs: [], outputs: [], params, doc: '' }
    const node = studioNode('patterns', type.id, {
      size_mode: 'member width',
      assignments: JSON.stringify({ '#112233': { kind: 'lines', size_mode: 'paint coverage' } }),
    })
    const markup = renderToStaticMarkup(createElement(ColourRegionPanel, {
      node, type, info: null, selected: ['#112233'], onSelect: () => {},
    }))
    const selectedFields = markup.split('<legend>Selected')[1].split('</fieldset>')[0]
    expect(selectedFields).toContain('Paint coverage')
    expect(selectedFields).not.toContain('Member width')
    expect(selectedFields).toContain('native test lattice')
    const inherited = renderToStaticMarkup(createElement(ColourRegionPanel, {
      node: studioNode('inherited', type.id, { default_kind: 'solid' }), type, info: null, selected: ['#112233'], onSelect: () => {},
    }))
    expect(inherited).toContain('<option value="solid" selected="">Open to paint</option>')
    const failed = renderToStaticMarkup(createElement(ColourRegionPanel, {
      node: studioNode('regions', 'colour_regions', { merges: '{"#112233":"#445566"}' }),
      type: { ...type, id: 'colour_regions', params: [] }, info: null, selected: [], onSelect: () => {},
    }))
    expect(failed).toContain('>Reset merges</button>')
    const preserve = renderToStaticMarkup(createElement(ColourRegionPanel, {
      node: studioNode('shading', 'colour_regions', { mode: 'preserve shading' }),
      type: { ...type, id: 'colour_regions', params: [
        { name: 'flatten', label: 'Flatten shading', kind: 'float', default: 2 },
        { name: 'edge_sensitivity', label: 'Boundary colour tolerance', kind: 'float', default: 30 },
        { name: 'width_mm', label: 'Artwork width', kind: 'float', default: 184 },
      ] }, info: null, selected: [], onSelect: () => {},
    }))
    expect(preserve).not.toContain('Flatten shading')
    expect(preserve).not.toContain('Boundary colour tolerance')
    expect(preserve).toContain('Artwork width')
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

const rollUpSeams: NodeType = {
  id: 'roll_up_seams', label: 'Roll-up seams', stage: 'post', experimental: true,
  inputs: [{ name: 'body', type: 'body', required: true }],
  outputs: [{ name: 'parts', type: 'parts' }, { name: 'stiffeners', type: 'parts' }, { name: 'solid', type: 'solid' }],
  params: [], doc: 'Adds roll-up seams.',
}

test('experimental catalogue labels stay visible for renamed nodes and are opt-in', () => {
  const render = (type: NodeType, title?: string) => renderToStaticMarkup(createElement(CatalogueLabel, { type, title }))
  expect(render(rollUpSeams)).toContain('>Experimental</small>')
  expect(render(rollUpSeams, 'My plate')).toContain('My plate<small')
  const { experimental: _, ...ordinary } = rollUpSeams
  expect(render(ordinary)).toBe('Roll-up seams')
  expect(render({ ...ordinary, experimental: false })).toBe('Roll-up seams')
  expect(render({ ...ordinary, id: 'another_node', experimental: true })).toContain('>Experimental</small>')
})

test('canvas, inspector and workbench label experimental catalogue nodes without marking them as findings', async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: false }) } })
  try {
    const [{ useStudio }, { default: Inspector }, { default: StudioNodeView }, { default: Workbench }, { default: Report }] = await Promise.all([
      import('../src/store'), import('../src/Inspector'), import('../src/StudioNode'), import('../src/Workbench'), import('../src/Report'),
    ])
    const originalState = { ...useStudio.getState() }
    const initialState = useStudio.getInitialState()
    const originalInitialState = { ...initialState }
    const originalPeekInfo = api.peekInfo
    const node = { ...studioNode('seams', rollUpSeams.id), data: { type: rollUpSeams.id, params: {}, title: 'My plate' } }
    try {
      for (const experimental of [true, false, undefined]) {
        const state = {
          nodes: [node], edges: [], runs: {}, selected: node.id, bench: node.id,
          types: { [rollUpSeams.id]: { ...rollUpSeams, experimental } },
        }
        // React's server renderer reads Zustand's initial snapshot, not its live state.
        Object.assign(initialState, state)
        useStudio.setState(state)
        const canvas = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(StudioNodeView, {
          id: node.id, data: node.data, selected: false, type: 'studio', dragging: false,
          zIndex: 0, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0,
          draggable: true, selectable: true, deletable: true,
        })))
        const inspector = renderToStaticMarkup(createElement(Inspector))
        const workbench = renderToStaticMarkup(createElement(Workbench))
        for (const [surface, markup] of Object.entries({ canvas, inspector, workbench }))
          expect(markup.includes('>Experimental</small>'), surface).toBe(experimental === true)
        expect(canvas).toContain(`aria-label="My plate node${experimental ? ', Experimental' : ''}, not run"`)
        expect(canvas).not.toContain('problem-warn')
        expect(canvas).not.toContain('aria-label="Findings"')
        for (const port of rollUpSeams.outputs) expect(canvas).toContain(`data-handleid="${port.name}"`)
        expect(inspector).toContain('Roll-up seams')
        expect(workbench).toContain('My plate')
      }
      api.peekInfo = (_key, output) => output === 'solid'
        ? { stats: { roll_up: { warnings: ['Check the rails'] } } }
        : { kind: 'parts', meta: { roll_up: { warnings: ['Check the rails'], tiles: [{ report: { warnings: ['Check tile clearance'] } }] }, hinge: { warnings: ['Check split spacing'] } } }
      const state = {
        runs: { [node.id]: { state: 'done' as const, stale: false, key: 'seams-result', outputs: Object.fromEntries(rollUpSeams.outputs.map((o) => [o.name, { type: o.type, available: true }])) } },
      }
      Object.assign(initialState, state)
      useStudio.setState(state)
      const canvas = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(StudioNodeView, {
        id: node.id, data: node.data, selected: false, type: 'studio', dragging: false,
        zIndex: 0, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0,
        draggable: true, selectable: true, deletable: true,
      })))
      const inspector = renderToStaticMarkup(createElement(Inspector))
      const report = renderToStaticMarkup(createElement(Report))
      for (const markup of [canvas, inspector, report]) {
        expect(markup.match(/Check the rails/g)).toHaveLength(1)
        expect(markup).toContain('Check tile clearance')
        expect(markup).toContain('Check split spacing')
      }
      expect(canvas).toContain('problem-warn')
      expect(report).toContain('verdict check')
      state.runs[node.id].stale = true
      expect(renderToStaticMarkup(createElement(Inspector))).not.toContain('Check the rails')
      expect(renderToStaticMarkup(createElement(Report))).not.toContain('Check the rails')
    } finally {
      api.peekInfo = originalPeekInfo
      Object.assign(initialState, originalInitialState)
      useStudio.setState(originalState, true)
    }
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('node search shows and matches Experimental while preserving ordinary actions and limits', () => {
  const actions: PaletteAction[] = [
    { id: 'node:roll_up_seams', title: rollUpSeams.label, note: 'finish · Adds seams.', experimental: true, run: () => {} },
    { id: 'node:bridges', title: 'Bridges', note: 'finish · Adds bridges.', run: () => {} },
    { id: 'node:stable', title: 'Stable node', note: 'prepare', experimental: false, run: () => {} },
  ]
  const markup = renderToStaticMarkup(createElement(CommandPalette, { actions, onClose: () => {} }))
  expect(markup.match(/>Experimental<\/small>/g)).toHaveLength(1)
  expect(markup).toContain('Roll-up seams')
  expect(paletteItems(actions, ' EXPERIMENTAL ')).toEqual([actions[0]])
  expect(paletteItems(actions, 'roll-up')).toEqual([actions[0]])
  expect(paletteItems(actions, 'finish')).toEqual(actions.slice(0, 2))
  expect(paletteItems(actions, 'bridges')).toEqual([actions[1]])
  expect(paletteItems(actions, 'missing')).toEqual([])
  expect(paletteItems(Array.from({ length: 20 }, () => actions[0]), '')).toHaveLength(14)
})

test('roll-up seams ports describe body, parts, stiffeners and optional solid without changing compatibility', () => {
  expect(portTitle('roll_up_seams', 'in', 'body', 'body', true)).toContain('Takes a solid or parts')
  expect(portText('roll_up_seams', 'in', 'body').hint).toContain('flat plate at least 3 mm thick')
  expect(portText('roll_up_seams', 'in', 'body').hint).toContain('Run Bridges and any split before Roll-up seams')
  expect(portText('roll_up_seams', 'out', 'parts').hint).toContain('roll-up seams')
  expect(portTitle('roll_up_seams', 'out', 'stiffeners', 'parts', true)).toContain('stiffeners: parts')
  expect(portText('roll_up_seams', 'out', 'stiffeners').hint).toContain('separate stiffener parts')
  expect(portText('roll_up_seams', 'out', 'stiffeners').hint).toContain('Rails are experimental')
  expect(portTitle('roll_up_seams', 'out', 'solid', 'solid', true)).toContain('solid: solid')
  expect(canLink('solid', 'body')).toBe(true)
  expect(canLink('parts', 'body')).toBe(true)
  expect(canLink('parts', 'parts')).toBe(true)
  expect(canLink('mask', 'body')).toBe(false)
})

test('port presentation keeps primary data first without mutating catalogue order or calling alternatives optional', () => {
  const inputs = [{ name: 'support', required: false }, { name: 'image', required: true }]
  expect(orderedPorts('example', 'in', inputs).map((p) => p.name)).toEqual(['image', 'support'])
  expect(inputs.map((p) => p.name)).toEqual(['support', 'image'])
  expect(orderedPorts('roll_up_seams', 'out', rollUpSeams.outputs).map((p) => p.name)).toEqual(['parts', 'solid', 'stiffeners'])
  const alternative = portTitle('vector_stencil', 'in', 'tiles', 'tiles', false)
  expect(alternative).toContain('Alternative input')
  expect(alternative).not.toContain('Optional')
})

test('node status distinguishes previous results from completed nodes while other work is running', async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
  try {
    const { runSummary } = await import('../src/NodeActions')
    expect(runSummary({ state: 'done', ms: 1234 }, true)).toBe('done · 1.2 s')
    expect(runSummary({ state: 'done', key: 'old', stale: true }, true)).toBe('waiting to update · showing previous result')
    expect(runSummary({ state: 'done', key: 'old', stale: true })).toBe('out of date · showing previous result')
    expect(runSummary({ state: 'running', key: 'old', progress: 0.42, message: 'Building mesh' }))
      .toBe('updating · 42% · showing previous result · Building mesh')
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('roll-up and hinge metadata warnings become readiness findings for solids, parts and individual tiles', () => {
  const warning = (text: string) => ({ level: 'warn', text })
  expect(badgesFor('roll_up_seams', {}, { kind: 'solid', stats: { roll_up: { warnings: ['Check rails'] } } }))
    .toEqual([warning('Check rails')])
  expect(badgesFor('roll_up_seams', {}, { kind: 'parts', meta: { roll_up: {
    warnings: ['Check flatness'], tiles: [
      { tile: 'a', report: { warnings: ['Tile a clearance'] } },
      { tile: 'b', report: { warnings: ['Tile b clearance'] } },
    ],
  } } })).toEqual([warning('Check flatness'), warning('Tile a clearance'), warning('Tile b clearance')])
  expect(badgesFor('split', {}, { kind: 'parts', meta: { hinge: { warnings: ['Split before Roll-up'] } } }))
    .toEqual([warning('Split before Roll-up')])
  expect(badgesFor('pads', {}, { kind: 'parts', meta: { roll_up: { warnings: ['Inherited rail warning'] } } }))
    .toEqual([warning('Inherited rail warning')])
})

test('roll metadata without warnings or malformed warning lists does not create findings', () => {
  for (const info of [null, {}, { stats: { roll_up: { warnings: [] } } }, { meta: { roll_up: {
    warnings: 'not an array', tiles: [null, {}, { report: { warnings: [null, {}, 5, '', '  '] } }],
  }, hinge: { warnings: {} } } }])
    expect(badgesFor('roll_up_seams', {}, info)).toEqual([])
  expect(badgesFor('roll_up_seams', {}, { meta: { roll_up: { tiles: {} } } })).toEqual([])
  expect(badgesFor('roll_up_seams', {}, { stats: { watertight: false, roll_up: { warnings: ['Check rails'] } } }))
    .toContainEqual({ level: 'error', text: 'mesh is not watertight' })
})

test('migration renames legacy nodes, remaps their input, and extracts bridges', () => {
  const nodes = [
    studioNode('source', 'source'),
    studioNode('old', 'bridge_fragments', { bridge_mm: 0.8 }, 10, 20),
    studioNode('stencil', 'stencil', { bridge_mm: 0.6, bridges_per_island: 2, bridge_islands: true, width_mm: 50 }),
    studioNode('end', 'mesh_export'),
  ]
  const edges = [
    edge('source', 'solid', 'old', 'parts'),
    edge('stencil', 'solid', 'end', 'body'),
  ]
  const result = migrateProject(nodes, edges)

  expect(result.nodes.find((n) => n.id === 'old')?.data.type).toBe('bridges')
  expect(result.edges[0]).toEqual(edge('source', 'solid', 'old', 'body'))
  expect(result.nodes.find((n) => n.id === 'stencil')?.data.params).toEqual({ width_mm: 50 })
  expect(result.nodes.find((n) => n.id === 'stencil-bridges')?.data.params).toEqual({ bridge_mm: 0.6, bridges_per_island: 2, bridge_min_contact_mm: 0 })
  expect(result.edges).toContainEqual(edge('stencil', 'solid', 'stencil-bridges', 'body'))
  expect(result.edges).toContainEqual(edge('stencil-bridges', 'solid', 'end', 'body'))
})

test('migration honors disabled bridging and avoids generated node ID collisions', () => {
  const result = migrateProject([
    studioNode('a', 'vector_stencil', { bridge_islands: true }),
    studioNode('a-bridges', 'bridges'),
    studioNode('b', 'tiles', { bridge_islands: false, bridge_passes: 3, width_mm: 90 }),
  ], [])
  expect(result.nodes.map((n) => n.id)).toContain('a-bridges_')
  expect(result.nodes.find((n) => n.id === 'b')?.data.params).toEqual({ width_mm: 90 })
  expect(result.nodes.some((n) => n.id === 'b-bridges')).toBe(false)
})

test('bridge contact migration preserves old geometry, explicit targets and idempotence', () => {
  const result = migrateProject([
    studioNode('old', 'bridges'),
    studioNode('new', 'bridges', { bridge_min_contact_mm: 3 }),
  ], [])
  expect(result.nodes[0].data.params.bridge_min_contact_mm).toBe(0)
  expect(result.nodes[1].data.params.bridge_min_contact_mm).toBe(3)
  expect(migrateProject(result.nodes, result.edges)).toEqual(result)
})

test('bridge contact shortfalls appear on solids and parts', () => {
  const text = 'stencil_r2c1.stl: 1 bridge contact below the 3.00 mm target'
  for (const info of [
    { stats: { bridge_contacts: { warnings: [text] } } },
    { kind: 'parts', meta: { bridge_contacts: { warnings: [text] } } },
    { kind: 'parts', meta: { bridged_fragments: { warnings: [text] } } },
  ]) expect(badgesFor('bridges', {}, info)).toContainEqual({ level: 'warn', text })
})

test('planning includes dependencies of requested targets and orders ready work by cost', () => {
  const nodes = ['source', 'slow', 'quick', 'target', 'unused'].map((id) => ({ id, type: id }))
  const edges = [
    { from: ['source', 'out'], to: ['slow', 'in'] },
    { from: ['source', 'out'], to: ['quick', 'in'] },
    { from: ['slow', 'out'], to: ['target', 'left'] },
    { from: ['quick', 'out'], to: ['target', 'right'] },
  ] as const
  expect(plan(nodes, edges as never, ['target'], { slow: 90, quick: 10 })).toEqual(['source', 'quick', 'slow', 'target'])
  expect(plan(nodes, edges as never, ['quick'])).toEqual(['source', 'quick'])
  expect(ancestorsOf('target', edges as never)).toEqual(new Set(['target', 'slow', 'quick', 'source']))
  expect(plan(nodes, [...edges, { from: ['target', 'out'], to: ['slow', 'cycle'] }] as never, ['target'])).toBeNull()
})

test('a preview run targets only its node and closing it allows a full run', async () => {
  const { runGraph, useStudio } = await import('../src/store')
  const originalRun = api.run
  const calls: (string[] | undefined)[] = []
  api.run = async (_graph, targets) => {
    calls.push(targets)
    return { status: 'done', log: [] }
  }
  try {
    useStudio.setState({
      nodes: [studioNode('source', 'source'), studioNode('work', 'trace'), studioNode('next', 'stencil')],
      edges: [edge('source', 'image', 'work', 'image'), edge('work', 'shapes', 'next', 'shapes')],
      runs: {}, bench: 'work', error: null,
    })
    await runGraph()
    useStudio.setState({ bench: null })
    await runGraph()
    expect(calls).toEqual([['work'], undefined])
  } finally {
    api.run = originalRun
    useStudio.setState({ nodes: [], edges: [], runs: {}, bench: null, busy: false, error: null })
  }
})

test('split planning balances exclusive branches and avoids splitting an unpriced first run', () => {
  const edges = [
    { from: ['root', 'out'], to: ['left', 'in'] },
    { from: ['root', 'out'], to: ['right', 'in'] },
  ]
  const split = splitPlan(edges as never, ['root', 'left', 'right'], { root: 100, left: 1000, right: 900 }, () => 0)
  expect(split).not.toBeNull()
  expect(split!.targets.flat().sort()).toEqual(['left', 'right'])
  expect(split!.owner.get('root')).toBeDefined()
  expect(splitPlan(edges as never, ['root', 'left', 'right'], {}, () => 0)).toBeNull()
})

const layout: LayoutInfo = {
  width: 100, height: 100, xs: [0, 50, 100], ys: [0, 50, 100], auto_xs: [0, 50, 100], auto_ys: [0, 50, 100],
  pocket_list: [
    { key: 'p1', axis: 0, seam: 1, s: 30, u: 20, auto_u: 18, block: [45, 10, 55, 30], range: [10, 40] },
    { key: 'p2', axis: 0, seam: 1, s: 40, u: 40, auto_u: 40, block: [45, 35, 55, 45], range: [30, 45] },
  ],
  min_tile: 20, max: [60, 60], gap: 2, quantum: 5, edits_ignored: 0,
}

test('layout edits parse safely, omit empty edits, and snap valid seams', () => {
  expect(parseEdits('{bad')).toEqual({ seams: {}, pockets: {} })
  expect(isEmpty(parseEdits('{}'))).toBe(true)
  expect(stringify({ seams: {}, pockets: {} })).toBe('')
  expect(parseEdits(stringify({ seams: { x1: 5 }, pockets: {} }))).toEqual({ seams: { x1: 5 }, pockets: {} })
  expect(checkSeam(layout, 0, 1, 53)).toEqual({ v: 55 })
  expect(checkSeam(layout, 0, 1, 13).why).toContain('connectors need at least')
})

test('layout hit testing prioritizes blocks and rejects colliding pocket drags', () => {
  expect(hitTest(layout, 50, 20, 2)).toEqual({ kind: 'pocket', key: 'p1' })
  expect(hitTest(layout, 51, 70, 2)).toEqual({ kind: 'seam', axis: 0, i: 1 })
  expect(checkPocket(layout, 'p1', 42).why).toContain('stay on its seam')
  expect(checkPocket(layout, 'p1', 30).why).toContain('touch the block')
  expect(applyDrag(layout, { seams: { x1: 3 }, pockets: { p1: 0.5 } }, { kind: 'seam', axis: 0, i: 1, v: 50 }))
    .toEqual({ seams: {}, pockets: { p1: 0.5 } })
})

test('ETA estimates active progress and unfinished stale nodes but ignores cached results', () => {
  nodeStarts.work = 1_000
  expect(etaSeconds({ work: { state: 'running', progress: 0.5 }, cached: { state: 'done', stale: true, cached: true, ms: 500 } }, 5_000))
    .toBe(4)
  expect(etaSeconds({ next: { state: 'done', stale: true, cached: false, ms: 3_000 } }, 0)).toBe(3)
  expect(etaSeconds({ done: { state: 'done', cached: true, ms: 3_000 } }, 0)).toBeNull()
  delete nodeStarts.work
})

test('ETA formatting keeps short, seconds, and minutes labels readable', () => {
  expect(formatEta(0.9)).toBe('almost done')
  expect(formatEta(12)).toBe('~12 s left')
  expect(formatEta(90)).toBe('~2 min left')
})

test('badges report threshold findings and distinguish serious from minor paint loss', () => {
  expect(badgesFor('mesh', {}, { stats: { islands_remaining: 2, watertight: false, triangles: 1_600_000 } })).toEqual([
    { level: 'error', text: '2 islands remain' },
    { level: 'error', text: 'mesh is not watertight' },
    { level: 'warn', text: '1.6 M triangles: heavy to slice' },
  ])
  expect(badgesFor('tiles', {}, { kind: 'tiles', paint_under_blocks_mm2: 6, paint_mm2: 100 })).toContainEqual({
    level: 'warn', text: '6 mm² of paint under connector blocks (6.0% of the artwork)',
  })
  expect(badgesFor('mask', {}, { kind: 'mask', coverage: 0.999 })).toContainEqual({ level: 'warn', text: 'mask is almost all paint' })
})

test('upstream island findings soften only when current downstream bridges resolve them', () => {
  const originalPeekInfo = api.peekInfo
  api.peekInfo = () => ({ stats: { islands_found: 1, islands_remaining: 0 } })
  const graph = {
    nodes: [studioNode('stencil', 'stencil'), studioNode('bridges', 'bridges')],
    edges: [edge('stencil', 'solid', 'bridges', 'body')],
    runs: { bridges: { state: 'done' as const, key: 'fresh', outputs: { solid: { available: true, type: 'solid' as const } } } },
    types: { bridges: { id: 'bridges', label: 'Bridges', stage: 'post' as const, inputs: [], outputs: [{ name: 'solid', type: 'solid' as const }], params: [], doc: '' } },
  }
  try {
    expect(badgesForNode(graph, 'stencil', 'solid', { stats: { islands_remaining: 1 } })).toEqual([
      { level: 'info', text: '1 island bridged downstream' },
    ])
    graph.runs.bridges.stale = true
    expect(badgesForNode(graph, 'stencil', 'solid', { stats: { islands_remaining: 1 } })[0].level).toBe('error')
    expect(badgesForNode(graph, 'missing', 'solid', null)).toEqual([])
  } finally {
    api.peekInfo = originalPeekInfo
  }
})

test('store loading migrates and fills defaults while clearing transient run and selection state', async () => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) },
  })
  const { useStudio } = await import('../src/store')
  const state = useStudio.getState()
  state.setTypes([{
    id: 'remesh', label: 'Remesh', stage: 'post', inputs: [], outputs: [], doc: '',
    params: [{ name: 'quality', label: 'Quality', kind: 'int', default: 4 }],
  }])
  useStudio.setState({
    selected: 'old', runs: { old: { state: 'done', key: 'cached' } },
  })
  state.load([studioNode('old', 'complexity', { detail: 2 })], [])
  expect(useStudio.getState().nodes[0].data).toMatchObject({ type: 'remesh', params: { detail: 2, quality: 4 } })
  expect(useStudio.getState().runs).toEqual({})
  expect(useStudio.getState().selected).toBeNull()
})

test('templates continue from an image output and retain its upstream graph', async () => {
  const { useStudio } = await import('../src/store')
  const type = (
    id: string,
    inputs: NodeType['inputs'],
    outputs: NodeType['outputs'],
    stage: NodeType['stage'] = 'trace',
  ): NodeType => ({ id, label: id, stage, inputs, outputs, params: [], doc: '' })
  useStudio.getState().setTypes([
    type('source', [], [{ name: 'image', type: 'image' }]),
    type('transform', [{ name: 'image', type: 'image', required: true }], [{ name: 'image', type: 'image' }]),
    type('threshold', [{ name: 'image', type: 'image', required: true }], [{ name: 'mask', type: 'mask' }]),
    type('stencil', [{ name: 'mask', type: 'mask', required: true }], [{ name: 'solid', type: 'solid' }], 'stencil'),
    type('bridges', [{ name: 'body', type: 'solid', required: true }], [{ name: 'solid', type: 'solid' }], 'post'),
  ])
  const state = useStudio.getState()
  const source = state.addNode('source')
  const transform = state.addNode('transform')
  const unrelated = state.addNode('source')
  state.connect({ source, sourceHandle: 'image', target: transform, targetHandle: 'image' })

  useStudio.getState().starter('', '', { nodeId: transform, output: 'image' })

  const graph = useStudio.getState()
  expect(graph.nodes.map((node) => node.id)).not.toContain(unrelated)
  expect(graph.nodes.find((node) => node.id === transform)?.data.type).toBe('transform')
  expect(graph.edges).toContainEqual(expect.objectContaining({ source, target: transform }))
  const threshold = graph.nodes.find((node) => node.data.type === 'threshold')
  expect(threshold).toBeDefined()
  expect(graph.edges).toContainEqual(expect.objectContaining({ source: transform, sourceHandle: 'image', target: threshold?.id }))
})

test('store removal prunes connected edges and clears selected node', async () => {
  const { useStudio } = await import('../src/store')
  const source = studioNode('source', 'source')
  const target = studioNode('target', 'stencil')
  useStudio.setState({ nodes: [source, target], edges: [edge('source', 'image', 'target', 'mask')], selected: 'target' })
  useStudio.getState().removeNode('target')
  expect(useStudio.getState().nodes.map((n) => n.id)).toEqual(['source'])
  expect(useStudio.getState().edges).toEqual([])
  expect(useStudio.getState().selected).toBeNull()
})
