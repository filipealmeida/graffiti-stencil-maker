import type { GraphJson, NodeType } from './api'

export type ImageBackend = 'comfyui' | 'unsloth' | 'openrouter'
export interface ChatMessage { role: 'user' | 'assistant'; content: string }
interface ImageRequest {
  url: string
  model: string
  prompt: string
}
interface LocalImageSettings extends ImageRequest {
  backend: 'comfyui' | 'unsloth'
  workflow?: JsonObject
  width: number
  height: number
  seed: number
  steps: number
}
interface OpenRouterSettings extends ImageRequest {
  backend: 'openrouter'
  aspectRatio: string
  resolution: string
  quality: string
}
export type ImageSettings = LocalImageSettings | OpenRouterSettings
export interface OpenRouterModel { id: string; name: string; aspectRatios: string[]; resolutions: string[]; qualities: string[]; requiresReference: boolean }
type JsonObject = Record<string, unknown>
interface RequestOptions {
  key: string
  signal: AbortSignal
  status: (message: string) => void
}
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v)

export const aiImageType: NodeType = {
  id: 'ai_image', label: 'AI Image', stage: 'trace', inputs: [],
  outputs: [{ name: 'image', type: 'image' }],
  doc: 'Generate an image with ComfyUI, Unsloth or OpenRouter, or import an image made elsewhere. Chat refines prompts, not pixels.',
  params: [
    { name: 'image_id', label: 'Generated image', kind: 'text', default: '' },
    { name: 'backend', label: 'Backend', kind: 'choice', default: 'comfyui', choices: ['comfyui', 'unsloth', 'openrouter'] },
    { name: 'url', label: 'Backend URL', kind: 'text', default: 'http://127.0.0.1:8188' },
    { name: 'workflow', label: 'ComfyUI workflow', kind: 'choice', default: 'zimage', choices: ['zimage', 'custom'] },
    { name: 'workflow_name', label: 'Custom workflow name', kind: 'text', default: '' },
    { name: 'workflow_json', label: 'Custom workflow (API format)', kind: 'text', default: '' },
    { name: 'model', label: 'Unsloth image model', kind: 'text', default: 'unsloth/Qwen-Image-2.1-Turbo-GGUF' },
    { name: 'openrouter_model', label: 'OpenRouter image model', kind: 'text', default: '' },
    { name: 'openrouter_aspect_ratio', label: 'Aspect ratio', kind: 'text', default: '' },
    { name: 'openrouter_resolution', label: 'Resolution', kind: 'text', default: '' },
    { name: 'openrouter_quality', label: 'Quality', kind: 'text', default: '' },
    { name: 'prompt', label: 'Image prompt', kind: 'string', default: '' },
    { name: 'width', label: 'Width (px)', kind: 'int', default: 1024, min: 256, max: 2048, step: 16 },
    { name: 'height', label: 'Height (px)', kind: 'int', default: 1024, min: 256, max: 2048, step: 16 },
    { name: 'steps', label: 'Steps', kind: 'int', default: 12, min: 1, max: 100 },
    { name: 'seed', label: 'Seed (-1 for random)', kind: 'int', default: -1, min: -1, max: 4294967295 },
    { name: 'chat_url', label: 'Chat URL', kind: 'text', default: 'http://127.0.0.1:8888' },
    { name: 'chat_model', label: 'Chat model', kind: 'text', default: 'unsloth/Qwen3.8-Flash-Next-GGUF:Q8_0' },
  ],
}
const MEMORY_KEY = 'studio.aiImage.backends'
interface Memory { backend?: ImageBackend; urls?: Partial<Record<ImageBackend | 'chat', string>> }
const BACKEND_URLS: Record<ImageBackend, string> = {
  comfyui: 'http://127.0.0.1:8188', unsloth: 'http://127.0.0.1:8888', openrouter: 'https://openrouter.ai/api/v1',
}
function memory(): Memory {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? '{}')
    return object(v) ? v as Memory : {}
  } catch { return {} }
}
export function rememberedUrl(backend: ImageBackend): string { return memory().urls?.[backend] ?? BACKEND_URLS[backend] }
/** Remember a URL the user typed, so the next AI node starts with the same servers. Invalid URLs are ignored. */
export function rememberBackend(kind: ImageBackend | 'chat', url: string) {
  try {
    backendUrl(url)
    const m = memory()
    const next: Memory = { ...m, urls: { ...m.urls, [kind]: url } }
    if (kind !== 'chat') next.backend = kind
    localStorage.setItem(MEMORY_KEY, JSON.stringify(next))
  } catch { /* a convenience only */ }
}
export function rememberedAiParams(): Record<string, unknown> {
  const m = memory()
  const backend = m.backend === 'unsloth' || m.backend === 'openrouter' ? m.backend : 'comfyui'
  return { backend, url: rememberedUrl(backend), chat_url: m.urls?.chat ?? aiImageType.params.find((p) => p.name === 'chat_url')!.default,
    ...(backend === 'comfyui' ? {} : { steps: 8 }) }
}

export const aiImageDefaults = Object.fromEntries(aiImageType.params.map((p) => [p.name, p.default]))

/** Network work is manual; the offline engine sees only the last successful source image. */
export function imageSourceGraph(graph: GraphJson): GraphJson {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => n.type === 'ai_image'
      ? { ...n, type: 'source', params: { image_id: n.params.image_id ?? '', resolution_percent: 100 } }
      : n),
  }
}

export function backendUrl(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('Enter an absolute HTTP or HTTPS backend URL.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Backend URLs must use HTTP(S), without embedded credentials, query strings or fragments.')
  return url.href.replace(/\/+$/, '')
}

export function chatMessages(value: unknown): ChatMessage[] {
  if (value === undefined) return []
  const isMessage = (m: unknown): m is ChatMessage => object(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
  if (!Array.isArray(value) || !value.every(isMessage))
    throw new Error('Invalid AI chat history: expected user/assistant text messages.')
  return value.map((m) => ({ role: m.role, content: m.content }))
}

export function imageSettings(params: Record<string, unknown>): ImageSettings {
  const get = (name: string) => params[name] ?? aiImageType.params.find((p) => p.name === name)?.default
  const number = (name: string) => {
    const value = get(name)
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name} must be a finite number.`)
    return value
  }
  const backend = get('backend')
  if (backend !== 'comfyui' && backend !== 'unsloth' && backend !== 'openrouter') throw new Error('Choose an image backend.')
  const url = backendUrl(String(get('url')))
  const prompt = String(get('prompt')).trim()
  if (!prompt) throw new Error('Enter an image prompt before generating.')
  if (backend === 'openrouter') {
    const model = String(get('openrouter_model')).trim()
    if (!model) throw new Error('Choose an OpenRouter image model.')
    return { backend, url, model, prompt, aspectRatio: String(get('openrouter_aspect_ratio')),
      resolution: String(get('openrouter_resolution')), quality: String(get('openrouter_quality')) }
  }
  const settings: LocalImageSettings = { backend, url, model: String(get('model')), prompt,
    width: number('width'), height: number('height'), seed: number('seed'), steps: number('steps') }
  for (const n of [settings.width, settings.height])
    if (!Number.isInteger(n) || n < 256 || n > 2048 || n % 16) throw new Error('Image dimensions must be multiples of 16 between 256 and 2048.')
  if (!Number.isInteger(settings.seed) || settings.seed < -1 || settings.seed > 4294967295)
    throw new Error('Seed must be -1 or an integer between 0 and 4294967295.')
  if (!Number.isInteger(settings.steps) || settings.steps < 1 || settings.steps > 100)
    throw new Error('Steps must be an integer between 1 and 100.')
  if (backend === 'unsloth' && !settings.model.trim()) throw new Error('Enter the Unsloth image model.')
  if (backend === 'comfyui' && get('workflow') === 'custom') settings.workflow = parseWorkflow(String(get('workflow_json')))
  return settings
}

/** Accepts only ComfyUI's API format ("Export (API)"), not the editor's node-graph format. */
export function parseWorkflow(text: string): JsonObject {
  if (!text.trim()) throw new Error('Import or paste a ComfyUI workflow in API format, or choose the built-in workflow.')
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('The ComfyUI workflow is not valid JSON.') }
  if (object(data) && Array.isArray(data.nodes))
    throw new Error('This is an editor-format workflow. In ComfyUI choose Workflow > Export (API) and use that file.')
  const nodes = object(data) ? Object.values(data) : []
  if (!object(data) || !nodes.length || !nodes.every((n) => object(n) && typeof n.class_type === 'string' && object(n.inputs)))
    throw new Error('Not a ComfyUI API-format workflow: expected nodes with class_type and inputs.')
  return data
}

const PLACEHOLDER = /\{\{(prompt|width|height|seed|steps)\}\}/g
type Vars = Record<string, string | number>

function fill(value: unknown, vars: Vars, used: Set<string>): unknown {
  if (typeof value === 'string') {
    const whole = /^\{\{(prompt|width|height|seed|steps)\}\}$/.exec(value)
    if (whole) { used.add(whole[1]); return vars[whole[1]] }
    return value.replace(PLACEHOLDER, (_, name: string) => { used.add(name); return String(vars[name]) })
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars, used))
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars, used)]))
  return value
}

/**
 * Fills {{prompt}}, {{width}}, {{height}}, {{seed}} and {{steps}} placeholders. Settings without a
 * placeholder are bound to the sampler and latent nodes where that is unambiguous.
 */
export function customWorkflow(s: LocalImageSettings): { prompt: JsonObject; output: string } {
  const vars: Vars = { prompt: s.prompt, width: s.width, height: s.height, seed: s.seed, steps: s.steps }
  const used = new Set<string>()
  const prompt = fill(s.workflow, vars, used) as Record<string, { class_type: string; inputs: JsonObject }>
  const nodes = Object.values(prompt)
  const sampler = nodes.find((n) => n.class_type.startsWith('KSampler'))
  if (!used.has('prompt')) {
    const link = sampler?.inputs.positive
    const target = Array.isArray(link) ? prompt[String(link[0])] : undefined
    if (!target || typeof target.inputs.text !== 'string')
      throw new Error('Cannot find the prompt in this workflow. Put {{prompt}} in its positive text input.')
    target.inputs.text = s.prompt
  }
  const set = (node: { inputs: JsonObject } | undefined, name: string, value: number) => {
    if (node && typeof node.inputs[name] === 'number') node.inputs[name] = value
  }
  if (!used.has('seed')) { set(sampler, 'seed', s.seed); set(sampler, 'noise_seed', s.seed) }
  if (!used.has('steps')) set(sampler, 'steps', s.steps)
  for (const latent of nodes.filter((n) => /^Empty.*Latent/.test(n.class_type))) {
    if (!used.has('width')) set(latent, 'width', s.width)
    if (!used.has('height')) set(latent, 'height', s.height)
  }
  const output = Object.entries(prompt).find(([, n]) => n.class_type === 'SaveImage')
    ?? Object.entries(prompt).find(([, n]) => n.class_type === 'PreviewImage')
  if (!output) throw new Error('This workflow has no SaveImage or PreviewImage node to read the result from.')
  return { prompt, output: output[0] }
}

export async function listComfyWorkflows(url: string, signal: AbortSignal): Promise<string[]> {
  const response = await request(url, '/userdata?dir=workflows&recurse=true', { key: '', signal, status: () => {} })
  const data: unknown = await response.json()
  const names = Array.isArray(data) ? data.filter((n): n is string => typeof n === 'string' && n.endsWith('.json')) : []
  if (!names.length) throw new Error('ComfyUI has no saved workflows. Save one in ComfyUI, or import an API-format file.')
  return names.sort((a, b) => a.localeCompare(b))
}

export async function loadComfyWorkflow(url: string, name: string, signal: AbortSignal): Promise<string> {
  const response = await request(url, `/userdata/${encodeURIComponent(`workflows/${name}`)}`, { key: '', signal, status: () => {} })
  const text = await response.text()
  parseWorkflow(text)
  return text
}

/** OpenAI-compatible model list, as served by Unsloth at /v1/models. */
export async function listModels(url: string, key: string, signal: AbortSignal): Promise<string[]> {
  const data = await json(url, '/v1/models', { key, signal, status: () => {} })
  const ids = Array.isArray(data.data)
    ? data.data.flatMap((m) => object(m) && typeof m.id === 'string' && m.id ? [m.id] : []) : []
  if (!ids.length) throw new Error('The backend returned no models. Download or load a model there first.')
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}

export function zImageWorkflow(s: LocalImageSettings) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_fp8_e4m3fn.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp8_mixed.safetensors', type: 'lumina2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: s.prompt } },
    '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    '6': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3 } },
    '7': { class_type: 'EmptySD3LatentImage', inputs: { width: s.width, height: s.height, batch_size: 1 } },
    '8': { class_type: 'KSampler', inputs: { model: ['6', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['7', 0], seed: s.seed, steps: s.steps, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1 } },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'stencil_studio' } },
  }
}

async function request(url: string, path: string, options: RequestOptions, body?: unknown): Promise<Response> {
  const base = backendUrl(url)
  if (typeof location !== 'undefined' && location.protocol === 'https:' && base.startsWith('http:'))
    throw new Error('This HTTPS Studio cannot contact an HTTP backend. Use an HTTPS backend or run Studio locally over HTTP.')
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.key ? { Authorization: `Bearer ${options.key}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: options.signal,
      credentials: 'omit', redirect: 'error',
    })
  } catch (error) {
    options.signal.throwIfAborted()
    throw new Error('Cannot reach the AI backend. Check its URL, network access and browser CORS permissions.', { cause: error })
  }
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? ' Check the session API key.'
      : [409, 503].includes(response.status) ? ' The backend may be busy; wait before trying again.' : ''
    throw new Error(`AI backend returned HTTP ${response.status}.${hint}`)
  }
  return response
}

async function json(url: string, path: string, options: RequestOptions, body?: unknown): Promise<JsonObject> {
  const data: unknown = await (await request(url, path, options, body)).json()
  if (!object(data)) throw new Error('The AI backend returned an invalid JSON object.')
  return data
}

export async function listOpenRouterModels(url: string, signal: AbortSignal): Promise<OpenRouterModel[]> {
  const data = await json(url, '/images/models', { key: '', signal, status: () => {} })
  if (!Array.isArray(data.data)) throw new Error('OpenRouter returned an invalid image model list.')
  const models: OpenRouterModel[] = []
  for (const item of data.data) {
    if (!object(item) || typeof item.id !== 'string' || !item.id) continue
    const params = object(item.supported_parameters) ? item.supported_parameters : {}
    const choices = (name: string) => {
      const value = params[name]
      return object(value) && value.type === 'enum' && Array.isArray(value.values)
        ? value.values.filter((v): v is string => typeof v === 'string') : []
    }
    const references = params.input_references
    models.push({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id,
      aspectRatios: choices('aspect_ratio'), resolutions: choices('resolution'), qualities: choices('quality'),
      requiresReference: object(references) && typeof references.min === 'number' && references.min > 0 })
  }
  if (!models.length) throw new Error('OpenRouter returned no image models.')
  return models.sort((a, b) => a.name.localeCompare(b.name))
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, 1000)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function png(bytes: Uint8Array, width: number, height: number): Blob {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < 24 || !signature.every((n, i) => bytes[i] === n)) throw new Error('The AI backend did not return a PNG image.')
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (header.getUint32(16) !== width || header.getUint32(20) !== height)
    throw new Error('The AI backend returned different image dimensions than requested.')
  return new Blob([bytes as BlobPart], { type: 'image/png' })
}

export async function normaliseImage(image: Blob): Promise<Blob> {
  const header = new Uint8Array(await image.slice(0, 12).arrayBuffer())
  const webp = header.length >= 12 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...header.slice(8, 12)) === 'WEBP'
  if (!webp) {
    if (!image.type && header[0] === 0xff && header[1] === 0xd8) return image.slice(0, image.size, 'image/jpeg')
    if (!image.type && header[0] === 0x89 && header[1] === 0x50) return image.slice(0, image.size, 'image/png')
    return image
  }
  const bitmap = await createImageBitmap(image)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Cannot convert the WebP image.')
    context.drawImage(bitmap, 0, 0)
    const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!converted) throw new Error('Cannot convert the WebP image.')
    return converted
  } finally { bitmap.close() }
}

export async function generateImage(settings: ImageSettings, options: RequestOptions): Promise<{ image: Blob; seed?: number }> {
  const s = { ...settings }
  options.status('Submitting image request')
  if (s.backend === 'openrouter') {
    const data = await json(s.url, '/images', options, {
      model: s.model, prompt: s.prompt, response_format: 'b64_json',
      ...(s.aspectRatio ? { aspect_ratio: s.aspectRatio } : {}),
      ...(s.resolution ? { resolution: s.resolution } : {}),
      ...(s.quality ? { quality: s.quality } : {}),
    })
    const item = Array.isArray(data.data) ? data.data[0] : undefined
    if (!object(item) || typeof item.b64_json !== 'string' || !item.b64_json)
      throw new Error('OpenRouter returned no base64 image.')
    let binary: string
    try { binary = atob(item.b64_json) } catch { throw new Error('OpenRouter returned malformed image base64.') }
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    const mime = typeof item.media_type === 'string' ? item.media_type : ''
    options.status('Reading generated image')
    if (mime && !['image/png', 'image/jpeg', 'image/svg+xml', 'image/bmp', 'image/webp'].includes(mime))
      throw new Error(`Unsupported OpenRouter image format: ${mime}.`)
    return { image: await normaliseImage(new Blob([bytes], { type: mime })) }
  }
  if (s.seed === -1) s.seed = crypto.getRandomValues(new Uint32Array(1))[0]
  if (s.backend === 'unsloth') {
    const data = await json(s.url, '/v1/images/generations', options, {
      model: s.model, prompt: s.prompt, width: s.width, height: s.height, seed: s.seed,
      steps: s.steps, guidance: 1, n: 1, output_format: 'png', response_format: 'b64_json',
    })
    const item = Array.isArray(data.data) ? data.data[0] : undefined
    if (!object(item) || typeof item.b64_json !== 'string' || !item.b64_json)
      throw new Error('Unsloth returned no base64 image.')
    options.status('Reading generated image')
    let binary: string
    try { binary = atob(item.b64_json) } catch { throw new Error('Unsloth returned malformed image base64.') }
    return { image: png(Uint8Array.from(binary, (c) => c.charCodeAt(0)), s.width, s.height), seed: s.seed }
  }

  const workflow = s.workflow ? customWorkflow(s) : { prompt: zImageWorkflow(s), output: '10' }
  const queued = await json(s.url, '/prompt', options, { prompt: workflow.prompt, client_id: crypto.randomUUID() })
  if (typeof queued.prompt_id !== 'string' || !queued.prompt_id || (object(queued.node_errors) && Object.keys(queued.node_errors).length))
    throw new Error(s.workflow ? 'ComfyUI rejected the workflow. Check its nodes, inputs and installed models in ComfyUI.'
      : 'ComfyUI rejected the Z-Image Turbo workflow. Check that its UNET, Qwen encoder and VAE are installed.')
  const promptId = queued.prompt_id
  try {
    for (;;) {
      options.signal.throwIfAborted()
      options.status('ComfyUI queued or generating')
      const history = await json(s.url, `/history/${encodeURIComponent(promptId)}`, options)
      const entry = history[promptId]
      if (object(entry)) {
        const status = object(entry.status) ? entry.status : undefined
        if (status?.status_str === 'error') throw new Error('ComfyUI execution failed. Check this prompt in the ComfyUI queue/history for model or GPU errors.')
        const outputs = object(entry.outputs) ? entry.outputs : {}
        const out = outputs[workflow.output]
        const saved = object(out) ? out : undefined
        const item = saved && Array.isArray(saved.images) ? saved.images[0] : undefined
        if (object(item) && typeof item.filename === 'string' && typeof item.subfolder === 'string' && (item.type === 'output' || (s.workflow && item.type === 'temp'))) {
          options.status('Downloading generated image')
          const query = new URLSearchParams({ filename: item.filename, subfolder: item.subfolder, type: item.type })
          const response = await request(s.url, `/view?${query}`, options)
          const bytes = new Uint8Array(await response.arrayBuffer())
          // A custom workflow may legitimately resize, so only the built-in one has a fixed size to verify.
          return { image: s.workflow ? await normaliseImage(new Blob([bytes as BlobPart])) : png(bytes, s.width, s.height), seed: s.seed }
        }
        if (status?.completed === true) throw new Error('ComfyUI completed without a saved image.')
      }
      await pause(options.signal)
    }
  } finally {
    // Delete only our queued job. A global /interrupt could stop somebody else's work.
    if (options.signal.aborted) {
      options.status('Cancelled locally; a running backend job may continue')
      try {
        await request(s.url, '/queue', { ...options, signal: AbortSignal.timeout(10000) }, { delete: [promptId] })
      } catch {
        options.status('Cancelled locally; could not remove the backend queue entry')
      }
    }
  }
}

export async function refinePrompt(url: string, model: string, history: ChatMessage[], prompt: string, change: string, options: RequestOptions): Promise<string> {
  if (!model.trim() || !change.trim()) throw new Error('Enter a chat model and describe the image or change.')
  options.status('Refining image prompt')
  const data = await json(url, '/v1/chat/completions', options, {
    model, stream: false, max_tokens: 1024, enable_thinking: false, enable_tools: false,
    messages: [
      { role: 'system', content: 'You help create images for stencil artwork. Reply only with a complete image-generation prompt, incorporating the user requests. Preserve requested details unless changed. Do not claim to see or edit an image; only text-to-image regeneration is available.' },
      ...history,
      { role: 'user', content: `Current image prompt:\n${prompt || '(none yet)'}\n\nRequested image or change:\n${change}` },
    ],
  })
  const choice = Array.isArray(data.choices) ? data.choices[0] : undefined
  const message = object(choice) && object(choice.message) ? choice.message : undefined
  if (!message || typeof message.content !== 'string' || !message.content.trim())
    throw new Error('The chat backend returned no image prompt.')
  if (object(choice) && choice.finish_reason === 'length') throw new Error('The chat prompt was truncated. Shorten the conversation or request.')
  return message.content.trim()
}
