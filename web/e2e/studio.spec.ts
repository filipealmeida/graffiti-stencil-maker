import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { deflateSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import type { NodeRun } from '../src/api'
import type { WorkerRequest, WorkerResponse } from '../src/workerProtocol'

// A 160x120 PNG with a dark disc on white, enough to give the stencil real work.
function png(w = 160, h = 120): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = (x - 80) ** 2 + (y - 60) ** 2 < 40 ** 2 && (x - 80) ** 2 + (y - 60) ** 2 > 18 ** 2
      const o = y * (w * 3 + 1) + 1 + x * 3
      raw.fill(dark ? 0 : 255, o, o + 3)
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length)
    const td = Buffer.concat([Buffer.from(t), d])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

async function openAiNode(page: Page, backend: 'unsloth' | 'comfyui' | 'openrouter' = 'unsloth') {
  await page.goto('/')
  await page.locator('#open-project').setInputFiles({
    name: 'ai-test.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 2, graph: {
        nodes: [
          { id: 'ai', type: 'studio', position: { x: 40, y: 60 }, data: { type: 'ai_image', params: {
            backend, url: 'http://ai.test', chat_url: 'http://ai.test', prompt: 'a fern',
            width: 512, height: 512, seed: 42, steps: 8,
          } } },
          { id: 'threshold', type: 'studio', position: { x: 420, y: 60 }, data: { type: 'threshold', params: {} } },
        ],
        edges: [{ id: 'image-link', source: 'ai', sourceHandle: 'image', target: 'threshold', targetHandle: 'image' }],
      }, images: {}, models: {},
    })),
  })
  await page.locator('.react-flow__node[data-id="ai"]').click()
  return page.locator('.inspector')
}

test('AI preview discovers online image models, generates and imports an offline image', async ({ page }) => {
  test.setTimeout(30_000)
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker') })
  let lists = 0
  let generations = 0
  let fail = false
  await page.route('http://ai.test/**', async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    } })
    if (request.url().endsWith('/images/models')) {
      lists++
      expect(request.headers().authorization).toBeUndefined()
      return route.fulfill({ json: { data: [{ id: 'vendor/image', name: 'Image model', supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
        resolution: { type: 'enum', values: ['1K', '2K'] },
        quality: { type: 'enum', values: ['low', 'high'] },
      } }, { id: 'vendor/edit', name: 'Editing model', supported_parameters: {
        input_references: { type: 'range', min: 1, max: 1 },
      } }] } })
    }
    expect(request.url()).toContain('/images')
    expect(request.headers().authorization).toBe('Bearer online-test-key')
    expect(request.postDataJSON()).toEqual({ model: 'vendor/image', prompt: 'a fern',
      response_format: 'b64_json', aspect_ratio: '16:9', resolution: '2K', quality: 'high' })
    generations++
    if (fail) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { data: [{ b64_json: png().toString('base64'), media_type: 'image/png' }] } })
  })
  await openAiNode(page, 'openrouter')
  await page.locator('.react-flow__node[data-id="ai"]').dblclick()
  const preview = page.getByRole('dialog', { name: /AI Image preview/ })
  await expect(preview).toBeVisible()
  await preview.getByLabel('API key (this URL, session only)').first().fill('online-test-key')
  expect(lists).toBe(0)
  expect(generations).toBe(0)
  await preview.getByRole('button', { name: 'Load available image models' }).click()
  await expect(preview).toContainText('2 image models available')
  await preview.getByLabel('Image model', { exact: true }).fill('vendor/edit')
  await expect(preview).toContainText('This model requires a reference image')
  await expect(preview.getByRole('button', { name: 'Generate image', exact: true })).toBeDisabled()
  await preview.getByLabel('Image model', { exact: true }).fill('vendor/image')
  await preview.getByLabel('Aspect ratio').selectOption('16:9')
  await preview.getByRole('combobox', { name: 'Resolution', exact: true }).selectOption('2K')
  await preview.getByRole('combobox', { name: 'Quality', exact: true }).selectOption('high')
  await preview.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(preview.getByRole('status')).toHaveText('Image generated')
  await expect(preview.locator('.bench-view canvas')).toBeVisible()
  expect(generations).toBe(1)
  await expect(preview.getByText('Last image seed:')).toHaveCount(0)

  fail = true
  await preview.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(preview.getByRole('alert')).toContainText('503')
  await expect(preview.getByRole('button', { name: 'Download' })).toBeEnabled()
  await expect(preview.locator('.bench-view canvas')).toBeVisible()
  await preview.getByLabel('Import image').setInputFiles({ name: 'external.png', mimeType: 'image/png', buffer: png(64, 64) })
  await expect(preview.getByRole('status')).toHaveText('Image imported')
  await expect(preview.getByRole('alert')).toHaveCount(0)
  await preview.getByRole('button', { name: 'Close preview' }).click()
  await expect(page.locator('.react-flow__node[data-id="threshold"] .node-summary')).toContainText('done')
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')])
  const saved = readFileSync((await download.path())!, 'utf8')
  expect(saved).not.toContain('online-test-key')
  const project = JSON.parse(saved)
  expect(project.images[project.graph.nodes[0].data.params.image_id].base64).toBe(png(64, 64).toString('base64'))
  await page.reload()
  await page.locator('.react-flow__node[data-id="ai"]').dblclick()
  const restored = page.getByRole('dialog', { name: /AI Image preview/ })
  await expect(restored.getByLabel('API key (this URL, session only)').first()).toHaveValue('')
  await expect(restored.getByRole('button', { name: 'Download' })).toBeEnabled()
  expect(lists).toBe(1)
  expect(generations).toBe(2)
})

test('AI image imports WebP as a persistent PNG', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker') })
  const panel = await openAiNode(page)
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 32
    return canvas.toDataURL('image/webp').split(',')[1]
  })
  await panel.getByLabel('Import image').setInputFiles({ name: 'external.webp', mimeType: 'image/webp', buffer: Buffer.from(base64, 'base64') })
  await expect(panel.getByRole('status')).toHaveText('Image imported')
  await expect(page.locator('.react-flow__node[data-id="threshold"] .node-summary')).toContainText('done')
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')])
  const project = JSON.parse(readFileSync((await download.path())!, 'utf8'))
  const stored = project.images[project.graph.nodes[0].data.params.image_id]
  expect(stored.name).toBe('external.png')
  expect(Buffer.from(stored.base64, 'base64').subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
})

test('AI image chat and generation are explicit, save offline images, and never persist keys', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker') })
  let images = 0
  let chats = 0
  await page.route('http://ai.test/**', async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    } })
    expect(request.headers().authorization).toBe('Bearer session-test-key')
    if (request.url().endsWith('/v1/chat/completions')) {
      chats++
      expect(request.postDataJSON().messages.at(-1).content).toContain('round pot')
      return route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: 'a fern in a round pot, bold stencil' } }] } })
    }
    expect(request.url()).toContain('/v1/images/generations')
    images++
    expect(request.postDataJSON()).toMatchObject({ prompt: 'a fern in a round pot, bold stencil', width: 512, height: 512, seed: 42, n: 1, guidance: 1, response_format: 'b64_json' })
    return route.fulfill({ json: { data: [{ b64_json: png(512, 512).toString('base64') }] } })
  })
  const panel = await openAiNode(page)
  await panel.getByLabel('API key (this URL, session only)', { exact: true }).first().fill('session-test-key')
  await panel.getByLabel('Describe an image or change').fill('Use a round pot')
  expect(images).toBe(0)
  expect(chats).toBe(0)
  await panel.getByRole('button', { name: 'Refine prompt', exact: true }).click()
  await expect(panel.getByLabel('Image prompt', { exact: true })).toHaveValue('a fern in a round pot, bold stencil')
  expect(images).toBe(0)
  await panel.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(panel.getByRole('status')).toHaveText('Image generated')
  await expect(page.locator('.react-flow__node[data-id="threshold"] .node-summary')).toContainText('done')
  await expect(panel.locator('.result img')).toBeVisible()
  expect(images).toBe(1)

  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')])
  const path = await download.path()
  const saved = readFileSync(path!, 'utf8')
  expect(saved).not.toContain('session-test-key')
  const project = JSON.parse(saved)
  expect(project.graph.nodes[0].data.params.messages).toHaveLength(2)
  expect(project.images[project.graph.nodes[0].data.params.image_id].base64).toBe(png(512, 512).toString('base64'))

  await page.reload()
  await expect(page.locator('.react-flow__node[data-id="threshold"] .node-summary')).toContainText('done')
  await page.locator('.react-flow__node[data-id="ai"]').click()
  await expect(panel.getByLabel('API key (this URL, session only)', { exact: true }).first()).toHaveValue('')
  expect(images).toBe(1)
  expect(chats).toBe(1)
})

test('AI ComfyUI decodes latents and preserves its last image on failure or cancellation', async ({ page }) => {
  let images = 0
  let mode: 'success' | 'error' | 'pending' = 'success'
  let deleted = false
  await page.route('http://ai.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/prompt') {
      images++
      const graph = route.request().postDataJSON().prompt
      expect(graph['9']).toEqual({ class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } })
      expect(graph['10'].inputs.images).toEqual(['9', 0])
      return route.fulfill({ json: { prompt_id: 'own-prompt' } })
    }
    if (path === '/queue') {
      expect(route.request().postDataJSON()).toEqual({ delete: ['own-prompt'] })
      deleted = true
      return route.fulfill({ json: {} })
    }
    if (path.startsWith('/history/')) return route.fulfill({ json: mode === 'pending' ? {} : { 'own-prompt': mode === 'error'
      ? { status: { status_str: 'error' } }
      : { status: { completed: true }, outputs: { '10': { images: [{ filename: 'fern.png', subfolder: '', type: 'output' }] } } } } })
    expect(path).toBe('/view')
    return route.fulfill({ contentType: 'image/png', body: png(512, 512) })
  })
  const panel = await openAiNode(page, 'comfyui')
  await panel.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(panel.getByRole('status')).toHaveText('Image generated')
  await expect(panel.locator('.result img')).toBeVisible()
  const preview = await panel.locator('.result img').getAttribute('src')
  mode = 'error'
  await panel.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('ComfyUI execution failed')
  await expect(panel.locator('.result img')).toHaveAttribute('src', preview!)
  mode = 'pending'
  await panel.getByRole('button', { name: 'Generate image', exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('ComfyUI queued or generating')
  await panel.getByRole('button', { name: 'Cancel AI request' }).click()
  await expect(panel.getByRole('status')).toContainText('Cancelled locally')
  await expect(panel.locator('.result img')).toHaveAttribute('src', preview!)
  expect(deleted).toBe(true)
  expect(images).toBe(3)
})

async function open(page: Page, template: string | null = 'Simple', image = { name: 'disc.png', mimeType: 'image/png', buffer: png() }) {
  if (process.env.STENCIL_SINGLE_ENGINE === '1') await page.context().route('**/pkg-mt/**', (route) => route.abort())
  await page.addInitScript(() => {
    const w = window as any
    w.__workers = 0
    w.__runs = 0
    const W = window.Worker
    w.Worker = function (...a: ConstructorParameters<typeof Worker>) { w.__workers++; return new W(...a) }
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, m: any, ...r: any[]) { if (m?.op === 'run') w.__runs++; return (post as any).call(this, m, ...r) }
  })
  await page.goto('/')
  await page.setInputFiles('label.btn input[type=file] >> nth=0', image)
  if (template) {
    await expect(page.locator('.react-flow__node').first()).toBeVisible()
    await page.getByRole('button', { name: /Templates/ }).click()
    await page.locator('.menu button').filter({ has: page.getByText(template, { exact: true }) }).click()
    const previewStatus = page.locator('.bench-status')
    if (await previewStatus.isVisible()) await expect(previewStatus).toContainText('done', { timeout: 60_000 })
    else await settled(page)
  }
}

async function openLegacyColour(page: Page) {
  if (process.env.STENCIL_SINGLE_ENGINE === '1') await page.context().route('**/pkg-mt/**', (route) => route.abort())
  const node = (id: string, type: string, x: number, params = {}) => ({ id, type: 'studio', position: { x, y: 60 }, data: { type, params } })
  const link = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({
    id: `${source}-${target}`, source, sourceHandle, target, targetHandle,
  })
  await page.goto('/')
  await page.locator('#open-project').setInputFiles({
    name: 'legacy-colour.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 2,
      graph: {
        nodes: [
          node('source', 'source', 40, { image_id: 'legacy-colour', resolution_percent: 100 }),
          node('reduce', 'reduce', 320, { colours: 3 }), node('clean', 'clean_colours', 590),
          node('tones', 'tone_patterns', 860), node('stencil', 'stencil', 1200, { width_mm: 100 }),
        ],
        edges: [link('source', 'image', 'reduce', 'image'), link('reduce', 'image', 'clean', 'image'),
          link('clean', 'image', 'tones', 'image'), link('tones', 'mask', 'stencil', 'mask')],
      },
      images: { 'legacy-colour': { name: 'disc.png', base64: png().toString('base64') } },
    })),
  })
  await settled(page)
}

test('dropping an image file on the page loads it', async ({ page }) => {
  await page.goto('/')
  const dt = await page.evaluateHandle((b64) => {
    const d = new DataTransfer()
    d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'dot.png', { type: 'image/png' }))
    return d
  }, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
  await page.locator('.react-flow').dispatchEvent('dragover', { dataTransfer: dt })
  await page.locator('.react-flow').dispatchEvent('drop', { dataTransfer: dt })
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' })).toBeVisible()
})

test('dropping a second image swaps the picture of the existing graph', async ({ page }) => {
  await page.goto('/')
  const drop = async (name: string) => {
    const dt = await page.evaluateHandle((name) => {
      const d = new DataTransfer()
      d.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))], name, { type: 'image/png' }))
      return d
    }, name)
    await page.locator('.react-flow').dispatchEvent('drop', { dataTransfer: dt })
  }
  await drop('first.png')
  await expect(page.locator('.react-flow__node').filter({ hasText: 'first.png' })).toBeVisible()
  await drop('second.png')
  await expect(page.locator('.react-flow__node').filter({ hasText: 'second.png' })).toBeVisible()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'first.png' })).toHaveCount(0)
})

test('a dropped image builds the Vector template by default', async ({ page }) => {
  await open(page, null)
  const nodes = page.locator('.react-flow__node')
  await expect(nodes.filter({ hasText: 'Vector stencil' })).toBeVisible()
  await expect(nodes.filter({ hasText: 'Trace' })).toBeVisible()
})

test('colour regions template opens a preview-first vector workflow with editable physical scale', async ({ page }) => {
  await open(page, 'Colour regions')
  const preview = page.getByRole('dialog', { name: /Apply vector tone patterns preview/ })
  await expect(preview).toBeVisible()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' }).locator('[title=pending]')).toBeVisible()
  await expect(preview.getByRole('group', { name: 'Presets', exact: true })).toHaveCount(1)
  await expect(preview.getByRole('button', { name: 'original', exact: true })).toBeVisible()
  await expect(preview.getByRole('button', { name: 'regions', exact: true })).toBeVisible()
  await expect(preview.getByRole('button', { name: 'pattern', exact: true })).toBeVisible()
  await expect(preview.getByRole('group', { name: 'Vector pattern artwork' })).toBeVisible()
  await preview.locator('.region-palette button').first().click()
  await expect(preview.getByRole('combobox', { name: 'Lattice members are' }).first()).toHaveValue('retained material')
  await preview.getByRole('combobox', { name: 'Colour treatment' }).selectOption('pattern')
  await preview.getByRole('combobox', { name: 'Pattern kind' }).selectOption('lines')
  await preview.getByRole('combobox', { name: 'Control pattern by' }).first().selectOption('paint coverage')
  await expect(preview.getByRole('spinbutton', { name: 'Target paint coverage' }).first()).toBeVisible()
  await expect(preview.locator('fieldset').getByRole('spinbutton', { name: 'Member width' })).toHaveCount(0)
  const artwork = preview.getByRole('group', { name: 'Vector pattern artwork' })
  await expect(artwork).toBeVisible()
  await preview.getByRole('button', { name: 'Zoom in', exact: true }).click()
  const box = (await artwork.boundingBox())!
  const phaseX = preview.getByRole('spinbutton', { name: 'Origin X', exact: true }).first()
  const phaseY = preview.getByRole('spinbutton', { name: 'Origin Y', exact: true }).first()
  await page.keyboard.down('Alt')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect.poll(async () => Math.abs(Number(await phaseX.inputValue())) + Math.abs(Number(await phaseY.inputValue()))).toBeGreaterThan(0)
  await expect(preview.locator('.bench-status')).toContainText('done')
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' }).locator('[title=pending]')).toBeVisible()
  await expect(preview.getByRole('group', { name: 'Presets', exact: true })).toHaveCount(1)
  await preview.getByRole('button', { name: 'Edit regions', exact: true }).click()
  const regions = page.getByRole('dialog', { name: /Build colour regions preview/ })
  await expect(regions.getByRole('group', { name: 'Presets', exact: true })).toHaveCount(1)
  await expect(regions.getByRole('spinbutton', { name: 'Artwork width' })).toHaveValue('184')
  await expect(regions.getByRole('group', { name: 'Vector colour regions' })).toBeVisible()
  await regions.getByRole('button', { name: 'View model', exact: true }).click()
  const model = page.getByRole('dialog', { name: /Vector stencil preview/ })
  await expect(model).toContainText('comes from the vector regions')
  await expect(model.getByRole('spinbutton', { name: 'Plate width' })).toHaveCount(0)
  await expect(model.getByRole('spinbutton', { name: 'Margin', exact: true })).toHaveValue('8')
  await model.getByRole('button', { name: 'Close preview', exact: true }).click()
  await settled(page)
})

test('vector preview zoom stays anchored to the cursor and toolbar zoom uses the centre', async ({ page }) => {
  await open(page, 'Colour regions')
  const preview = page.getByRole('dialog', { name: /Apply vector tone patterns preview/ })
  const artwork = preview.getByRole('group', { name: 'Vector pattern artwork' })
  let box = (await artwork.boundingBox())!
  let cursor = { x: Math.round(box.x + box.width * 0.7), y: Math.round(box.y + box.height * 0.35) }
  const at = (point: { x: number; y: number }) => artwork.evaluate((element, p) => {
    const svg = element as SVGSVGElement
    const result = new DOMPoint(p.x, p.y).matrixTransform(svg.getScreenCTM()!.inverse())
    return { x: result.x, y: result.y }
  }, point)
  const anchoredWheel = async (delta: number) => {
    const before = await at(cursor)
    const viewBox = await artwork.getAttribute('viewBox')
    await page.mouse.move(cursor.x, cursor.y)
    await page.mouse.wheel(0, delta)
    await expect(artwork).not.toHaveAttribute('viewBox', viewBox!)
    const after = await at(cursor)
    expect(after.x).toBeCloseTo(before.x, 5)
    expect(after.y).toBeCloseTo(before.y, 5)
  }
  await anchoredWheel(-100)
  await page.mouse.move(cursor.x, cursor.y)
  await page.mouse.down()
  await page.mouse.move(cursor.x + 30, cursor.y + 20, { steps: 4 })
  await page.mouse.up()
  await anchoredWheel(-100)
  await anchoredWheel(100)
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  for (const name of ['Zoom in', 'Zoom out']) {
    const before = await at(centre)
    await preview.getByRole('button', { name, exact: true }).click()
    const after = await at(centre)
    expect(after.x).toBeCloseTo(before.x, 5)
    expect(after.y).toBeCloseTo(before.y, 5)
  }
  await preview.getByRole('button', { name: 'Fit artwork', exact: true }).click()
  await expect(artwork).toHaveAttribute('viewBox', '0 0 160 120')
  // Exercise horizontal letterboxing as well as the initial vertical padding.
  await page.setViewportSize({ width: 1800, height: 720 })
  box = (await artwork.boundingBox())!
  cursor = { x: Math.round(box.x + box.width * 0.65), y: Math.round(box.y + box.height * 0.7) }
  await anchoredWheel(-100)
  await anchoredWheel(100)
  await expect(artwork).toHaveAttribute('viewBox', '0 0 160 120')
})

test('vector lattice gallery assigns supported patterns to the selected colour', async ({ page }) => {
  await open(page, 'Colour regions')
  const preview = page.getByRole('dialog', { name: /Apply vector tone patterns preview/ })
  const gallery = preview.getByRole('complementary', { name: 'Lattice patterns' })
  const palette = preview.locator('.region-palette button')
  await expect(gallery).toContainText('Select a colour')
  await expect(gallery.locator('.lattice-option').first()).toBeDisabled()
  await expect(gallery.locator('.lattice-option')).toHaveCount(51)
  await expect(gallery.getByText('hierarchical hexagon with kagome substructures', { exact: true })).toHaveCount(0)
  const first = (await palette.nth(0).getAttribute('aria-label'))!.replace('Select colour ', '')
  const second = (await palette.nth(1).getAttribute('aria-label'))!.replace('Select colour ', '')
  await palette.nth(0).click()
  const hexagon = gallery.getByRole('button', { name: `Apply hexagon to colour ${first}`, exact: true })
  await hexagon.click()
  await expect(hexagon).toHaveAttribute('aria-pressed', 'true')
  await expect(preview.getByRole('combobox', { name: 'Pattern kind' })).toHaveValue('hexagon')
  await preview.getByRole('spinbutton', { name: 'Cell size' }).first().fill('4')
  await gallery.getByLabel('Apply to').selectOption(second)
  await expect(palette.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await gallery.getByRole('button', { name: `Apply curved rectangle to colour ${second}`, exact: true }).click()
  await expect(preview.getByRole('combobox', { name: 'Pattern kind' })).toHaveValue('curved rectangle')
  await palette.nth(0).click()
  await expect(hexagon).toHaveAttribute('aria-pressed', 'true')
  await expect(preview.getByRole('spinbutton', { name: 'Cell size' }).first()).toHaveValue('4')
  await preview.getByRole('button', { name: 'Hide lattices' }).click()
  await expect(gallery).toHaveCount(0)
  await preview.getByRole('button', { name: 'Show lattices' }).click()
  await page.reload()
  await page.locator('.react-flow__node').filter({ hasText: 'Apply vector tone patterns' }).dblclick()
  const restored = page.getByRole('dialog', { name: /Apply vector tone patterns preview/ })
  await restored.getByRole('group', { name: 'Region colours' }).getByRole('button', { name: `Select colour ${first}` }).click()
  await expect(restored.getByRole('combobox', { name: 'Pattern kind' })).toHaveValue('hexagon')
  await expect(restored.getByRole('spinbutton', { name: 'Cell size' }).first()).toHaveValue('4')
  await restored.getByRole('group', { name: 'Region colours' }).getByRole('button', { name: `Select colour ${second}` }).click()
  await expect(restored.getByRole('combobox', { name: 'Pattern kind' })).toHaveValue('curved rectangle')
  await restored.getByRole('button', { name: 'Reset colour to defaults' }).click()
  await expect(restored.getByRole('button', { name: `Apply curved rectangle to colour ${second}` })).toHaveAttribute('aria-pressed', 'false')
})

test('colour palette merges persist through browser reload and can be reset', async ({ page }) => {
  await open(page, 'Colour regions')
  await page.getByRole('dialog').getByRole('button', { name: 'Edit regions', exact: true }).click()
  const preview = page.getByRole('dialog', { name: /Build colour regions preview/ })
  const palette = preview.locator('.region-palette button')
  await expect(palette).toHaveCount(2)
  await palette.nth(0).click()
  await palette.nth(1).click()
  await preview.getByRole('button', { name: 'Merge selected into target' }).click()
  await expect(palette).toHaveCount(1)
  await expect(preview.getByRole('button', { name: 'Reset merges', exact: true })).toBeVisible()
  // Reload flushes the existing autosave via pagehide.
  await page.reload()
  await page.locator('.react-flow__node').filter({ hasText: 'Build colour regions' }).dblclick()
  const restored = page.getByRole('dialog', { name: /Build colour regions preview/ })
  await expect(restored.locator('.region-palette button')).toHaveCount(1)
  await restored.getByRole('button', { name: 'Reset merges', exact: true }).click()
  await expect(restored.locator('.region-palette button')).toHaveCount(2)
})

test('colour previews keep the header and artwork usable in a narrow window', async ({ page }) => {
  await open(page, 'Colour regions')
  const preview = page.getByRole('dialog', { name: /Apply vector tone patterns preview/ })
  for (const width of [974, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const head = preview.locator('.bench-head')
    expect(await head.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    const bounds = (await preview.boundingBox())!
    const artwork = (await preview.locator('.bench-view').boundingBox())!
    expect(artwork.width).toBeGreaterThan(200)
    expect(artwork.height).toBeGreaterThan(200)
    expect(artwork.x + artwork.width).toBeLessThanOrEqual(bounds.x + bounds.width)
    await expect(preview.getByRole('button', { name: 'Close preview', exact: true })).toBeVisible()
  }
  const params = (await preview.locator('.bench-params').boundingBox())!
  const artwork = (await preview.locator('.bench-view').boundingBox())!
  expect(artwork.y).toBeGreaterThanOrEqual(params.y + params.height)
  const gallery = preview.getByRole('complementary', { name: 'Lattice patterns' })
  const colour = await gallery.getByLabel('Apply to').locator('option').nth(1).getAttribute('value')
  await gallery.getByLabel('Apply to').selectOption(colour!)
  await gallery.getByRole('button', { name: `Apply hexagon to colour ${colour}` }).click()
  await expect(gallery.getByRole('button', { name: `Apply hexagon to colour ${colour}` })).toHaveAttribute('aria-pressed', 'true')
})

test('tone preview offers a visual lattice picker for each colour', async ({ page }) => {
  await openLegacyColour(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Apply tone patterns' }).dblclick()
  const preview = page.getByRole('dialog', { name: /Apply tone patterns preview/ })
  const gallery = preview.getByRole('complementary', { name: 'Lattice patterns' })
  await expect(gallery).toBeVisible()
  await expect(gallery.locator('.lattice-option')).toHaveCount(59)
  await preview.getByRole('button', { name: 'Colour 2', exact: true }).click()
  await expect(gallery.getByLabel('Apply to')).toHaveValue('2')
  const hexagon = gallery.getByRole('button', { name: 'Apply hexagon to colour 2', exact: true })
  await hexagon.click()
  await expect(hexagon).toHaveAttribute('aria-pressed', 'true')
  const colour2 = preview.locator('fieldset').filter({ has: page.getByText('Colour 2', { exact: true }) })
  await expect(colour2.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('hexagon')
  await expect(preview.getByLabel('Tone mode')).toHaveCount(0)
  await expect(preview.locator('.bench-view .imgstage')).toBeVisible()
  await expect.poll(() => preview.locator('.bench-params .panel-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const kind of ['solid', 'empty', 'dots', 'lines', 'crosshatch', 'checker']) {
    const option = gallery.getByRole('button', { name: `Apply ${kind} to colour 2`, exact: true })
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await expect(colour2.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue(kind)
  }
  await gallery.getByRole('button', { name: 'Automatic' }).click()
  await expect(colour2.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('auto')
  await gallery.getByLabel('Apply to').selectOption('1')
  await expect(preview.getByRole('button', { name: 'Colour 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await preview.getByRole('button', { name: 'Hide lattices' }).click()
  await preview.getByRole('button', { name: 'Colour 2', exact: true }).click()
  await expect(gallery.getByLabel('Apply to')).toHaveValue('2')
})

test('tone preview isolates the selected colour without changing the mask', async ({ page }) => {
  await openLegacyColour(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Apply tone patterns' }).dblclick()
  const preview = page.getByRole('dialog', { name: /Apply tone patterns preview/ })
  const isolate = preview.getByRole('checkbox', { name: 'Show selected colour only' })
  await expect(isolate).toBeDisabled()
  const slider = preview.getByRole('slider', { name: 'Input picture opacity' })
  await slider.fill('0')
  const canvas = preview.locator('.imgcanvas')
  const pixels = () => canvas.evaluate((el: HTMLCanvasElement) => {
    const g = el.getContext('2d')!
    const dpr = el.width / el.clientWidth
    const width = Math.min(el.clientWidth * 0.9, 900), height = width * 120 / 160
    const pixel = (x: number, y: number) => Array.from(g.getImageData(
      Math.round((el.clientWidth / 2 - width / 2 + width * x / 160) * dpr),
      Math.round((el.clientHeight / 2 - height / 2 + height * y / 120) * dpr), 1, 1).data).slice(0, 3)
    return [pixel(80, 30), pixel(10, 10)]
  })
  const black = [0, 0, 0], white = [255, 255, 255], grey = [205, 205, 205]
  await expect.poll(pixels).toEqual([black, white])
  await preview.getByRole('button', { name: 'Colour 1', exact: true }).click()
  await isolate.check()
  await expect.poll(pixels).toEqual([black, grey])
  await expect(slider).toHaveCount(0)
  await preview.getByRole('button', { name: 'Colour 2', exact: true }).click()
  await expect.poll(pixels).toEqual([grey, white])
  await isolate.uncheck()
  await expect.poll(pixels).toEqual([black, white])
  await expect(slider).toHaveValue('0')
  await isolate.check()
  await preview.getByLabel('Apply to').selectOption('default')
  await expect(isolate).toBeDisabled()
  await expect(isolate).not.toBeChecked()
  await expect.poll(pixels).toEqual([black, white])
  await preview.getByRole('button', { name: 'Colour 2', exact: true }).click()
  await isolate.check()
  await preview.getByRole('button', { name: 'Apply checker to colour 2', exact: true }).click()
  await settled(page)
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
    const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let black = 0, white = 0, grey = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255) continue
      if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) black++
      if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) white++
      if (data[i] === 205 && data[i + 1] === 205 && data[i + 2] === 205) grey++
    }
    return black > 0 && white > 0 && grey > 0
  })).toBe(true)
})

test('tone colours stay dark-first and the input picture blends over the mask', async ({ page }) => {
  await openLegacyColour(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Apply tone patterns' }).dblclick()
  const preview = page.getByRole('dialog', { name: /Apply tone patterns preview/ })
  const dark = preview.getByRole('group', { name: 'Colour 1', exact: true })
  const light = preview.getByRole('group', { name: 'Colour 2', exact: true })
  await expect(dark.locator('.tone-swatch')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(light.locator('.tone-swatch')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(preview.getByRole('group', { name: 'Colour 3', exact: true })).toHaveCount(0)
  await dark.getByRole('checkbox', { name: 'Invert pattern' }).check()
  await settled(page)
  await preview.getByRole('checkbox', { name: 'Invert', exact: true }).check()
  await expect(dark.locator('.tone-swatch')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(light.locator('.tone-swatch')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(light.getByRole('checkbox', { name: 'Invert pattern' })).toBeChecked()
  await dark.getByRole('button', { name: 'Colour 1', exact: true }).click()
  await preview.getByRole('button', { name: 'Apply hexagon to colour 1', exact: true }).click()
  await expect(dark.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('hexagon')
  await expect(light.getByRole('combobox', { name: 'Type', exact: true })).not.toHaveValue('hexagon')
  await preview.getByRole('button', { name: 'Automatic', exact: true }).click()
  await preview.getByRole('checkbox', { name: 'Invert', exact: true }).uncheck()
  await page.waitForTimeout(500)
  await settled(page)
  await expect(dark.getByRole('checkbox', { name: 'Invert pattern' })).toBeChecked()

  const slider = preview.getByRole('slider', { name: 'Input picture opacity' })
  const canvas = preview.locator('.imgcanvas')
  const image = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())
  const darkPixels = () => canvas.evaluate((el: HTMLCanvasElement) => {
    const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i] < 30 && data[i + 1] < 30 && data[i + 2] < 30) count++
    return count
  })
  const blended = await image()
  await slider.fill('0')
  await expect.poll(image).not.toBe(blended)
  const maskOnly = await image()
  await expect.poll(darkPixels).toBe(0)
  await slider.fill('1')
  await expect.poll(image).not.toBe(maskOnly)
  await expect.poll(darkPixels).toBeGreaterThan(0)
  await expect(slider).toHaveAttribute('aria-valuetext', '100%')
  await slider.fill('0')
  await expect.poll(image).toBe(maskOnly)
})

const states = (page: Page) => page.locator('[title=done],[title=error],[title=running],[title=pending]').evaluateAll((l) => l.map((e) => e.getAttribute('title')))
const settled = (page: Page) => expect.poll(async () => { const l = await states(page); return l.length > 0 && l.every((x) => x === 'done') }, { timeout: 60_000 }).toBe(true)
const settledNode = (page: Page, name: string) => expect(page.locator('.react-flow__node').filter({ hasText: name }).first().locator('[title=done]')).toBeVisible({ timeout: 60_000 })
const setSlider = (page: Page, v: number) =>
  page.locator('aside input[type=range]').first().evaluate((e, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, String(v))
    e.dispatchEvent(new Event('input', { bubbles: true }))
  }, v)

test('Aligned bridge spacing is the default and existing choices still run', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: /^Bridges/ }).dispatchEvent('click')
  const spacing = page.locator('aside label.row').filter({ hasText: 'Bridge spacing' }).locator('select')
  await expect(spacing.locator('option')).toHaveText(['closest', 'spread', 'aligned', 'almost greedy', 'local graph', 'tile spans'])
  await expect(spacing).toHaveValue('aligned')
  await spacing.selectOption('spread')
  await settled(page)
  await expect(spacing).toHaveValue('spread')
  await spacing.selectOption('local graph')
  await settled(page)
  await expect(spacing).toHaveValue('local graph')
  const passes = page.getByRole('spinbutton', { name: 'Local graph passes' })
  await expect(passes).toHaveValue('1')
  await passes.fill('2')
  await passes.blur()
  await settled(page)
  await expect(passes).toHaveValue('2')
  await spacing.selectOption('tile spans')
  await settled(page)
  await expect(spacing).toHaveValue('tile spans')
  await spacing.selectOption('aligned')
  await settled(page)
  await expect(spacing).toHaveValue('aligned')
  const zBridging = page.locator('aside label.row').filter({ hasText: 'Z bridging' }).locator('select')
  await expect(zBridging.locator('option')).toHaveText(['easy', 'steps', 'chamfered'])
  await zBridging.selectOption('chamfered')
  await settled(page)
  const bridgeHeight = page.getByRole('spinbutton', { name: 'Bridge height' })
  await expect(bridgeHeight).toHaveValue('2')
  await expect(page.locator('aside')).toContainText('line axes')
})

test('rapid edits settle into one finished run', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  const before = await page.evaluate(() => (window as any).__runs)
  for (const v of [60, 70, 80, 90, 100]) { await setSlider(page, v); await page.waitForTimeout(80) }
  await settled(page)
  const runs = (await page.evaluate(() => (window as any).__runs)) - before
  expect(runs).toBeLessThanOrEqual(2)
  await expect(page.locator('aside')).toContainText('100%')
})

test('a stalled run is abandoned by restarting the worker, and the next run still works', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { __holdNextRun: boolean }
    const held = new WeakMap<Worker, number>()
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        let started = false
        this.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
          if (event.data.id !== held.get(this)) return
          if (!started && event.data.kind === 'progress' && event.data.step.state.state === 'running') {
            started = true
            return
          }
          event.stopImmediatePropagation()
        })
      }
    }
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest, ...rest: [Transferable[]?]) {
      if (message.op === 'run' && state.__holdNextRun) {
        state.__holdNextRun = false
        held.set(this, message.id)
      }
      post.call(this, message, ...rest)
    }
  })
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  await page.evaluate(() => { (window as unknown as { __holdNextRun: boolean }).__holdNextRun = true })
  await setSlider(page, 99)
  await expect(page.locator('[title=running]').first()).toBeVisible()
  await page.waitForTimeout(400)
  const workers = await page.evaluate(() => (window as any).__workers)
  await setSlider(page, 13)
  await expect.poll(() => page.evaluate(() => (window as any).__workers)).toBeGreaterThan(workers)
  await settled(page)
  await expect(page.getByRole('slider', { name: 'Working resolution' })).toHaveValue('13')
})

test('a fatal worker error discards a prepared run and replays images for the next run', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { __failPreparedRun?: boolean }
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        this.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
          if (!state.__failPreparedRun || event.data.kind !== 'progress' || event.data.step.state.state !== 'running') return
          state.__failPreparedRun = false
          event.stopImmediatePropagation()
          this.dispatchEvent(new MessageEvent('message', { data: {
            kind: 'error', id: event.data.id, fatal: true, error: 'Test engine crash; run again.',
          } satisfies WorkerResponse }))
        })
      }
    }
  })
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  const workers = await page.evaluate(() => (window as unknown as { __workers: number }).__workers)
  await page.evaluate(() => { (window as unknown as { __failPreparedRun: boolean }).__failPreparedRun = true })
  await setSlider(page, 99)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __workers: number }).__workers)).toBeGreaterThan(workers)
  await setSlider(page, 13)
  await settled(page)
  await expect(page.getByRole('slider', { name: 'Working resolution' })).toHaveValue('13')
})

test('a split helper keeps its budget and source after a crash or forced stop', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as {
      __failHelper: boolean
      __holdHelper: boolean
      __helperHeld: boolean
      __helpers: { threads?: number; runs: number }[]
    }
    state.__helpers = []
    const records = new WeakMap<Worker, { threads?: number; runs: number }>()
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (options?.name !== 'stencil-helper') return
        const helper = { threads: undefined as number | undefined, runs: 0 }
        state.__helpers.push(helper)
        records.set(this, helper)
        let held: number | undefined
        this.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
          const m = event.data
          if (m.id === -100 && m.kind === 'result' && m.op === 'threads') helper.threads = m.ok.n
          if (m.id === held) return event.stopImmediatePropagation()
          if (state.__holdHelper && m.kind === 'progress' && m.step.state.state === 'running') {
            state.__holdHelper = false
            state.__helperHeld = true
            held = m.id
            return
          }
          if (!state.__failHelper || m.kind !== 'progress' || m.step.state.state !== 'running') return
          state.__failHelper = false
          event.stopImmediatePropagation()
          this.dispatchEvent(new MessageEvent('message', { data: {
            kind: 'error', id: m.id, fatal: true, error: 'Test helper crash; run again.',
          } satisfies WorkerResponse }))
        })
        this.postMessage({ id: -100, op: 'threads' })
      }
      postMessage(message: WorkerRequest, transfer?: Transferable[]) {
        const helper = records.get(this)
        if (message.op === 'run' && helper) helper.runs++
        super.postMessage(message, transfer ?? [])
      }
    }
  })
  const circles = Array.from({ length: 24 }, (_, i) =>
    `<circle cx="${20 + (i % 6) * 32}" cy="${20 + Math.floor(i / 6) * 32}" r="9"/>`).join('')
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="136"><rect width="200" height="136" fill="white"/><g fill="black">${circles}</g></svg>`
  const defs = [
    ['src', 'source', { image_id: 'picture', resolution: 2000 }], ['thr', 'threshold', {}],
    ['ma', 'morphology', { op: 'open', radius: 9 }], ['mb', 'morphology', { op: 'open', radius: 16 }],
    ['sta', 'stencil', { width_mm: 100 }], ['stb', 'stencil', { width_mm: 110 }],
    ['bra', 'bridges', {}], ['brb', 'bridges', {}],
  ] as const
  const links = [
    ['src', 'image', 'thr', 'image'], ['thr', 'mask', 'ma', 'mask'], ['thr', 'mask', 'mb', 'mask'],
    ['ma', 'mask', 'sta', 'mask'], ['mb', 'mask', 'stb', 'mask'],
    ['sta', 'solid', 'bra', 'body'], ['stb', 'solid', 'brb', 'body'],
  ]
  if (process.env.STENCIL_SINGLE_ENGINE === '1') await page.route('**/pkg-mt/**', (route) => route.abort())
  await page.goto('/')
  await page.locator('#open-project').setInputFiles({
    name: 'split.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 2,
      graph: {
        nodes: defs.map(([id, type, params], i) => ({ id, type: 'studio', position: { x: (i % 4) * 300, y: Math.floor(i / 4) * 300 }, data: { type, params } })),
        edges: links.map(([source, sourceHandle, target, targetHandle]) => ({ id: `${source}-${target}`, source, sourceHandle, target, targetHandle })),
      },
      images: { picture: { name: 'holes.svg', base64: Buffer.from(image).toString('base64') } },
    })),
  })
  await settled(page)
  await page.evaluate(() => { (window as unknown as { __failHelper: boolean }).__failHelper = true })
  await page.getByRole('button', { name: 'Rerun' }).click()
  await expect(page.locator('.status')).toContainText('Test helper crash', { timeout: 60_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __helpers: unknown[] }).__helpers.length)).toBe(2)
  await page.getByRole('button', { name: 'Rerun' }).click()
  await expect(page.locator('.status')).toHaveText('ready', { timeout: 60_000 })
  await settled(page)
  const helpers = await page.evaluate(() => (window as unknown as { __helpers: { threads?: number; runs: number }[] }).__helpers)
  expect(helpers[1].runs).toBeGreaterThan(0)
  expect(helpers[1].threads).toBe(helpers[0].threads)
  expect(helpers[1].threads).toBeGreaterThanOrEqual(1)
  await page.evaluate(() => { (window as unknown as { __holdHelper: boolean }).__holdHelper = true })
  await page.getByRole('button', { name: 'Rerun' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __helperHeld: boolean }).__helperHeld), { timeout: 60_000 }).toBe(true)
  await page.getByRole('button', { name: 'Stop processing' }).click()
  await expect(page.locator('.status')).toContainText('stopped')
  await page.getByRole('button', { name: 'Rerun' }).click()
  await expect(page.locator('.status')).toHaveText('ready', { timeout: 60_000 })
  await settled(page)
  const restarted = await page.evaluate(() => (window as unknown as { __helpers: { threads?: number; runs: number }[] }).__helpers)
  expect(restarted).toHaveLength(3)
  expect(restarted[2].threads).toBe(helpers[0].threads)
  expect(restarted[2].runs).toBeGreaterThan(0)
})

test('undo returns to the previous value', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  await page.waitForTimeout(600) // let the starter graph become its own undo step
  await setSlider(page, 70)
  await expect(page.locator('aside')).toContainText('70%')
  await page.waitForTimeout(600)
  await page.locator('header button[aria-label="Undo"]').click()
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  await expect(page.locator('aside input[type=range]').first()).not.toHaveValue('70')
  await settled(page)
})

test('the Reshape paint node can be added from the menu and shows its parameters', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Reshape paint' }).click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Reshape paint' })).toBeVisible()
  await page.locator('.react-flow__node').filter({ hasText: 'Reshape paint' }).dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('Operation')
  await expect(page.locator('aside select:not([aria-label=Preset])').first()).toHaveValue('open')
})

test('new Bridges nodes expose a 0.4 mm minimum contact control', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: /^Bridges/ }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Bridges' }).dispatchEvent('click')
  const control = page.locator('aside').getByRole('spinbutton', { name: 'Minimum bridge contact', exact: true })
  await expect(control).toHaveValue('0.4')
  await control.fill('4')
  await control.blur()
  await expect(control).toHaveValue('4')
})

test('saved Bridges nodes without a contact setting retain unreinforced geometry', async ({ page }) => {
  await page.goto('/')
  const data = await page.evaluateHandle(() => {
    const graph = {
      nodes: [{ id: 'bridges', type: 'studio', position: { x: 100, y: 100 }, data: { type: 'bridges', params: { bridge_mm: 2 } } }],
      edges: [],
    }
    const transfer = new DataTransfer()
    transfer.items.add(new File([JSON.stringify({ version: 2, graph })], 'old.stencil.json', { type: 'application/json' }))
    return transfer
  })
  await page.locator('.react-flow').dispatchEvent('drop', { dataTransfer: data })
  await page.locator('.react-flow__node').filter({ hasText: 'Bridges' }).dispatchEvent('click')
  await expect(page.locator('aside').getByRole('spinbutton', { name: 'Minimum bridge contact', exact: true })).toHaveValue('0')
})

test('the console lists timed sub-steps of the stencil node', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await expect(page.locator('.console-lines .debug')).toHaveCount(0)
  await page.getByRole('button', { name: 'Debug', exact: true }).click()
  const rows = page.locator('div.debug').filter({ hasText: '↳' })
  await expect(rows.filter({ hasText: 'build mesh' }).first()).toContainText(/\d+ ms/)
  await expect(rows.first()).toContainText(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[debug\]/)
})

test('bridging reports tile phases and advancing progress in the console', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: { message: string; progress: number }[] = []
    Object.assign(window, { __bridgeProgress: seen })
    const Original = window.Worker
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        this.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
          const data = event.data
          if (data.kind === 'progress' && data.step.state.state === 'running'
            && data.step.state.message?.startsWith('tile ')) {
            seen.push({ message: data.step.state.message, progress: data.step.state.progress ?? 0 })
          }
        })
      }
    }
  })
  await open(page)
  await page.evaluate(() => {
    (window as unknown as { __bridgeProgress: unknown[] }).__bridgeProgress.length = 0
  })
  await page.locator('.react-flow__node').filter({ hasText: /^Bridges/ }).dispatchEvent('click')
  await page.locator('aside label.row').filter({ hasText: 'Bridge spacing' }).locator('select').selectOption('almost greedy')
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await page.getByRole('button', { name: 'Debug', exact: true }).click()
  await expect(page.locator('.console-lines')).toContainText('coarse line selection')
  await expect(page.locator('.console-lines')).toContainText('tile 1/1 stencil.stl')
  await expect(page.locator('.console-lines')).toContainText('verifying independent routes')
  await settled(page)
  const seen = await page.evaluate(() =>
    (window as unknown as { __bridgeProgress: { message: string; progress: number }[] }).__bridgeProgress)
  expect(seen.some((s) => s.progress > 0 && s.progress < 1)).toBe(true)
  expect(seen.every((s, i) => i === 0 || s.progress >= seen[i - 1].progress)).toBe(true)
  expect(seen.at(-1)?.progress).toBe(1)
})

test('new nodes avoid existing ones and no lane panels are drawn', async ({ page }) => {
  await open(page)
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '+ prepare' }).click()
    await page.locator('.menu button').filter({ hasText: 'Reshape paint' }).click()
  }
  const boxes = await page.locator('.react-flow__node').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }))
  expect(boxes.length).toBe(7)
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]]
    const overlap = a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
    expect(overlap, `nodes ${i} and ${j}`).toBe(false)
  }
  await expect(page.locator('.lane')).toHaveCount(0)
})

test('3D views show dimensions and the trace node exports SVG', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Stencil' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3dims')).toContainText(/\d+\.\d × \d+\.\d × \d+\.\d mm/, { timeout: 30_000 })
  const model = page.locator('.bench canvas').first()
  await model.hover()
  await page.mouse.wheel(0, -100)
  const modelBox = (await model.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(modelBox.x + 100, modelBox.y + 100, { steps: 5 })
  await page.mouse.up()
  await page.getByRole('button', { name: 'Show console', exact: true }).last().click()
  await expect(page.locator('.bench .console-lines')).not.toContainText('3D camera:')
  await page.getByRole('button', { name: /Close/ }).click()

  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ has: page.locator('b', { hasText: /^Trace$/ }) }).click()
  const trace = page.locator('.react-flow__node').filter({ hasText: 'Trace' }).last()
  const from = page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().locator('.source').first()
  const to = trace.locator('.target').first()
  const [a, b] = [(await from.boundingBox())!, (await to.boundingBox())!]
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
  await trace.dispatchEvent('dblclick')
  const link = page.locator('.bench').getByRole('link', { name: 'Download SVG' })
  await expect(link).toBeVisible({ timeout: 30_000 })
  const href = await link.getAttribute('href')
  const text = await page.evaluate((h) => fetch(h!).then((r) => r.text()), href)
  expect(text).toContain('<svg')
  const dxf = page.locator('.bench').getByRole('button', { name: 'Download DXF' })
  await expect(dxf).toBeVisible()
  const dxfDl = page.waitForEvent('download')
  await dxf.click()
  const dxfText = readFileSync((await (await dxfDl).path())!, 'utf8')
  expect(dxfText).toContain('POLYLINE')
  expect(dxfText.trim().endsWith('EOF')).toBe(true)
})

test('the Crop & rotate node can be added and rotates the picture', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.getByRole('button', { name: 'Crop & rotate' }).click()
  const node = page.locator('.react-flow__node').filter({ hasText: 'Crop & rotate' })
  await expect(node).toBeVisible()
  await node.dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('Crop left')
  await expect(page.locator('aside select:not([aria-label=Preset])').first()).toHaveValue('0')
})

test('the preview image zooms and pans on a bounded canvas', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__controls-zoomin').click()
  await page.locator('.react-flow__controls-zoomout').click()
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await expect(page.locator('.console-lines')).not.toContainText(/Canvas view:|Control activated: (Zoom In|Zoom Out|Fit View)/i)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().dispatchEvent('dblclick')
  const stage = page.locator('.imgstage')
  await expect(stage.locator('canvas')).toBeVisible()
  const b = (await stage.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  for (let i = 0; i < 15; i++) await page.mouse.wheel(0, -100)
  await page.mouse.down()
  await page.mouse.move(b.x + 100, b.y + 100, { steps: 5 })
  await page.mouse.up()
  const size = await stage.locator('canvas').evaluate((c: HTMLCanvasElement) => [c.width, c.height])
  expect(size[0]).toBeLessThan(5000)
  await expect(page.locator('.imgbar')).toContainText(/\d{3,4}%/)
  await page.waitForTimeout(350)
  await expect(page.locator('.bench .console-lines')).not.toContainText('2D view:')
})

test('releasing the preview image right after a move does not crash the app', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().dispatchEvent('dblclick')
  const stage = page.locator('.imgstage')
  await expect(stage.locator('canvas')).toBeVisible()
  await stage.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const fire = (t: string, x: number) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: r.x + x, clientY: r.y + 50, pointerId: 1, button: 0 }))
    for (let i = 0; i < 20; i++) { fire('pointerdown', 100); fire('pointermove', 140 + i); fire('pointerup', 140 + i) }
  })
  await page.waitForTimeout(300)
  expect(errors).toEqual([])
  await expect(page.locator('.bench')).toBeVisible()
  await expect(stage.locator('canvas')).toBeVisible()
})

test('Fit view brings the whole starter graph into view', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(800)
  const canvas = (await page.locator('.canvas').boundingBox())!
  for (const n of await page.locator('.react-flow__node').all()) {
    const b = (await n.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(canvas.x - 2)
    expect(b.x + b.width).toBeLessThanOrEqual(canvas.x + canvas.width + 2)
  }
})

test('number boxes, reset and reset-all edit parameters', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Stencil' }).first().dispatchEvent('click')
  const box = page.locator('aside input.numbox').first()
  const before = await box.inputValue()
  await box.fill('150')
  await expect(page.locator('aside .row').first()).toContainText('150')
  await expect(page.locator('aside button.reset').first()).toBeVisible()
  await box.fill('99999')
  await box.blur()
  await expect(box).not.toHaveValue('99999')
  await page.locator('aside button.reset').first().click()
  await expect(box).toHaveValue(before)
  await box.fill('120')
  await page.locator('aside button.reset-all').click()
  await expect(box).toHaveValue(before)
})

test('copy, paste and duplicate create independent nodes', async ({ page }) => {
  await open(page)
  const nodes = page.locator('.react-flow__node')
  const th = nodes.filter({ hasText: 'Threshold' })
  await th.first().click()
  await page.keyboard.press('Control+d')
  await expect(nodes).toHaveCount(5)
  await expect(th).toHaveCount(2)
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+v')
  await expect(nodes).toHaveCount(6)
  await th.first().getByRole('button', { name: 'Duplicate node', exact: true }).click()
  await expect(nodes).toHaveCount(7)
  const boxes = await nodes.evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }))
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]]
    expect(a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3], `nodes ${i} and ${j}`).toBe(false)
  }
  await page.keyboard.press('Control+z')
  await expect(page.locator('.crash')).toHaveCount(0)
})

test('the Text node renders letters and can feed a stencil', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: /^Text/ }).click()
  const text = page.locator('.react-flow__node').filter({ hasText: 'Text' }).last()
  await text.dispatchEvent('dblclick')
  const bench = page.locator('.bench')
  await expect(bench.locator('canvas')).toBeVisible({ timeout: 30_000 })
  await bench.locator('textarea').fill('HELLO\nWORLD')
  await expect(bench.locator('.bench-foot')).toContainText(/\d+×\d+px/, { timeout: 30_000 })
  await expect(bench.locator('.bench-foot')).toContainText('paint')
})

test('a render crash shows a recovery page instead of a black window', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('studio.graph.v1', JSON.stringify({ nodes: [{ id: 'x', type: 'studio', position: { x: 0, y: 0 } }], edges: [] }))
    }
  })
  await page.goto('/')
  const crash = page.locator('.crash')
  if (await crash.count()) {
    await expect(crash).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download the autosaved graph' })).toBeVisible()
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: /Discard autosave/ }).click()
  }
  await expect(page.locator('.hint, .react-flow__node').first()).toBeVisible()
})

test('templates menu rebuilds the graph around the picture', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ has: page.getByText('Vector', { exact: true }) }).click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' })).toBeVisible()
})

for (const viewport of [{ width: 1280, height: 420 }, { width: 974, height: 938 }, { width: 1280, height: 720 }]) {
  test(`stage menus fit without scrolling at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await open(page)
    for (const stage of ['prepare', 'build', 'finish']) {
      await page.getByRole('button', { name: `+ ${stage}` }).click()
      const menu = page.locator('.palette .stage-menu')
      const bounds = (await menu.boundingBox())!
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height)
      expect(await menu.evaluate((e) => ({ vertical: e.scrollHeight > e.clientHeight, horizontal: e.scrollWidth > e.clientWidth })))
        .toEqual({ vertical: false, horizontal: false })
      await expect(menu.locator('button').first()).toHaveAttribute('title', /.+/)
    }
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  })

  test(`All menu fits without scrolling at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await open(page)
    await page.getByRole('button', { name: '+ All' }).click()
    const menu = page.locator('.palette .all-menu')
    const bounds = (await menu.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height)
    expect(await menu.evaluate((e) => ({ vertical: e.scrollHeight > e.clientHeight, horizontal: e.scrollWidth > e.clientWidth })))
      .toEqual({ vertical: false, horizontal: false })
    const items = menu.locator('button')
    expect(await items.count()).toBeGreaterThan(15)
    await expect(items.last()).toBeInViewport()
    await expect(items.last()).toHaveAttribute('title', /.+/)
    await items.last().click()
    await expect(menu).toHaveCount(0)
  })
}

test('All menu reflows when the viewport changes while it is open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await open(page)
  await page.getByRole('button', { name: '+ All' }).click()
  await page.setViewportSize({ width: 974, height: 420 })
  const menu = page.locator('.palette .all-menu')
  await expect.poll(() => menu.evaluate((e) => ({
    vertical: e.scrollHeight > e.clientHeight,
    horizontal: e.scrollWidth > e.clientWidth,
    inside: e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().bottom <= innerHeight,
  }))).toEqual({ vertical: false, horizontal: false, inside: true })
  await expect(menu.locator('button').last()).toBeInViewport()
})

test('the Simplify mesh can be added from the stencil menu and shows its parameters', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ build' }).click()
  await page.locator('.menu button').filter({ hasText: 'Simplify mesh' }).click()
  const node = page.locator('.react-flow__node').filter({ hasText: 'Simplify mesh' })
  await expect(node).toBeVisible()
  await node.dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('tolerance')
  await expect(page.locator('aside')).toContainText('overhang')
})

test('ports show what they do, either/or inputs are not marked optional, and 3D inputs have their own shape', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ build' }).click()
  await page.locator('.menu button').filter({ hasText: /^Stencil/ }).first().click()
  const node = page.locator('.react-flow__node').filter({ hasText: 'Stencil' }).first()
  await expect(node.locator('.port.in').nth(0)).toHaveText('paint')
  await expect(node.locator('.port.in').nth(1)).toHaveText('or tile plan')
  await expect(node.locator('.port.in').nth(1)).toHaveAttribute('title', /Tile plan/)
  await expect(node.locator('.port.out .react-flow__handle.k-solid')).toHaveCount(1)
  await expect(node.locator('.port.out .react-flow__handle.k-parts')).toHaveCount(1)
})

test('the shape cleanup nodes can be added from the trace menu', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Round corners' }).click()
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Remove specks' }).click()
  const node = page.locator('.react-flow__node').filter({ hasText: 'Remove specks' })
  await expect(node).toBeVisible()
  await node.dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('Smaller than')
})

test('+ All lists every node by usage with counts, menus flow into columns, and the perf overlay toggles', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Round corners' }).click()
  await page.getByRole('button', { name: '+ All' }).click()
  const items = page.locator('.menu button')
  expect(await items.count()).toBeGreaterThan(15)
  // Round corners was just used, the others have counts of at least the starter graph's nodes
  const counts = await page.locator('.menu .cnt').allTextContents()
  const nums = counts.map(Number)
  expect(nums).toEqual([...nums].sort((a, b) => b - a))
  await expect(items.filter({ hasText: 'Round corners' }).locator('.cnt')).toHaveText('1')
  const m = page.locator('.menu').first()
  const b = (await m.boundingBox())!
  expect(b.y + b.height).toBeLessThanOrEqual(420)
  const xs = new Set(await items.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x))))
  expect(xs.size).toBeGreaterThan(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.perf')).toHaveCount(0)
  await page.getByRole('button', { name: 'View ▾' }).click()
  await page.getByRole('menuitemcheckbox', { name: /Performance panel/ }).click()
  await expect(page.locator('.perf')).toContainText('Engine workers')
  await page.getByRole('menuitemcheckbox', { name: /Performance panel/ }).click()
  await expect(page.locator('.perf')).toHaveCount(0)
})

test('the Image node opens a replacement picture and downloads its own, inside the inspector', async ({ page }) => {
  await open(page)
  const node = page.locator('.react-flow__node').filter({ hasText: 'Image' }).first()
  await expect(node.getByRole('button', { name: 'Download' })).toHaveCount(0)
  await node.dispatchEvent('click')
  const side = page.locator('aside')
  const dl = page.waitForEvent('download')
  await side.getByRole('button', { name: 'Download' }).click()
  expect((await dl).suggestedFilename()).toMatch(/\.(png|jpg|jpeg|bmp|svg)$/)
  const before = await page.locator('.react-flow__node').count()
  await side.locator('input[type=file]').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
  await expect(side).toContainText('dot.png')
  expect(await page.locator('.react-flow__node').count()).toBe(before)
})

test('the Image node workbench (double-click) has Open and Download', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Image' }).first().dispatchEvent('dblclick')
  const bench = page.locator('.bench-params')
  await expect(bench.getByRole('button', { name: 'Download' })).toBeVisible()
  await expect(bench.getByText('Open…')).toBeVisible()
})

test('the older Tiles & mounting node is hidden from the menus and the palette', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await expect(page.locator('.menu button').filter({ hasText: 'Split volume' })).toBeVisible()
  await expect(page.locator('.menu button').filter({ hasText: 'Tiles & mounting' })).toHaveCount(0)
})

test('sliders carry a tooltip and a unit, and the status line is announced', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  await expect(page.locator('aside .help').first()).toBeAttached()
  await expect(page.locator('aside .unit').first()).toBeAttached()
  await expect(page.locator('footer [role=status]').first()).toBeVisible()
})

test('the Collage template joins a picture and a placed copy on one canvas, with a spare input waiting', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: /^Collage/ }).click()
  const col = page.locator('.react-flow__node').filter({ hasText: 'Collage' }).first()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Place' }).first()).toBeVisible()
  await expect(col.locator('.port.in')).toHaveCount(3)
  await expect(col.locator('.port.in').nth(2)).toContainText('layer 3')
  await expect(col.locator('.port.out')).toHaveCount(3)
  await expect(page.locator('.react-flow__edge')).toHaveCount(6)
  await expect(col.locator('.dot.done')).toBeVisible({ timeout: 60000 })
  await expect(col.locator('.port.out.empty')).toHaveCount(2)
})

test('the Collage workbench lists its layers, and Repeat is in the menu', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: /^Collage/ }).click()
  const col = page.locator('.react-flow__node').filter({ hasText: 'Collage' }).first()
  await expect(col.locator('.dot.done')).toBeVisible({ timeout: 60000 })
  await col.dispatchEvent('dblclick')
  await expect(page.locator('.bench-layers .layer-row')).toHaveCount(2, { timeout: 30000 })
  await expect(page.locator('.bench-layers')).toContainText('move / scale')
  const x2 = page.getByLabel('layer_2 x')
  const before = Number(await x2.inputValue())
  await x2.fill(String(before + 25))
  await expect(page.getByRole('button', { name: 'Reset moves' })).toBeVisible({ timeout: 30000 })
  await expect.poll(async () => Number(await x2.inputValue()), { timeout: 30000 }).toBe(before + 25)
  // dragging only works in edit mode, and the wheel keeps zooming
  const stage = page.locator('.imgstage')
  const box = (await stage.boundingBox())!
  const at = { x: box.x + box.width / 2 + 60, y: box.y + box.height / 2 + 60 }
  await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 40, at.y + 40, { steps: 5 }); await page.mouse.up()
  await expect(x2).toHaveValue(String(before + 25))
  await page.getByRole('button', { name: 'Edit layers' }).click()
  await page.getByRole('button', { name: 'Snap' }).click()
  await expect(page.getByRole('button', { name: 'Snap' })).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 40, at.y + 40, { steps: 5 }); await page.mouse.up()
  // right after the drop the layer stays where it was put, while the engine catches up
  expect(Number(await x2.inputValue())).toBeGreaterThan(before + 25)
  await expect.poll(async () => Number(await x2.inputValue()), { timeout: 30000 }).toBeGreaterThan(before + 25)
  await page.getByRole('button', { name: 'Edit layers' }).click()
  await expect(page.getByRole('button', { name: 'Edit layers' })).toHaveAttribute('aria-pressed', 'false')
})

test('the Text node can use a font from the system', async ({ page }) => {
  const ttf = readFileSync('../crates/stencil-core/fonts/DejaVuSerif-Bold.ttf').toString('base64')
  await page.addInitScript((b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    ;(window as any).queryLocalFonts = async () => [{ postscriptName: 'Fake-Bold', fullName: 'Fake Bold', family: 'Fake', style: 'Bold', blob: async () => new Blob([bytes]) }]
  }, ttf)
  await open(page, null)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: /^Text/ }).click()
  await page.getByRole('button', { name: 'Use system fonts…' }).click()
  await page.getByLabel('System font').selectOption('Fake-Bold')
  const node = page.locator('.react-flow__node').filter({ hasText: 'Text' }).first()
  await expect(node.locator('.dot.done')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('aside .err')).toHaveCount(0)
})

test('the Multi-colour pack template builds a registered multi-colour graph', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Multi-colour pack' }).click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Multi-colour pack' })).toBeVisible()
  await expect(page.locator('.react-flow__edge')).toHaveCount(7)
})

test('the Tiles, pads & screws template chains tiles, pads and screws', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles, pads & screws' }).click()
  for (const t of ['Split volume', 'Add pads & mounting holes', 'Make screws, nuts & plates'])
    await expect(page.locator('.react-flow__node').filter({ hasText: t }).first()).toBeVisible()
  await expect(page.locator('.react-flow__edge')).toHaveCount(6)
})

test('the Tiles first template cuts before bridging and feeds pads', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles first' }).click()
  for (const t of ['Tile plan', 'Stencil', 'Add pads & mounting holes'])
    await expect(page.locator('.react-flow__node').filter({ hasText: t }).first()).toBeVisible()
  await expect(page.locator('.react-flow__edge')).toHaveCount(7)
  await page.locator('.react-flow__node').filter({ hasText: 'Add pads & mounting holes' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3bar label').filter({ hasText: 'layout' }).locator('input')).toBeVisible({ timeout: 80_000 })
})

async function openLayoutPreview(page: Page) {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles first' }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Tile plan' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.imgbar')).toContainText('drag a seam or block', { timeout: 80_000 })
  const seam = page.locator('.bench').getByRole('spinbutton', { name: 'Seam may move up to', exact: true })
  await seam.fill('0')
  await seam.blur()
  await page.waitForTimeout(1200)
  await settledNode(page, 'Tile plan')
  await expect(page.locator('.imgbar')).toContainText('drag a seam or block', { timeout: 80_000 })
}

/** The first inner vertical seam sits at the centre of the view; grab it where the cursor says it can be moved (not on a block). */
async function dragSeam(page: Page, dx: number) {
  const stage = page.locator('.imgstage')
  const b = (await stage.boundingBox())!
  const x = b.x + b.width / 2
  let y = 0
  for (let t = b.y + b.height / 2 + 20; t < b.y + b.height - 10 && !y; t += 3) {
    await page.mouse.move(x, t)
    if ((await stage.evaluate((el) => (el as HTMLElement).style.cursor)) === 'col-resize') y = t
  }
  expect(y).toBeGreaterThan(0)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y, { steps: 4 })
  await page.mouse.move(x + dx, y, { steps: 4 })
  return async () => { await page.mouse.up() }
}

test('dragging a seam that would break the tile size limit snaps back and says why', async ({ page }) => {
  await openLayoutPreview(page)
  const release = await dragSeam(page, 30)
  await expect(page.locator('.layout-note')).toContainText('over the 200 mm limit')
  await release()
  await expect(page.locator('.layout-note')).toContainText('Layout edit not applied')
  await expect(page.getByRole('button', { name: 'Reset layout' })).toHaveCount(0)
})

test('dragging a seam edits the layout, and Reset layout brings the automatic one back', async ({ page }) => {
  await openLayoutPreview(page)
  const wide = page.locator('.bench').getByRole('spinbutton', { name: 'Maximum X (width)', exact: true })
  await wide.fill('300')
  await wide.blur()
  await page.waitForTimeout(1200)
  await settledNode(page, 'Tile plan')
  await expect(page.locator('.imgbar')).toContainText('drag a seam or block')
  const release = await dragSeam(page, 30)
  await expect(page.locator('.layout-note')).toHaveText('')
  await release()
  await expect(page.getByRole('button', { name: 'Reset layout' })).toBeVisible({ timeout: 80_000 })
  await page.getByRole('button', { name: 'Reset layout' }).click()
  await expect(page.getByRole('button', { name: 'Reset layout' })).toHaveCount(0, { timeout: 80_000 })
})

test('a connector block slides along its seam and an overlap is refused', async ({ page }) => {
  await openLayoutPreview(page)
  const stage = page.locator('.imgstage')
  const b = (await stage.boundingBox())!
  const x = b.x + b.width / 2
  let y0 = 0
  for (let y = b.y + 20; y < b.y + b.height - 20 && !y0; y += 3) {
    await page.mouse.move(x, y)
    if ((await stage.evaluate((el) => (el as HTMLElement).style.cursor)) === 'grab') y0 = y
  }
  expect(y0).toBeGreaterThan(0)
  await page.mouse.down()
  await page.mouse.move(x, y0 + 4, { steps: 3 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Reset layout' })).toBeVisible({ timeout: 80_000 })
  // far off the seam is refused with a reason
  await page.mouse.move(x, y0)
  // the block moved a little: find it again
  let y1 = 0
  for (let y = y0 - 30; y < y0 + 30 && !y1; y += 2) {
    await page.mouse.move(x, y)
    if ((await stage.evaluate((el) => (el as HTMLElement).style.cursor)) === 'grab') y1 = y + 2
  }
  expect(y1).toBeGreaterThan(0)
  y0 = y1
  await page.mouse.move(x, y0)
  await page.mouse.down()
  await page.mouse.move(x, y0 + 400, { steps: 6 })
  await expect(page.locator('.layout-note')).toContainText("Can't drop here")
  await page.mouse.up()
})

test('undo and redo restore a deleted node', async ({ page }) => {
  await open(page)
  await page.waitForTimeout(600)
  const n = await page.locator('.react-flow__node').count()
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Reshape paint' }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(n + 1)
  await page.waitForTimeout(600)
  await page.locator('header button[aria-label="Undo"]').click()
  await expect(page.locator('.react-flow__node')).toHaveCount(n)
  await page.getByRole('button', { name: /Redo/ }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(n + 1)
})

test('swapping the Image node picture can be undone and redone', async ({ page }) => {
  await open(page)
  await page.waitForTimeout(600)
  const first = page.locator('.react-flow__node').filter({ hasText: 'Image' }).first()
  const node = page.locator(`.react-flow__node[data-id="${await first.getAttribute('data-id')}"]`)
  await expect(node).not.toContainText('dot.png')
  await node.dispatchEvent('click')
  await page.locator('aside input[type=file]').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
  await expect(node).toContainText('dot.png')
  await page.waitForTimeout(600)
  await page.locator('header button[aria-label="Undo"]').click()
  await expect(node).not.toContainText('dot.png')
  await page.getByRole('button', { name: /Redo/ }).click()
  await expect(node).toContainText('dot.png')
})

test('help text stays hidden until the Show help toggle is on', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  const help = page.locator('aside .help').first()
  await page.locator('aside .row').first().hover()
  await expect(help).toBeHidden()
  await page.getByRole('button', { name: 'Show help' }).click()
  await expect(help).toBeVisible()
  await page.getByRole('button', { name: 'Hide help' }).click()
  await expect(help).toBeHidden()
})

test('every node type has the Show help button and its parameters have help text', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  const labels = await page.locator('.menu button').allInnerTexts()
  expect(labels.length).toBeGreaterThan(3)
  for (const stage of ['+ prepare', '+ build', '+ finish']) {
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: stage }).click()
    const n = await page.locator('.menu button').count()
    for (let i = 0; i < n; i++) {
      if (i > 0) { await page.getByRole('button', { name: stage }).click() }
      const b = page.locator('.menu button').nth(i)
      const name = (await b.innerText()).split('\n')[0]
      await b.click()
      const node = page.locator('.react-flow__node').last()
      await node.dispatchEvent('click')
      const toggle = page.getByRole('button', { name: /^(Show|Hide) help$/ })
      await expect(toggle, name).toBeVisible()
      const rows = await page.locator('aside .row').count()
      if ((await toggle.innerText()) === 'Show help') await toggle.click()
      await expect(page.locator('aside').getByRole('button', { name: 'Delete node' }), `${name}: action row`).toBeVisible()
      expect(await page.locator('aside .row .help').count(), `${name}: every setting has help`).toBe(rows)
    }
  }
})

test('a long node description is cut at four lines until Show help is pressed', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Screws, nuts' }).click()
  await page.locator('.react-flow__node').last().dispatchEvent('click')
  const doc = page.locator('aside .doc')
  const lh = await doc.evaluate((e) => parseFloat(getComputedStyle(e).lineHeight) || 18)
  expect(await doc.evaluate((e) => e.scrollHeight)).toBeGreaterThan(await doc.evaluate((e) => e.clientHeight))
  expect(await doc.evaluate((e) => e.clientHeight)).toBeLessThanOrEqual(lh * 4 + 2)
  await page.getByRole('button', { name: 'Show help' }).click()
  expect(await doc.evaluate((e) => e.clientHeight)).toBe(await doc.evaluate((e) => e.scrollHeight))
})

test('the unit shows beside the number, not in the label, and clearance labels say radial or diametral', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Screws, nuts' }).click()
  await page.locator('.react-flow__node').last().dispatchEvent('click')
  const labels = await page.locator('aside .row > span:first-child').allInnerTexts()
  expect(labels.length).toBeGreaterThan(8)
  for (const l of labels) expect(l, l).not.toMatch(/\((mm|px|deg)\)/)
  const text = labels.join('\n')
  expect(text).toContain('Plate hole clearance (diametral)')
  expect(text).toContain('Nut thread clearance (radial)')
  await expect(page.locator('aside .unit').first()).toBeAttached()
})

test('Show help is remembered from node to node and Escape steps back one level at a time', async ({ page }) => {
  await open(page)
  const nodes = page.locator('.react-flow__node')
  await nodes.first().dispatchEvent('click')
  await page.getByRole('button', { name: 'Show help' }).click()
  await nodes.nth(1).dispatchEvent('click')
  await expect(page.getByRole('button', { name: 'Hide help' })).toBeVisible()
  await nodes.nth(1).dispatchEvent('dblclick')
  await expect(page.locator('.bench')).toBeVisible()
  await expect(page.locator('.bench').getByRole('button', { name: 'Hide help' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.bench')).toHaveCount(0)
  await expect(page.locator('aside.inspector h2')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('aside.inspector h2')).toHaveCount(0)
})

test('the engine thread budget leaves at least one core free when threads are available', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'View ▾' }).click()
  await page.getByRole('menuitemcheckbox', { name: /Performance panel/ }).click()
  const cores = await page.evaluate(() => navigator.hardwareConcurrency)
  if (process.env.EXPECT_THREADS) await expect(page.locator('.perf')).toContainText('multi-threaded')
  const shown = Number((await page.locator('.perf').textContent())?.match(/engine uses (\d+)/)?.[1] ?? '1')
  expect(shown).toBeGreaterThanOrEqual(1)
  expect(shown).toBeLessThanOrEqual(Math.max(1, Math.min(Math.floor(cores / 2), cores - 1)))
})


test('command palette adds a node', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Command palette' }).fill('remesh')
  await page.locator('.cmdpal-list button').first().click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Simplify mesh' })).toBeVisible()
})

test('viewer exposes smooth and flat shading', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Stencil' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3bar')).toContainText('shading')
  await page.locator('.v3bar select').first().selectOption('flat')
  await page.locator('.v3bar select').first().selectOption('smooth')
})

test('the viewer shows the tile plan of a Pads node and can hide it', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles, pads & screws' }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Add pads & mounting holes' }).first().dispatchEvent('dblclick')
  const toggle = page.locator('.v3bar label').filter({ hasText: 'layout' }).locator('input')
  await expect(toggle).toBeVisible({ timeout: 80_000 })
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(toggle).not.toBeChecked()
})

test('the Report panel gives a print verdict, lists findings and times each node', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles first' }).click()
  await settled(page)
  await page.getByRole('button', { name: /^Report/ }).click()
  const report = page.getByRole('region', { name: 'Run report' })
  await expect(report.locator('.verdict')).toHaveText(/ready|check|blocked/)
  await expect(report.getByRole('button', { name: 'Close report' })).toBeVisible()
  await expect(report.getByRole('button', { name: 'Add Bridges' })).toBeVisible()
  await expect(report.locator('.report-timing')).not.toHaveAttribute('open', '')
  await report.locator('.report-timing summary').click()
  await expect(report.getByRole('list', { name: 'Timing' }).locator('li').first()).toBeVisible()
  await report.getByRole('button', { name: 'Close report' }).click()
  await expect(report).toHaveCount(0)
})

test('Export lists only final printable outputs and shows readiness', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Export your result' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(/Print readiness: (ready|check|blocked)/)
  const outputs = dialog.getByRole('list', { name: 'Final outputs' })
  await expect(outputs).toContainText('Bridges')
  await expect(outputs.getByRole('link', { name: /Download STL/ })).toHaveCount(1)
  await expect(outputs.getByRole('link', { name: /Download STL/ })).toHaveAttribute('download', /\.stl$/)
  await expect(outputs).not.toContainText('Stencil')
  await dialog.getByRole('button', { name: 'Close export' }).click()
  await expect(dialog).toHaveCount(0)
})

test('the History list names edits and jumps back to an earlier state', async ({ page }) => {
  await open(page)
  await page.waitForTimeout(600)
  const n = await page.locator('.react-flow__node').count()
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Reshape paint' }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(n + 1)
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const list = page.getByRole('listbox', { name: 'Edit history' })
  await expect(list.getByRole('option').first()).toContainText('Add')
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
  await list.getByRole('option').nth(1).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(n)
})

test('presets save the selected node parameters and apply them again', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  const level = page.locator('.inspector input[type=range]').first()
  const before = await level.inputValue()
  const lo = await level.getAttribute('min')
  await page.getByRole('button', { name: 'Save as…' }).click()
  await page.getByLabel('Preset name').fill('mine')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await level.fill(String(Number(lo) + 1))
  await expect(level).not.toHaveValue(before)
  await page.getByLabel('Preset', { exact: true }).selectOption('mine')
  await expect(level).toHaveValue(before)
})

test('presets export to a file and import again, keeping the ones already there', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  await page.getByRole('button', { name: 'Save as…' }).click()
  await page.getByLabel('Preset name').fill('shared')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'More preset actions' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Export presets/ }).click()])
  expect(download.suggestedFilename()).toBe('stencil-presets.json')
  const text = await (await import('node:fs/promises')).readFile((await download.path())!, 'utf8')
  expect(JSON.parse(text).presets.threshold.shared).toBeTruthy()
  await page.evaluate(() => localStorage.removeItem('stencil-presets'))
  await page.reload()
  await page.setInputFiles('label.btn input[type=file] >> nth=0', { name: 'disc.png', mimeType: 'image/png', buffer: png() })
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first()).toBeVisible()
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  const toasts = page.locator('.toasts')
  await page.locator('input[aria-label="Import presets file"]').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await expect(toasts).toContainText('Imported 1 preset')
  await expect(page.getByLabel('Preset', { exact: true }).locator('option', { hasText: 'shared' })).toHaveCount(1)
  await page.locator('input[aria-label="Import presets file"]').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') })
  await expect(toasts).toContainText('not a presets file')
})

test('Rerun and the Report button counts are available', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('button', { name: /Rerun/ })).toBeVisible()
  await page.keyboard.press('Control+Enter')
  await settled(page)
  await expect(page.getByRole('button', { name: /Report/ })).toBeVisible()
})

test('the studio has no serious accessibility violations', async ({ page }) => {
  const bad = async () => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations
    .filter((x) => x.impact === 'serious' || x.impact === 'critical')
    .map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)
  await page.goto('/')
  expect(await bad()).toEqual([])
  await open(page)
  expect(await bad()).toEqual([])
  await page.locator('.react-flow__node').nth(1).click()
  expect(await bad()).toEqual([])
})

test('the Image node shows the picture properties', async ({ page }) => {
  await open(page, null)
  await page.locator('.react-flow__node').filter({ hasText: 'disc' }).first().dispatchEvent('click')
  const panel = page.locator('aside.inspector').getByRole('region', { name: 'Image properties' })
  await expect(panel).toContainText('PNG')
  await expect(panel).toContainText('160 × 120 px')
  await expect(panel).toContainText('Working size')
  await expect(panel).toContainText('disc.png')
  const slider = panel.getByRole('slider', { name: /Working resolution/ })
  await expect(slider).toHaveAttribute('min', '1')
  await expect(slider).toHaveAttribute('max', '100')
  await expect(slider).toHaveValue('100')
  await expect(panel).toContainText('160 × 120 px')
  for (const [percent, dimensions] of [[50, '80 × 60 px'], [1, '2 × 2 px'], [100, '160 × 120 px']] as const) {
    await slider.fill(String(percent))
    await expect(panel).toContainText(`Working resolution${percent}%`)
    await expect(panel).toContainText(`Working size${dimensions}`)
  }
  await slider.fill('50')
  await page.locator('aside.inspector .node-actions input[type=file]').setInputFiles({
    name: 'replacement.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100"/></svg>'),
  })
  await expect(panel).toContainText('replacement.svg')
  await expect(panel).toContainText('Working size200 × 50 px')
  await expect(slider).toHaveValue('50')
  await page.locator('.react-flow__node').filter({ hasText: 'replacement.svg' }).first().dispatchEvent('dblclick')
  const bench = page.getByRole('dialog').getByRole('region', { name: 'Image properties' })
  await expect(bench.getByRole('slider', { name: /Working resolution/ })).toHaveValue('50')
})

test('the Split volume node is named so and Pads accepts "none" as a thread', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles, pads & screws' }).click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Split volume' })).toBeVisible()
  await page.locator('.react-flow__node').filter({ hasText: 'Add pads & mounting holes' }).first().dispatchEvent('click')
  await expect(page.locator('aside.inspector').getByText('Pad thread', { exact: true })).toBeVisible()
  await expect(page.locator('aside.inspector select:not([aria-label=Preset])').first()).toContainText('none')
})

test('Border slabs can be added from the post menu', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Border slabs' }).click()
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Border slabs' })).toBeVisible()
})

test('the Border slabs viewer shows the ring round the assembled plate', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await page.locator('input[type=file][accept*=json]').setInputFiles('e2e/fixtures/margin-ring.json')
  await page.locator('.react-flow__node').filter({ hasText: 'Border slabs' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3bar')).toBeVisible({ timeout: 200_000 })
  // plate 1096 × 219.8 mm plus a 100 mm border all round
  await expect(page.getByText(/Assembled:.*1296\.0 × 419\.8/)).toBeVisible({ timeout: 60_000 })
})

test('files in a downloaded ZIP carry the time they were made, not 1980', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await page.locator('input[type=file][accept*=json]').setInputFiles('e2e/fixtures/margin-ring.json')
  await page.locator('.react-flow__node').filter({ hasText: 'Border slabs' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3bar')).toBeVisible({ timeout: 200_000 })
  const href = await page.getByRole('link', { name: /^Download (ZIP|STL)$/ }).getAttribute('href')
  const bytes = await page.evaluate(async (u) => Array.from(new Uint8Array(await (await fetch(u!)).arrayBuffer()).slice(0, 32)), href)
  const buf = Buffer.from(bytes)
  expect(buf.readUInt32LE(0)).toBe(0x04034b50)
  const year = (buf.readUInt16LE(12) >> 9) + 1980
  expect(Math.abs(year - new Date().getFullYear())).toBeLessThanOrEqual(1)
})

test('the shading menu changes how the mesh is drawn', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await page.locator('input[type=file][accept*=json]').setInputFiles('e2e/fixtures/margin-ring.json')
  await page.locator('.react-flow__node').filter({ hasText: 'Border slabs' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3bar')).toBeVisible({ timeout: 200_000 })
  await page.getByRole('button', { name: 'Iso' }).click()
  const shot = async (mode: string) => {
    await page.locator('.v3bar select').first().selectOption(mode)
    await page.waitForTimeout(1500)
    // Element screenshots wait for the canvas to stop moving, which the viewer may never do; clip the page instead.
    const canvas = page.locator('.v3host canvas').first()
    // the viewer can redraw its canvas after a mode change, so ask until it has a size
    await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0, { timeout: 15_000 }).toBeGreaterThan(50)
    const box = await canvas.boundingBox()
    const img = (await page.screenshot({ clip: box! })).toString('base64')
    return img
  }
  const smooth = await shot('smooth')
  const flat = await shot('flat')
  expect(smooth).not.toEqual(flat)
})

test('panning after "fit view" moves the graph by the drag, nothing more', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file][accept*=json]').setInputFiles('e2e/fixtures/margin-ring.json')
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(800)
  const pos = async () => {
    const t = await page.locator('.react-flow__viewport').evaluate((e) => (e as HTMLElement).style.transform)
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(t)!
    return [Number(m[1]), Number(m[2])]
  }
  const before = await pos()
  const box = (await page.locator('.react-flow__pane').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height - 20
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 30, y + 20, { steps: 5 })
  await page.mouse.up()
  const after = await pos()
  expect(Math.abs(after[0] - before[0] - 30)).toBeLessThan(2)
  expect(Math.abs(after[1] - before[1] - 20)).toBeLessThan(2)
})

test('every setting of every node has help text, including the per-tone ones', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Apply tone patterns' }).click()
  await page.locator('.react-flow__node').last().dispatchEvent('click')
  await page.getByRole('button', { name: 'Show help' }).click()
  const rows = await page.locator('aside .row').count()
  const helps = await page.locator('aside .row .help').count()
  expect(helps).toBe(rows)
})

test('bolt and nut fit settings are shared between nodes', async ({ page }) => {
  await open(page)
  for (const [stage, name] of [['+ finish', 'Make screws'], ['+ finish', 'Border slabs']]) {
    await page.getByRole('button', { name: stage }).click()
    await page.locator('.menu button').filter({ hasText: name }).click()
  }
  const taper = () => page.locator('aside input[aria-label^="Bolt tip taper"]').first()
  await page.locator('.react-flow__node').filter({ hasText: 'Make screws' }).dispatchEvent('click')
  await taper().fill('0.5')
  await taper().blur()
  await page.locator('.react-flow__node').filter({ hasText: 'Border slabs' }).dispatchEvent('click')
  await expect(taper()).toHaveValue('0.5')
})

test('output ports stay on the card after a run', async ({ page }) => {
  await open(page)
  const card = page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first()
  const before = await card.locator('.port.out').count()
  await expect(card.locator('.dot.done')).toBeVisible({ timeout: 60000 })
  expect(await card.locator('.port.out').count()).toBe(before)
})

test('node dimensions and handle positions stay fixed through progress, findings, thumbnails and errors', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.Worker
    window.Worker = class extends Original {
      override postMessage(message: WorkerRequest, transfer: Transferable[] = []) {
        if (message.op !== 'run') return super.postMessage(message, transfer)
        // Hold the real run so every transient UI state can be measured deterministically.
        Object.assign(window, {
          __nodeStep: (state: NodeRun, artifact = false) => {
            const response: WorkerResponse = {
              kind: 'progress', id: message.id,
              step: {
                node: 'patterns', state, n: 0, total: 3, log: [],
                artifacts: artifact ? [{
                  key: 'preview', out: 'shapes', mime: 'image/svg+xml', parts: {},
                  bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><path d="M0 0h32v32H0Z"/></svg>'),
                  info: { kind: 'shapes', loops: 1, stats: { watertight: false, overhang_area_mm2: 20, islands_found: 2, islands_remaining: 0 } },
                }] : [],
              },
            }
            this.dispatchEvent(new MessageEvent('message', { data: response }))
          },
        })
      }
    }
  })
  await page.goto('/')
  await page.locator('#open-project').setInputFiles({
    name: 'stable-cards.stencil.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 2,
      graph: {
        nodes: [
          { id: 'patterns', type: 'studio', position: { x: 0, y: 0 }, data: { type: 'vector_tone_patterns', params: {}, title: 'A very long node title that must not change its card dimensions' } },
          { id: 'lattice', type: 'studio', position: { x: 400, y: 0 }, data: { type: 'lattice_pattern', params: {} } },
          { id: 'seams', type: 'studio', position: { x: 800, y: 0 }, data: { type: 'roll_up_seams', params: {}, title: 'A renamed experimental node with an exceptionally long title' } },
        ],
        edges: [{ id: 'pattern-link', source: 'lattice', sourceHandle: 'pattern', target: 'patterns', targetHandle: 'pattern' }],
      },
    })),
  })
  await page.waitForFunction(() => '__nodeStep' in window)
  const card = page.locator('.react-flow__node[data-id="patterns"] .node')
  const measure = () => card.evaluate((node) => {
    const rect = node.getBoundingClientRect(), scale = rect.width / node.offsetWidth
    return {
      width: node.offsetWidth, height: node.offsetHeight,
      handles: [...node.querySelectorAll('.react-flow__handle')].map((handle) => {
        const bounds = handle.getBoundingClientRect()
        return {
          id: handle.getAttribute('data-handleid'),
          x: Math.round((bounds.x - rect.x) / scale * 100) / 100,
          y: Math.round((bounds.y - rect.y) / scale * 100) / 100,
        }
      }),
    }
  })
  const step = async (state: NodeRun, artifact = false) => {
    await page.evaluate(({ state, artifact }) => {
      const harness = window as Window & { __nodeStep: (state: NodeRun, artifact: boolean) => void }
      harness.__nodeStep(state, artifact)
    }, { state, artifact })
    await expect(card.locator(`.dot.${state.state}`)).toBeVisible()
  }
  const before = await measure()
  const lattice = page.locator('.react-flow__node[data-id="lattice"] .node')
  expect(await lattice.evaluate((node) => node.offsetWidth)).toBe(before.width)
  expect(await lattice.evaluate((node) => node.offsetHeight)).toBeLessThan(before.height)
  const experimental = page.locator('.react-flow__node[data-id="seams"] .node-head')
  const header = (await experimental.boundingBox())!
  const tag = (await experimental.locator('.experimental-tag').boundingBox())!
  expect(tag.y).toBeGreaterThanOrEqual(header.y)
  expect(tag.y + tag.height).toBeLessThanOrEqual(header.y + header.height)
  await expect(card.locator('.k-regions').first()).toHaveCSS('border-radius', '2px')
  await expect(card.locator('.k-pattern')).toHaveCSS('border-radius', '2px')

  for (const [progress, message] of [[0.09, 'Starting'], [0.73, 'tile 100/100: verifying independent routes and collecting mesh artifacts. '.repeat(20)]] as const) {
    await step({ state: 'running', progress, message })
    await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(Math.round(progress * 100)))
    await expect(card.locator('.node-summary')).toHaveText('updating')
    await card.locator('.node-summary').focus()
    await expect(card.getByRole('tooltip').filter({ hasText: message })).toBeVisible()
    expect(await measure()).toEqual(before)
  }
  const completed: NodeRun = {
    state: 'done', key: 'preview', ms: 12345,
    outputs: { shapes: { type: 'shapes', available: true }, regions: { type: 'regions', available: false } },
  }
  await step(completed, true)
  await expect(card.locator('.badge')).toHaveCount(3)
  await expect(card.locator('img')).toHaveJSProperty('complete', true)
  await expect(card.locator('img')).toHaveJSProperty('naturalWidth', 32)
  await expect(card.locator('.port.out.empty')).toHaveCount(1)
  expect(await measure()).toEqual(before)
  await step({ state: 'running', progress: 0.4, message: 'Rebuilding' })
  await expect(card.locator('.node-summary')).toContainText('previous result')
  await expect(card.locator('.thumb.stale')).toHaveCount(1)
  expect(await measure()).toEqual(before)
  await step({ state: 'pending' })
  expect(await measure()).toEqual(before)
  const error = 'Unable to build the stencil: '.repeat(30)
  await step({ state: 'error', error })
  await expect(card.locator('.badge.error')).toHaveAttribute('title', error)
  expect(await measure()).toEqual(before)
})

test('the side panel can be resized with the keyboard and remembers its width', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  const panel = page.locator('aside.inspector')
  const w0 = (await panel.boundingBox())!.width
  await page.getByRole('separator', { name: 'Resize the side panel' }).focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect((await panel.boundingBox())!.width).toBeGreaterThan(w0 + 30)
  await page.reload()
  await expect.poll(async () => (await page.locator('aside.inspector').boundingBox())?.width ?? 0).toBeGreaterThan(w0 + 30)
})

test('a narrow window turns the panel into a drawer without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 })
  await open(page)
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(over).toBeLessThanOrEqual(0)
  const a = (await page.locator('aside.inspector').boundingBox())!
  const c = (await page.locator('.canvas').boundingBox())!
  const header = (await page.locator('header').boundingBox())!
  expect(a.y).toBeGreaterThanOrEqual(header.y + header.height)
  expect(a.x + a.width).toBeLessThanOrEqual(700)
  expect(c.height).toBeGreaterThan(400)
})

test('the shared bolt settings carry a shared tag', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Make screws' }).click()
  await page.locator('.react-flow__node').last().dispatchEvent('click')
  await expect(page.locator('aside .shared-tag').first()).toBeVisible()
})

test('the command palette still finds a node by its former name', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('textbox', { name: 'Command palette' }).fill('Morphology')
  await expect(page.locator('.cmdpal-list button').first()).toContainText('Reshape paint')
})

test('a failed run offers a jump to the node that failed', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Add pads & mounting holes' }).click()
  const jump = page.locator('.goto-fail')
  await expect(jump).toBeVisible({ timeout: 60000 })
  await expect(jump).toContainText('Add pads & mounting holes')
  await page.locator('.react-flow__node').first().dispatchEvent('click')
  await jump.click({ timeout: 8000 })
  await expect(page.locator('aside.inspector h2')).toContainText('Add pads & mounting holes')
})

test('the toolbar buttons are icons that each carry a tooltip and a name', async ({ page }) => {
  await open(page)
  for (const name of ['Templates', 'Command palette', 'History', 'Undo', 'Redo', 'Rerun', 'Report']) {
    const b = page.locator('header').getByRole('button', { name: new RegExp(`^${name}`) })
    await expect(b, name).toBeVisible()
    await expect(b.locator('svg.icon'), name).toHaveCount(1)
    expect((await b.getAttribute('aria-description')) ?? '', name).not.toBe('')
  }
  await expect(page.locator('header label[title="Open image…"] svg.icon')).toHaveCount(1)
  await expect(page.locator('header').getByRole('button', { name: /Project/ })).toBeVisible()
  await expect(page.locator('header').getByRole('button', { name: 'Export' })).toBeVisible()
  await page.locator('header').getByRole('button', { name: /View/ }).click()
  await expect(page.getByRole('menuitemcheckbox', { name: /Performance panel/ })).toBeVisible()
  await expect(page.getByRole('menuitemcheckbox', { name: /Console/ })).toBeVisible()
})

test('a node added while the view is panned away is brought into view', async ({ page }) => {
  await open(page)
  const box = (await page.locator('.react-flow__pane').boundingBox())!
  // drag the canvas far to the left so the place of a new node is off screen
  await page.mouse.move(box.x + 100, box.y + box.height - 20)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 20, box.y + box.height - 20, { steps: 5 })
  await page.mouse.up()
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Make screws' }).click()
  const node = page.locator('.react-flow__node').filter({ hasText: 'Make screws' })
  await expect(node).toBeVisible()
  await expect.poll(async () => {
    const n = (await node.boundingBox())!
    const c = (await page.locator('.canvas').boundingBox())!
    return n.x >= c.x && n.y >= c.y && n.x + n.width <= c.x + c.width && n.y + n.height <= c.y + c.height
  }).toBe(true)
})

async function dragNodeOntoEdge(page: Page, label: string, edgeIndex: number) {
  const node = page.locator('.react-flow__node').filter({ hasText: label }).last()
  const nb = (await node.boundingBox())!
  const eb = (await page.locator('.react-flow__edge').nth(edgeIndex).locator('path').first().boundingBox())!
  await page.mouse.move(nb.x + nb.width / 2, nb.y + 12)
  await page.mouse.down()
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2 - nb.height / 2 + 12, { steps: 12 })
  return async () => { await page.mouse.up() }
}

test('a node dragged onto a compatible edge is placed between its ends', async ({ page }) => {
  await open(page)
  await expect(page.locator('.react-flow__edge')).toHaveCount(3)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: 'Smooth mask' }).click()
  const drop = await dragNodeOntoEdge(page, 'Smooth mask', 1)
  await expect(page.locator('.react-flow__edge.splice')).toHaveCount(1)
  await drop()
  await expect(page.locator('.react-flow__edge.splice')).toHaveCount(0)
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
})

test('a node that does not fit the edge leaves it alone', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '+ prepare' }).click()
  await page.locator('.menu button').filter({ hasText: /^Threshold/ }).click()
  const drop = await dragNodeOntoEdge(page, 'Threshold', 1)
  await expect(page.locator('.react-flow__edge.splice')).toHaveCount(0)
  await drop()
  await expect(page.locator('.react-flow__edge')).toHaveCount(3)
})

test('the status text lives in a footer, so the toolbar buttons never move while it changes', async ({ page }) => {
  await open(page)
  await expect(page.locator('header [role=status]')).toHaveCount(0)
  await expect(page.locator('footer.statusbar > .status')).toBeVisible()
  const rerun = page.locator('header').getByRole('button', { name: 'Rerun' })
  const before = (await rerun.boundingBox())!
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Add pads & mounting holes' }).click()
  await expect(page.locator('footer .goto-fail')).toBeVisible({ timeout: 60000 })
  const after = (await rerun.boundingBox())!
  expect(after.x).toBe(before.x)
  expect(after.y).toBe(before.y)
})

test('the console opens with the version and build of the studio', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('log', { name: 'Engine log' })).toBeHidden()
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  const line = page.locator('.console-lines .info').filter({ hasText: /Graffiti stencil studio v\d+\.\d+\.\d+ · build \d+ \(/ })
  await expect(line).toBeVisible({ timeout: 60_000 })
  await expect(line).toContainText(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[info\]/)
  await expect(line).toContainText('engine ')
  await expect(line).not.toContainText('stale cache')
})

test('the fragment nodes and the seam bevel angle show their parameters and help', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles, pads & screws' }).click()
  const node = (t: string) => page.locator('.react-flow__node').filter({ hasText: t }).first()

  await node('Split volume').dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('Seam bevel angle')

  for (const [query, title, label] of [
    ['remove fragments', 'Remove fragments', 'Fragments to keep'],
    ['bridges', 'Bridges', 'Bridges per island'],
  ]) {
    await page.getByRole('button', { name: 'Command palette', exact: true }).click()
    await page.getByRole('textbox', { name: 'Command palette' }).fill(query)
    await page.locator('.cmdpal-list button').first().click()
    await expect(node(title)).toBeVisible()
    await node(title).dispatchEvent('click')
    await expect(page.locator('aside')).toContainText(label)
  }
  await node('Remove fragments').dispatchEvent('click')
  await expect(page.locator('aside')).toContainText('Only remove floating fragments')
})

test('an empty canvas offers a way in, and it goes away with the graph', async ({ page }) => {
  await page.goto('/')
  const card = page.locator('.empty-card')
  await expect(card.getByText('Open image…')).toBeVisible()
  await expect(card.getByRole('group', { name: 'What are you making?' })).toBeVisible()
  await card.locator('input[type=file]').setInputFiles({ name: 'disc.png', mimeType: 'image/png', buffer: png() })
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  await expect(card).toHaveCount(0)
})

test('the first-run goal selects the matching starter graph', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 })
  await page.goto('/')
  const card = page.locator('.empty-card')
  await card.getByRole('radio', { name: /Layered colours/ }).check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  await card.locator('input[type=file]').setInputFiles({ name: 'disc.png', mimeType: 'image/png', buffer: png() })
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Split colours' })).toBeVisible()
  const plates = page.locator('.react-flow__node[data-id^="stencil-"]')
  await expect(plates).toHaveCount(2)
  await expect(plates.nth(0)).toContainText('Colour 1')
  await expect(plates.nth(1)).toContainText('Colour 2')
})

test('the Laser / CNC first-run goal starts with a Cut sheet node', async ({ page }) => {
  await page.goto('/')
  const card = page.locator('.empty-card')
  await card.getByRole('radio', { name: /Laser \/ CNC/ }).check()
  await card.locator('input[type=file]').setInputFiles({ name: 'disc.png', mimeType: 'image/png', buffer: png() })
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Cut sheet' })).toBeVisible()
})

test('the Project menu saves under the project name and shows it as saved', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker') })
  await open(page)
  await page.getByLabel('Project name').fill('My Wall')
  await expect(page.getByRole('img', { name: 'Unsaved changes' })).toBeVisible()
  await page.getByRole('button', { name: /Project/ }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /^Save Overwrites/ }).click()])
  expect(download.suggestedFilename()).toBe('My_Wall.stencil.json')
  await expect(page.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0)
  await expect(page.locator('.toasts')).toContainText('Saved My_Wall.stencil.json')
})

test('Ctrl+S saves the project', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker') })
  await open(page)
  const name = await page.getByLabel('Project name').inputValue()
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')])
  expect(download.suggestedFilename()).toBe(`${name}.stencil.json`)
})

test('Save as opens the picker on every click and Save reuses the last successful destination', async ({ page }) => {
  const events: { kind: string; name: string; active?: boolean; content?: string }[] = []
  const downloads: string[] = []
  page.on('download', (d) => downloads.push(d.suggestedFilename()))
  await page.exposeFunction('recordProjectSave', (event: typeof events[number]) => { events.push(event) })
  await page.addInitScript(() => {
    const w = window as typeof window & {
      recordProjectSave: (event: { kind: string; name: string; active?: boolean; content?: string }) => Promise<void>
      savePickerMode?: 'cancel' | 'error' | 'write-error'
    }
    let picks = 0
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async ({ suggestedName }: { suggestedName: string }) => {
        const name = `Chosen_${++picks}.stencil.json`
        const mode = w.savePickerMode
        await w.recordProjectSave({ kind: 'pick', name: suggestedName, active: navigator.userActivation.isActive })
        if (mode === 'cancel') throw new DOMException('Cancelled', 'AbortError')
        if (mode === 'error') throw new DOMException('Picker denied', 'SecurityError')
        return {
          name,
          createWritable: async () => ({
            write: async (blob: Blob) => {
              if (mode === 'write-error') throw new DOMException('File is read-only', 'NotAllowedError')
              await w.recordProjectSave({ kind: 'write', name, content: await blob.text() })
            },
            close: async () => { await w.recordProjectSave({ kind: 'close', name }) },
          }),
        }
      },
    })
  })
  await open(page, null)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  await page.getByLabel('Project name').fill('My Wall')
  const saveAs = async () => {
    await page.getByRole('button', { name: /Project/ }).click()
    await page.getByRole('menuitem', { name: /^Save as/ }).click()
  }
  for (const number of [1, 2]) {
    await saveAs()
    await expect(page.getByLabel('Project name')).toHaveValue(`Chosen_${number}`)
    await expect.poll(() => events.filter((e) => e.kind === 'close').length).toBe(number)
  }
  expect(events.filter((e) => e.kind === 'pick')).toEqual([
    { kind: 'pick', name: 'My_Wall.stencil.json', active: true },
    { kind: 'pick', name: 'Chosen_1.stencil.json', active: true },
  ])
  const project = JSON.parse(events.find((e) => e.kind === 'write')!.content!)
  expect(project.version).toBe(2)
  expect(project.graph.nodes.length).toBeGreaterThan(0)
  expect(Object.keys(project.images)).toHaveLength(1)
  await page.keyboard.press('Control+s')
  await expect.poll(() => events.filter((e) => e.kind === 'close').length).toBe(3)
  expect(events.filter((e) => e.kind === 'pick')).toHaveLength(2)
  expect(events.filter((e) => e.kind === 'write').map((e) => e.name)).toEqual([
    'Chosen_1.stencil.json', 'Chosen_2.stencil.json', 'Chosen_2.stencil.json',
  ])

  await page.getByLabel('Project name').fill('Unsaved edit')
  await page.getByRole('button', { name: 'Duplicate node', exact: true }).first().dispatchEvent('click')
  await settled(page)
  await expect(page.getByRole('img', { name: 'Unsaved changes' })).toBeVisible()
  for (const mode of ['cancel', 'error', 'write-error']) {
    await page.evaluate((mode) => { Object.assign(window, { savePickerMode: mode }) }, mode)
    await saveAs()
    await expect.poll(() => events.filter((e) => e.kind === 'pick').length).toBe(
      mode === 'cancel' ? 3 : mode === 'error' ? 4 : 5,
    )
    if (mode !== 'cancel') await expect(page.locator('.status')).toContainText(
      mode === 'error' ? 'Picker denied' : 'File is read-only',
    )
    await expect(page.getByLabel('Project name')).toHaveValue('Unsaved edit')
    await expect(page.getByRole('img', { name: 'Unsaved changes' })).toBeVisible()
    expect(events.filter((e) => e.kind === 'close')).toHaveLength(3)
  }
  await page.keyboard.press('Control+s')
  await expect.poll(() => events.filter((e) => e.kind === 'close').length).toBe(4)
  expect(events.filter((e) => e.kind === 'write').at(-1)?.name).toBe('Chosen_2.stencil.json')
  expect(events.filter((e) => e.kind === 'pick')).toHaveLength(5)
  await expect(page.getByLabel('Project name')).toHaveValue('Unsaved edit')
  await expect(page.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0)
  expect(downloads).toEqual([])
})

test('Export everything makes one zip with the project, the models and the findings', async ({ page }) => {
  test.setTimeout(120_000)
  await open(page, 'Tiles first')
  await page.getByLabel('Project name').fill('Wall')
  await page.getByRole('button', { name: /Project/ }).click()
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.getByRole('menuitem', { name: /Export everything/ }).click()])
  expect(download.suggestedFilename()).toBe('Wall-everything.zip')
  const buf = await (await import('node:fs/promises')).readFile((await download.path())!)
  const text = buf.toString('latin1')
  expect(text).toContain('Wall.stencil.json')
  expect(text).toContain('findings.txt')
  expect(text).toContain('models/')
})

test('deleting a node can be taken back from the toast', async ({ page }) => {
  await open(page)
  const before = await page.locator('.react-flow__node').count()
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  await page.getByRole('button', { name: 'Delete node' }).last().click()
  await expect(page.locator('.react-flow__node')).toHaveCount(before - 1)
  await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(before)
})

test('the presets row sits above the parameters and the small targets are at least 24 px', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  const pre = await page.getByRole('group', { name: 'Presets' }).boundingBox()
  const first = await page.locator('.inspector input[type=range]').first().boundingBox()
  expect(pre!.y).toBeLessThan(first!.y)
  // graph nodes are scaled by the zoom, so check what the style asks for
  const asked = await page.getByRole('button', { name: 'Duplicate node' }).first().evaluate((e) => parseFloat(getComputedStyle(e).minHeight))
  expect(asked).toBeGreaterThanOrEqual(24)
  const help = await page.getByRole('button', { name: /Show help/ }).boundingBox()
  expect(help!.height).toBeGreaterThanOrEqual(24)
})

test('at a narrow width the side panel is a drawer that opens with a selected node', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 })
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).first().click()
  const box = await page.locator('.inspector').boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(800)
  const canvas = await page.locator('.canvas').boundingBox()
  expect(canvas!.height).toBeGreaterThan(300)
  await page.locator('.react-flow__pane').click({ position: { x: 150, y: 150 } })
  await expect(page.locator('.inspector')).toBeHidden()
})

test('projects get a random docker-style name, New picks another, and New comes first in the menu', async ({ page }) => {
  await open(page)
  const box = page.getByLabel('Project name')
  await expect(box).toHaveValue(/^[a-z]+_[a-z]+$/)
  const first = await box.inputValue()
  await page.getByRole('button', { name: /Project/ }).click()
  await expect(page.getByRole('menuitem').first()).toContainText('New')
  await page.getByRole('menuitem', { name: /^New/ }).click()
  await expect(box).toHaveValue(/^[a-z]+_[a-z]+$/)
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
  await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click()
  await expect(box).toHaveValue(first)
})

test('colour fragments can be toggled in the 3D view', async ({ page }) => {
  await open(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Stencil' }).first().dispatchEvent('dblclick')
  await expect(page.locator('.v3dims')).toContainText(/mm/, { timeout: 30_000 })
  const box = page.getByLabel('colour fragments')
  await box.check()
  await box.uncheck()
  await expect(page.locator('.crash')).toHaveCount(0)
})

test('"only" on a file toggles back to the previous selection', async ({ page }) => {
  test.setTimeout(200_000)
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles first' }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Add pads & mounting holes' }).first().dispatchEvent('dblclick')
  const list = page.locator('.v3parts')
  await expect(list).toBeVisible({ timeout: 120_000 })
  const boxes = list.locator('input[type=checkbox]')
  const n = await boxes.count()
  expect(n).toBeGreaterThan(2)
  await page.waitForTimeout(3000)
  await boxes.nth(1).uncheck()
  const before = await boxes.evaluateAll((l) => l.map((e) => (e as HTMLInputElement).checked))
  const only = list.getByRole('button', { name: 'only' }).first()
  await only.click()
  expect((await boxes.evaluateAll((l) => l.map((e) => (e as HTMLInputElement).checked))).filter(Boolean).length).toBe(1)
  await only.click()
  expect(await boxes.evaluateAll((l) => l.map((e) => (e as HTMLInputElement).checked))).toEqual(before)
})

test('Stop halts a long run at once and Rerun brings the button back', async ({ page }) => {
  test.setTimeout(120_000)
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Tiles first' }).click()
  const stop = page.getByRole('button', { name: 'Stop processing' })
  await expect(stop).toBeVisible({ timeout: 20_000 })
  await stop.click()
  await expect(page.locator('footer [role=status]').first()).toContainText('stopped', { timeout: 10_000 })
  await expect(stop).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Rerun' })).toBeEnabled()
  await expect(page.locator('.crash')).toHaveCount(0)
})

test('the Tile plan lists every tile with SVG and DXF downloads', async ({ page }) => {
  await openLayoutPreview(page)
  const panel = page.locator('aside.tilepanel')
  await expect(panel).toContainText('Tiles')
  const href = await panel.locator('a', { hasText: 'DXF' }).first().getAttribute('href')
  const body = await page.evaluate(async (u) => (await (await fetch(u!)).text()), href)
  expect(body).toContain('ENTITIES')
  const svg = await panel.locator('a', { hasText: 'SVG' }).first().getAttribute('href')
  expect(await page.evaluate(async (u) => (await (await fetch(u!)).text()), svg)).toContain('<svg')
})

test('a Tile plan with no connectors hides their settings and plans no blocks', async ({ page }) => {
  await openLayoutPreview(page)
  const bench = page.locator('.bench')
  await expect(bench.getByLabel('Connector diameter', { exact: false }).first()).toBeVisible()
  await bench.getByLabel('Connector shape').selectOption('none')
  await expect(bench.getByText('Connector diameter')).toHaveCount(0)
  await expect(bench.getByLabel('Seam clearance', { exact: false }).first()).toBeVisible()
  await settledNode(page, 'Tile plan')
  await expect(page.locator('aside.tilepanel')).toBeVisible({ timeout: 80_000 })
})

test('a Cut sheet lists its sheets and parts with SVG and DXF downloads', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Templates/ }).click()
  await page.locator('.menu button').filter({ hasText: 'Cut sheet' }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Cut sheet' }).first().dispatchEvent('dblclick')
  const panel = page.locator('aside.tilepanel')
  await expect(panel).toContainText('Sheets', { timeout: 120_000 })
  await expect(panel).toContainText('do not compensate again in CAM')
  // the files are drawn by the engine when the button is clicked
  const dxfDl = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'DXF' }).first().click()
  const compensated = readFileSync((await (await dxfDl).path())!, 'utf8')
  expect(compensated).toContain('CUT_2_OUTER')
  const svgDl = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'SVG' }).first().click()
  expect(readFileSync((await (await svgDl).path())!, 'utf8')).toContain('<svg')
  // the preview draws only the ticked parts, like the volume split panel
  await expect(page.locator('.bench-view .imgcanvas')).toBeVisible({ timeout: 30_000 })
  const boxes = panel.locator('.v3part input[type=checkbox]')
  await expect(boxes.first()).toBeChecked()
  await panel.getByRole('button', { name: 'none', exact: true }).click()
  await expect(boxes.first()).not.toBeChecked()
  await panel.getByRole('button', { name: 'only' }).first().click()
  await expect(boxes.first()).toBeChecked()
  expect(await boxes.evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).checked).length)).toBe(1)
  await panel.getByRole('button', { name: 'all', exact: true }).click()
  expect(await boxes.evaluateAll((els) => els.every((e) => (e as HTMLInputElement).checked))).toBe(true)
  await page.locator('.bench').getByLabel('Compensate paths for tool').uncheck()
  await expect(panel).toContainText('Nominal contours', { timeout: 120_000 })
  const nominalDl = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'DXF' }).first().click()
  const nominal = readFileSync((await (await nominalDl).path())!, 'utf8')
  expect(nominal).toContain('CUT_1_INNER')
  expect(nominal).toContain('CUT_2_OUTER')
  expect(nominal).not.toEqual(compensated)
})

test('menus are exclusive and dismissable, minimap hides when empty', async ({ page }) => {
  await page.goto('/')
  // empty canvas: no minimap
  await expect(page.locator('.react-flow__minimap')).toHaveCount(0)
  // open Project, then a stage menu: only one menu at a time
  await page.getByRole('button', { name: /Project/ }).click()
  await expect(page.locator('.menu.pmenu')).toBeVisible()
  await page.getByRole('button', { name: '+ prepare' }).click()
  await expect(page.locator('.menu.pmenu')).toHaveCount(0)
  await expect(page.locator('.menu')).toHaveCount(1)
  // Escape closes it
  await page.keyboard.press('Escape')
  await expect(page.locator('.menu')).toHaveCount(0)
  // Project menu closes on outside click
  await page.getByRole('button', { name: /Project/ }).click()
  await expect(page.locator('.menu.pmenu')).toBeVisible()
  await page.getByRole('heading', { name: 'Make a stencil', exact: true }).click()
  await expect(page.locator('.menu.pmenu')).toHaveCount(0)
  // Escape closes the Project menu too
  await page.getByRole('button', { name: /Project/ }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.menu.pmenu')).toHaveCount(0)
  // the palette closes any open menu
  await page.getByRole('button', { name: /Project/ }).click()
  await page.keyboard.press('Control+k')
  await expect(page.locator('.menu.pmenu')).toHaveCount(0)
  await expect(page.locator('.cmdpal')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('console starts compact, opens on errors and can be collapsed again', async ({ page }) => {
  await page.goto('/')
  const console = page.getByRole('region', { name: 'Console', exact: true })
  const filters = console.getByRole('group', { name: 'Message levels' })
  await expect(filters).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show console', exact: true })).toBeVisible()
  expect((await console.boundingBox())!.height).toBeLessThan(45)
  await page.getByRole('button', { name: '+ finish' }).click()
  await page.locator('.menu button').filter({ hasText: 'Add pads & mounting holes' }).click()
  await expect(page.getByRole('log', { name: 'Engine log' })).toBeVisible()
  await expect(page.locator('.console-lines .error').first()).toBeVisible()
  await expect(filters).toBeVisible()
  await expect(filters.getByRole('button', { name: 'Debug', exact: true })).toHaveAttribute('aria-pressed', 'false')
  for (const name of ['Info', 'Warnings', 'Errors']) await expect(filters.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.console-lines .error').first()).toContainText(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[error\]/)
  await filters.getByRole('button', { name: 'Info', exact: true }).click()
  await expect(page.locator('.console-lines .info')).toHaveCount(0)
  await expect(page.locator('.console-lines .error').first()).toBeVisible()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    console.getByRole('button', { name: 'Export', exact: true }).click(),
  ])
  const exported = readFileSync((await download.path())!, 'utf8')
  expect(exported).toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[error\]/)
  expect(exported).not.toContain('[info]')
  await filters.getByRole('button', { name: 'Errors', exact: true }).click()
  await expect(console).toContainText('no matching messages')
  await filters.getByRole('button', { name: 'Errors', exact: true }).click()
  await page.getByRole('button', { name: 'Hide console', exact: true }).click()
  await expect(filters).toHaveCount(0)
  await expect(page.getByRole('log', { name: 'Engine log' })).toBeHidden()
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await expect(page.locator('.console-lines .error').first()).toBeVisible()
  await expect(filters.getByRole('button', { name: 'Info', exact: true })).toHaveAttribute('aria-pressed', 'false')
})

test('console follows new messages after its buffer fills, reopening and resizing', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await page.getByRole('button', { name: 'Debug', exact: true }).click()
  const log = page.getByRole('log', { name: 'Engine log' })
  const emit = async (count: number) => page.getByLabel('Project name', { exact: true }).evaluate((input, count) => {
    for (let i = 0; i < count; i++) input.dispatchEvent(new Event('change', { bubbles: true }))
  }, count)
  const bottom = () => log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)
  await emit(510)
  await expect(log.locator(':scope > div')).toHaveCount(500)
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  await log.evaluate((element) => { element.scrollTop = 0 })
  expect(await bottom()).toBeGreaterThan(100)
  await emit(1)
  await expect(log.locator(':scope > div')).toHaveCount(500)
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  await log.evaluate((element) => { element.scrollTop = 0 })
  await page.getByRole('button', { name: 'Hide console', exact: true }).click()
  await emit(1)
  await page.getByRole('button', { name: 'Show console', exact: true }).click()
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(bottom).toBeLessThanOrEqual(1)
})

test('resolved downstream islands are notes on the canvas and in the report', async ({ page }) => {
  await open(page, 'Vector')
  const stencil = page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' })
  await expect(stencil.locator('.badge.info')).toHaveAttribute('title', /bridged downstream/)
  await expect(stencil).not.toContainClass('problem-error')
  await stencil.dispatchEvent('click')
  await page.locator('.inspector').getByRole('button', { name: /Show .*note/ }).click()
  await expect(page.locator('.inspector .finding.info')).toContainText('bridged downstream')
  await page.getByRole('button', { name: /^Report/ }).click()
  await expect(page.locator('.report')).toContainText('bridged downstream')
  await expect(page.locator('.report .verdict')).toHaveText('ready')
  await page.getByRole('button', { name: /Project/ }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Export everything/ }).click()])
  const { unzipSync, strFromU8 } = await import('fflate')
  const exported = strFromU8(unzipSync(readFileSync((await download.path())!))['findings.txt'])
  expect(exported).toContain('[info] Vector stencil: 1 island bridged downstream')
  expect(exported).not.toContain('[error] Vector stencil:')
  await page.locator('.react-flow__node').filter({ hasText: 'Bridges' }).getByRole('button', { name: 'Delete node' }).dispatchEvent('click')
  await expect(stencil.locator('.badge.error')).toHaveAttribute('title', /island/)
})

test('initial canvas stays readable and parameter edits preserve user zoom', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await open(page, null)
  const zoom = () => page.locator('.react-flow__viewport').evaluate((e) => Number(/scale\(([\d.]+)\)/.exec((e as HTMLElement).style.transform)![1]))
  await expect.poll(zoom).toBeGreaterThanOrEqual(0.8)
  await expect(page.getByRole('button', { name: 'Templates', exact: true })).toHaveText('Templates')
  await page.screenshot({ path: testInfo.outputPath('canvas.png') })
  await page.locator('.react-flow__controls-zoomin').click()
  await page.waitForTimeout(400)
  const before = await zoom()
  await page.locator('.react-flow__node').filter({ hasText: 'Threshold' }).dispatchEvent('click')
  await page.locator('.inspector input[type=number]').first().fill('120')
  await expect.poll(zoom).toBe(before)
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(400)
  expect(await zoom()).toBeLessThan(before)
  await page.setViewportSize({ width: 820, height: 900 })
  await page.locator('.react-flow__pane').click({ position: { x: 30, y: 30 } })
  await expect(page.getByRole('button', { name: 'Templates', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('canvas-narrow.png') })
})

test('inspector and workbench footers stay visible while long forms scroll', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await open(page, 'Vector')
  const trace = page.locator('.react-flow__node').filter({ hasText: 'Trace' })
  await trace.dispatchEvent('click')
  const atFoot = async (selector: string) => {
    const panel = page.locator(selector)
    const foot = panel.locator('.panel-foot')
    await expect(foot.getByRole('button', { name: 'Delete node' })).toBeVisible()
    const p = (await panel.boundingBox())!, f = (await foot.boundingBox())!
    expect(Math.abs(p.y + p.height - (f.y + f.height))).toBeLessThan(15)
    const scroll = panel.locator('.panel-scroll')
    await scroll.evaluate((e) => { e.scrollTop = e.scrollHeight })
    expect((await foot.boundingBox())!.y).toBe(f.y)
  }
  await atFoot('.inspector')
  await trace.dispatchEvent('dblclick')
  await atFoot('.bench-params')
  const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations
    .filter((x) => x.impact === 'serious' || x.impact === 'critical')
  expect(violations.map((x) => x.id)).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('preview-desktop.png') })
  await page.getByRole('button', { name: 'Close preview' }).click()
  await page.locator('.react-flow__node').filter({ hasText: 'Vector stencil' }).dispatchEvent('dblclick')
  await page.setViewportSize({ width: 820, height: 700 })
  await atFoot('.bench-params')
  expect(await page.locator('.bench-params .panel-scroll').evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('preview-narrow.png') })
})
