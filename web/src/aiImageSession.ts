import { create } from 'zustand'
import { api } from './api'
import { aiImageDefaults, backendUrl, chatMessages, generateImage, imageSettings, normaliseImage, refinePrompt } from './aiImage'
import { checkpoint, logAction, reportError, useStudio, type StudioNode } from './store'

interface Job { busy: boolean; message: string; error?: string }
interface Session {
  keys: Record<string, string>
  jobs: Record<string, Job>
  setKey: (url: string, key: string) => void
}

// Credentials never enter the graph, browser storage, worker messages or action log.
export const useAiSession = create<Session>((set) => ({
  keys: {}, jobs: {},
  setKey: (url, key) => set((s) => ({ keys: { ...s.keys, [url]: key } })),
}))

const active = new Map<string, { controller: AbortController; imageUrl?: string }>()
const updateJob = (id: string, job: Job) => useAiSession.setState((s) => ({ jobs: { ...s.jobs, [id]: job } }))
export const cancelAiJob = (id: string) => active.get(id)?.controller.abort()

useStudio.subscribe((state) => {
  for (const [id, job] of active) if (!state.nodes.some((n) => n.id === id && n.data.type === 'ai_image')) job.controller.abort()
})

async function job(node: StudioNode, kind: 'image' | 'chat' | 'import', work: (signal: AbortSignal, status: (text: string) => void) => Promise<void>) {
  if (active.has(node.id)) return
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, 10 * 60 * 1000)
  const status = (message: string) => updateJob(node.id, { busy: true, message })
  try {
    active.set(node.id, { controller })
    status('Connecting to AI backend')
    await work(controller.signal, status)
    controller.signal.throwIfAborted()
    const message = kind === 'image' ? 'Image generated' : kind === 'import' ? 'Image imported' : 'Prompt ready; review it, then generate an image'
    updateJob(node.id, { busy: false, message })
    logAction(message, node.id, 'info')
  } catch (error) {
    if (controller.signal.aborted && !timedOut) {
      const message = 'Cancelled locally; a running backend job may continue.'
      updateJob(node.id, { busy: false, message })
      logAction(message, node.id, 'info')
    } else {
      const message = timedOut ? 'AI request timed out after 10 minutes; the backend may still be running.' : error instanceof Error ? error.message : String(error)
      updateJob(node.id, { busy: false, message: '', error: message })
      reportError(message, node.id)
    }
  } finally {
    clearTimeout(timer)
    active.delete(node.id)
  }
}

function apply(node: StudioNode, signal: AbortSignal, params: Record<string, unknown>) {
  signal.throwIfAborted()
  const current = useStudio.getState().nodes.find((n) => n.id === node.id)
  if (!current || current.data.type !== 'ai_image' || current.data.params !== node.data.params)
    throw new Error('The AI node changed while this request was running; the result was not applied. Try again.')
  checkpoint()
  useStudio.setState((s) => ({
    nodes: s.nodes.map((n) => n.id === node.id ? { ...n, data: { ...n.data, params: { ...n.data.params, ...params } } } : n),
  }))
  checkpoint()
}

export async function importNodeImage(node: StudioNode, file: File) {
  await job(node, 'import', async (signal, status) => {
    status('Importing image')
    const converted = await normaliseImage(file)
    const image = await api.upload(converted === file ? file : new File([converted], file.name.replace(/\.webp$/i, '.png'), { type: converted.type }))
    apply(node, signal, { image_id: image.id, generated_seed: undefined, generated_prompt: undefined })
  })
}

export async function generateNodeImage(node: StudioNode) {
  // Validate inside the job so invalid settings follow the same visible error path.
  await job(node, 'image', async (signal, status) => {
    const p = { ...aiImageDefaults, ...node.data.params }
    const settings = imageSettings(p)
    const entry = active.get(node.id)
    if ([...active.entries()].some(([id, a]) => id !== node.id && a.imageUrl === settings.url))
      throw new Error('An image request to this backend is already running. Wait for it to finish.')
    if (entry) entry.imageUrl = settings.url
    status('Generating image; the backend may take several minutes')
    const result = await generateImage(settings, { key: useAiSession.getState().keys[String(p.url)] ?? '', signal, status })
    signal.throwIfAborted()
    status('Storing generated image')
    const extension = result.image.type === 'image/svg+xml' ? 'svg' : result.image.type === 'image/jpeg' ? 'jpg'
      : result.image.type === 'image/bmp' ? 'bmp' : 'png'
    const image = await api.upload(new File([result.image], `ai-${settings.backend}.${extension}`, { type: result.image.type }))
    apply(node, signal, { image_id: image.id, generated_seed: result.seed, generated_prompt: settings.prompt })
  })
}

export async function refineNodePrompt(node: StudioNode, change: string) {
  await job(node, 'chat', async (signal, status) => {
    const p = { ...aiImageDefaults, ...node.data.params }
    const url = String(p.chat_url ?? '')
    backendUrl(url)
    const history = chatMessages(p.messages)
    const prompt = await refinePrompt(url, String(p.chat_model ?? ''), history, String(p.prompt ?? ''), change, {
      key: useAiSession.getState().keys[url] ?? '', signal, status,
    })
    apply(node, signal, { prompt, messages: [...history, { role: 'user', content: change.trim() }, { role: 'assistant', content: prompt }] })
  })
}
