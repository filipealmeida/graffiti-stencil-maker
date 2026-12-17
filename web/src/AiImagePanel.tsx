import { useId, useState } from 'react'
import { aiImageType, chatMessages, listComfyWorkflows, listModels, listOpenRouterModels, loadComfyWorkflow, parseWorkflow, rememberBackend, rememberedUrl, type ImageBackend, type OpenRouterModel } from './aiImage'
import { cancelAiJob, generateNodeImage, importNodeImage, refineNodePrompt, useAiSession } from './aiImageSession'
import { checkpoint, useStudio, type StudioNode } from './store'
import SourceActions from './SourceActions'
import { helpFor } from './help'

function ApiKey({ url }: { url: string }) {
  const key = useAiSession((s) => s.keys[url] ?? '')
  const setKey = useAiSession((s) => s.setKey)
  const helpId = useId()
  return <div className="row">
    <label htmlFor={helpId}>API key (this URL, session only)</label>
    <input id={helpId} type="password" autoComplete="off" spellCheck={false} value={key} aria-describedby={`${helpId}-help`} onChange={(e) => setKey(url, e.target.value)} />
    <small className="help" id={`${helpId}-help`}>Sent only to this backend when you explicitly make a request; it is not saved with the project or in browser storage.</small>
  </div>
}

export default function AiImagePanel({ node }: { node: StudioNode }) {
  const setParam = useStudio((s) => s.setParam)
  const showHelp = useStudio((s) => s.showHelp)
  const setShowHelp = useStudio((s) => s.setShowHelp)
  const job = useAiSession((s) => s.jobs[node.id])
  const [change, setChange] = useState('')
  const [catalogue, setCatalogue] = useState<{ url: string; models: OpenRouterModel[] }>()
  const [loadingModels, setLoadingModels] = useState(false)
  const [modelError, setModelError] = useState('')
  const [names, setNames] = useState<{ url: string; kind: 'image' | 'chat'; ids: string[] }>()
  const [workflows, setWorkflows] = useState<{ url: string; names: string[] }>()
  const [listing, setListing] = useState('')
  const [listError, setListError] = useState('')
  const modelsId = useId()
  const unslothId = useId()
  const chatModelsId = useId()
  const helpPrefix = useId()
  const helpId = (name: string) => `${helpPrefix}-${name}`
  const p = node.data.params
  const text = (name: string) => String(p[name] ?? aiImageType.params.find((d) => d.name === name)?.default ?? '')
  const help = (name: string, fallback: string) => <small className="help" id={helpId(name)}>{helpFor('ai_image', name) ?? fallback}</small>
  const busy = job?.busy ?? false
  let history: ReturnType<typeof chatMessages> = []
  let historyError = ''
  try { history = chatMessages(p.messages) } catch (error) { historyError = error instanceof Error ? error.message : String(error) }
  const field = (name: string, label: string, list?: string) => <div className="row">
    <label htmlFor={helpId(`${name}-field`)}>{label}</label>
    <input id={helpId(`${name}-field`)} list={list} aria-describedby={helpId(name)} value={text(name)} spellCheck={false} onChange={(e) => {
      setParam(node.id, name, e.target.value)
      if (name === 'url') rememberBackend(text('backend') as ImageBackend, e.target.value)
      if (name === 'chat_url') rememberBackend('chat', e.target.value)
    }} />
    {help(name, `Set the ${label.toLowerCase()} used for this request.`)}
  </div>
  const backend = text('backend')
  const selectBackend = (value: ImageBackend) => {
    checkpoint()
    setParam(node.id, 'backend', value)
    const url = rememberedUrl(value)
    setParam(node.id, 'url', url)
    rememberBackend(value, url)
    if (value !== 'openrouter') setParam(node.id, 'steps', value === 'comfyui' ? 12 : 8)
    checkpoint()
  }
  const keyFor = (url: string) => useAiSession.getState().keys[url] ?? ''
  const list = async (what: string, work: () => Promise<void>) => {
    setListing(what)
    setListError('')
    try { await work() } catch (error) {
      setListError(error instanceof Error ? error.message : String(error))
    } finally { setListing('') }
  }
  const loadNames = (kind: 'image' | 'chat') => list('models', async () => {
    const url = text(kind === 'chat' ? 'chat_url' : 'url')
    setNames({ url, kind, ids: await listModels(url, keyFor(url), AbortSignal.timeout(15000)) })
  })
  const loadWorkflows = () => list('workflows', async () => {
    const url = text('url')
    setWorkflows({ url, names: await listComfyWorkflows(url, AbortSignal.timeout(15000)) })
  })
  const useWorkflow = (text: string, name: string) => {
    checkpoint()
    setParam(node.id, 'workflow', 'custom')
    setParam(node.id, 'workflow_json', text)
    setParam(node.id, 'workflow_name', name)
    checkpoint()
  }
  const pickWorkflow = (name: string) => list('workflow', async () => {
    useWorkflow(await loadComfyWorkflow(text('url'), name, AbortSignal.timeout(15000)), name)
  })
  const importWorkflow = (file: File) => list('workflow', async () => {
    const body = await file.text()
    parseWorkflow(body)
    useWorkflow(body, file.name)
  })
  const namesFor = (kind: 'image' | 'chat') => names?.kind === kind && names.url === text(kind === 'chat' ? 'chat_url' : 'url') ? names.ids : []
  const models = catalogue?.url === text('url') ? catalogue.models : []
  const selectedModel = models.find((m) => m.id === text('openrouter_model'))
  const loadModels = async () => {
    setLoadingModels(true)
    setModelError('')
    try {
      const url = text('url')
      setCatalogue({ url, models: await listOpenRouterModels(url, AbortSignal.timeout(15000)) })
    } catch (error) {
      setModelError(error instanceof Error ? error.message : String(error))
    } finally { setLoadingModels(false) }
  }
  const changeModel = (value: string) => {
    setParam(node.id, 'openrouter_model', value)
    setParam(node.id, 'openrouter_aspect_ratio', '')
    setParam(node.id, 'openrouter_resolution', '')
    setParam(node.id, 'openrouter_quality', '')
  }
  const choice = (name: string, label: string, values: string[]) => values.length > 0 && <div className="row">
    <label htmlFor={helpId(`${name}-field`)}>{label}</label>
    <select id={helpId(`${name}-field`)} aria-describedby={helpId(name)} value={text(name)} onChange={(e) => setParam(node.id, name, e.target.value)}>
      <option value="">Model default</option>
      {values.map((v) => <option value={v} key={v}>{v}</option>)}
    </select>
    {help(name, `Optional ${label.toLowerCase()} sent when the selected model supports it.`)}
  </div>
  return <div className={`ai-image-panel${showHelp ? ' show-help' : ''}`}>
    <p className="mut">{aiImageType.doc}</p>
    <p className="mut">Only explicit model-list, chat or generation actions contact your servers. Prompts are sent to the configured URLs; keys are never saved. The last successful image stays available offline.</p>
    <button className="help-toggle" aria-pressed={showHelp} onClick={() => setShowHelp(!showHelp)}>
      {showHelp ? 'Hide help' : 'Show help'}
    </button>
    <fieldset disabled={busy || loadingModels || !!listing}>
      <legend>Image generator</legend>
      <div className="row"><label htmlFor={helpId('backend-field')}>Image backend</label><select id={helpId('backend-field')} aria-describedby={helpId('backend')} value={backend} onChange={(e) => selectBackend(e.target.value as ImageBackend)}>
        <option value="comfyui">ComfyUI - Z-Image Turbo FP8</option><option value="unsloth">Unsloth - OpenAI images API</option><option value="openrouter">OpenRouter - online image models</option>
      </select>{help('backend', 'Select the service used to generate images.')}</div>
      {field('url', 'Backend URL')}
      <ApiKey url={text('url')} />
      {backend === 'comfyui' && <>
        <div className="row"><label htmlFor={helpId('workflow-field')}>Workflow</label>
          <select id={helpId('workflow-field')} aria-describedby={helpId('workflow')} value={text('workflow')} onChange={(e) => setParam(node.id, 'workflow', e.target.value)}>
            <option value="zimage">Built-in - Z-Image Turbo FP8</option>
            <option value="custom">Custom{text('workflow_name') ? ` - ${text('workflow_name')}` : ' (API format)'}</option>
          </select>
          {help('workflow', 'Choose the built-in ComfyUI workflow or provide your own API-format workflow.')}
        </div>
        {text('workflow') === 'custom' && <>
          <p className="mut">Use a ComfyUI workflow saved with Workflow &gt; Export (API). Write {'{{prompt}}'}, {'{{width}}'}, {'{{height}}'}, {'{{seed}}'} or {'{{steps}}'} where Studio should insert values; without placeholders, the prompt, seed, steps and size are set on the sampler and empty-latent nodes. The image is read from its SaveImage node.</p>
          <div className="node-actions">
            <label className="btn">Import workflow file…
              <input type="file" aria-label="Import workflow file" accept=".json,application/json" hidden onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void importWorkflow(file)
              }} />
            </label>
            <button type="button" onClick={() => void loadWorkflows()}>List workflows on server</button>
          </div>
          {workflows?.url === text('url') && <div className="row"><label htmlFor={helpId('server-workflows-field')}>Server workflows</label>
            <select id={helpId('server-workflows-field')} aria-describedby={helpId('server-workflows')} value="" onChange={(e) => e.target.value && void pickWorkflow(e.target.value)}>
              <option value="">Choose a workflow…</option>
              {workflows.names.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <small className="help" id={helpId('server-workflows')}>Load a workflow already saved on the configured ComfyUI server.</small>
          </div>}
          <div className="row"><label htmlFor={helpId('workflow_json-field')}>Workflow JSON</label>
            <textarea id={helpId('workflow_json-field')} aria-describedby={helpId('workflow_json')} rows={6} spellCheck={false} value={text('workflow_json')}
              onChange={(e) => { setParam(node.id, 'workflow_json', e.target.value); setParam(node.id, 'workflow_name', '') }} />
            {help('workflow_json', 'Paste a ComfyUI workflow saved in API format.')}
          </div>
        </>}
      </>}
      {backend === 'unsloth' && <>
        {field('model', 'Image model', unslothId)}
        <datalist id={unslothId}>{namesFor('image').map((m) => <option key={m} value={m} />)}</datalist>
        <button type="button" onClick={() => void loadNames('image')}>List models on server</button>
        {namesFor('image').length > 0 && <p className="mut">{namesFor('image').length} models available. Choose one above or enter its ID.</p>}
      </>}
      {listing && <p className="mut">Loading {listing}…</p>}
      {listError && <p className="err" role="alert">{listError}</p>}
      {backend === 'openrouter' && <>
        <p className="mut">OpenRouter routes prompts to online providers and may charge for generation. Check model availability and pricing before generating.</p>
        <div className="row"><label htmlFor={helpId('openrouter_model-field')}>Image model</label>
          <input id={helpId('openrouter_model-field')} list={modelsId} aria-describedby={helpId('openrouter_model')} value={text('openrouter_model')} onChange={(e) => changeModel(e.target.value)} spellCheck={false} />
          {help('openrouter_model', 'Choose an OpenRouter image model.')}
        </div>
        <datalist id={modelsId}>{models.map((m) => <option key={m.id} value={m.id}>{m.name}{m.requiresReference ? ' (requires reference image)' : ''}</option>)}</datalist>
        <button type="button" onClick={() => void loadModels()}>Load available image models</button>
        {loadingModels && <p className="mut">Loading image models…</p>}
        {models.length > 0 && <p className="mut">{models.length} image models available. Choose one above or enter its ID.</p>}
        {modelError && <p className="err" role="alert">{modelError}</p>}
        {selectedModel?.requiresReference && <p className="err">This model requires a reference image; OpenRouter image editing is not supported here yet. Choose a text-to-image model or import its result.</p>}
        {selectedModel && choice('openrouter_aspect_ratio', 'Aspect ratio', selectedModel.aspectRatios)}
        {selectedModel && choice('openrouter_resolution', 'Resolution', selectedModel.resolutions)}
        {selectedModel && choice('openrouter_quality', 'Quality', selectedModel.qualities)}
        <p className="mut">Parameters vary by model and provider. Unspecified settings use the provider defaults.</p>
      </>}
      <div className="row"><label htmlFor={helpId('prompt-field')}>Image prompt</label><textarea id={helpId('prompt-field')} aria-describedby={helpId('prompt')} rows={5} value={text('prompt')} onChange={(e) => setParam(node.id, 'prompt', e.target.value)} />{help('prompt', 'Describe the image to generate.')}</div>
      {backend !== 'openrouter' && <div className="ai-image-numbers">
        {['width', 'height', 'steps', 'seed'].map((name) => {
          const def = aiImageType.params.find((d) => d.name === name)!
          return <div className="row" key={name}><label htmlFor={helpId(`${name}-field`)}>{def.label}</label>
            <input id={helpId(`${name}-field`)} type="number" aria-describedby={helpId(name)} min={def.min} max={def.max} step={def.step ?? 1} value={text(name)}
              onChange={(e) => setParam(node.id, name, e.target.value === '' ? '' : Number(e.target.value))} />
            {help(name, `Set the generated image ${def.label.toLowerCase()}.`)}
          </div>
        })}
      </div>}
      <button className="primary" disabled={!text('prompt').trim() || (backend === 'openrouter' && !!selectedModel?.requiresReference)} onClick={() => void generateNodeImage(node)}>Generate image</button>
    </fieldset>
    <fieldset disabled={busy}>
      <legend>Use an image made elsewhere</legend>
      <p className="mut">Import a PNG, JPEG, WebP, BMP or SVG from any image service, including one without an API.</p>
      <label className="btn">Import image…
        <input type="file" aria-label="Import image" accept=".png,.jpg,.jpeg,.webp,.bmp,.svg" hidden onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void importNodeImage(node, file)
        }} />
      </label>
      {!!p.image_id && <SourceActions id={node.id} imageId={String(p.image_id)} downloadOnly />}
    </fieldset>
    {busy && <button onClick={() => cancelAiJob(node.id)}>Cancel AI request</button>}
    <p role="status" aria-live="polite">{job?.message}</p>
    {job?.error && <p className="err" role="alert">{job.error}</p>}
    {p.generated_seed !== undefined && <p className="mut">Last image seed: {String(p.generated_seed)}{p.generated_prompt !== p.prompt ? ' (prompt has changed since generation)' : ''}</p>}
    <fieldset disabled={busy}>
      <legend>Prompt chat</legend>
      <p className="mut">Describe the image, then ask for changes. Chat writes a new complete prompt; review it above and click Generate image. It does not send the previous image or preserve its pixels.</p>
      <details><summary>Chat backend settings</summary>
        {field('chat_url', 'Chat backend URL')}
        {field('chat_model', 'Chat model', chatModelsId)}
        <datalist id={chatModelsId}>{namesFor('chat').map((m) => <option key={m} value={m} />)}</datalist>
        <ApiKey url={text('chat_url')} />
        <button type="button" onClick={() => void loadNames('chat')}>List chat models on server</button>
      </details>
      {historyError && <p className="err" role="alert">{historyError}</p>}
      {!!history?.length && <ol className="ai-chat-history" aria-label="Prompt conversation">
        {history.map((m, i) => <li key={i}><strong>{m.role === 'user' ? 'You' : 'Image prompt'}</strong><p>{m.content}</p></li>)}
      </ol>}
      <div className="row"><label htmlFor={helpId('chat-change-field')}>Describe an image or change</label><textarea id={helpId('chat-change-field')} aria-describedby={helpId('chat-change')} rows={3} value={change} onChange={(e) => setChange(e.target.value)} /><small className="help" id={helpId('chat-change')}>Tell the chat service how to revise the prompt. It does not generate or edit image pixels.</small></div>
      <div className="node-actions">
        <button disabled={!change.trim() || !!historyError} onClick={() => void refineNodePrompt(node, change)}>Refine prompt</button>
        <button disabled={!p.messages} onClick={() => { checkpoint(); setParam(node.id, 'messages', undefined); checkpoint() }}>Clear conversation</button>
      </div>
    </fieldset>
  </div>
}
