import { useEffect, useState } from 'react'
import { api, type ImageInfo } from './api'
import { Field } from './ParamForm'
import { useStudio } from './store'

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`)

/** What the picture loaded in an Image node is, and how the pipeline will read it. */
export default function ImageInfoPanel({ nodeId, imageId, resolution, percent }: { nodeId: string; imageId: string; resolution: number; percent: number }) {
  const setParam = useStudio((s) => s.setParam)
  const showHelp = useStudio((s) => s.showHelp)
  const [original, setOriginal] = useState<ImageInfo | null>(null)
  const [info, setInfo] = useState<ImageInfo | null>(null)
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    setOriginal(null)
    setInfo(null)
    setName('')
    setErr('')
    api.storedImage(imageId).then((s) => live && setName(s?.name ?? ''), (e) => live && setErr(String(e instanceof Error ? e.message : e)))
    api.imageInfo(imageId, 20).then(
      (i) => live && setOriginal(i),
      (e) => live && setErr(String(e instanceof Error ? e.message : e)),
    )
    return () => { live = false }
  }, [imageId])
  const longest = original ? Math.max(original.width, original.height) : 0
  const workingResolution = percent > 0 ? Math.max(1, Math.round(longest * percent / 100)) : resolution
  useEffect(() => {
    if (!original) return
    let live = true
    setInfo(null)
    api.imageInfo(imageId, workingResolution).then(
      (i) => live && setInfo(i),
      (e) => live && setErr(String(e instanceof Error ? e.message : e)),
    )
    return () => { live = false }
  }, [imageId, original, workingResolution])
  if (err) return <p className="mut">{err}</p>
  if (!original) return null
  const shownPercent = percent > 0 ? percent : Math.max(1, Math.min(100, Math.round(resolution / longest * 100)))
  const data = info ?? original
  const rows: [string, string][] = [
    ...(name ? ([['File', name]] as [string, string][]) : []),
    ['Format', data.format],
    ['File size', size(data.bytes)],
    ['Size', `${data.width} × ${data.height} px (${data.megapixels} MP)`],
    ['Aspect', String(data.aspect)],
    ...(data.colour_model ? ([['Colour', data.colour_model]] as [string, string][]) : []),
    ...(data.dpi ? ([['Resolution', `${data.dpi[0]} × ${data.dpi[1]} dpi`], ['Print size', `${data.print_size_mm![0]} × ${data.print_size_mm![1]} mm`]] as [string, string][]) : []),
    ...(data.svg_width || data.svg_height ? ([['SVG size', `${data.svg_width ?? '–'} × ${data.svg_height ?? '–'}`]] as [string, string][]) : []),
    ...(data.svg_viewbox ? ([['SVG viewBox', data.svg_viewbox]] as [string, string][]) : []),
    ...(data.svg_title ? ([['SVG title', data.svg_title]] as [string, string][]) : []),
    ['Working resolution', percent > 0 ? `${percent}%` : `${resolution} px (legacy)`],
    ['Working size', info ? `${info.working[0]} × ${info.working[1]} px` : 'Updating…'],
    ...(info ? [
      ['Brightness', `mean ${info.mean_brightness}, range ${info.brightness_range[0]}–${info.brightness_range[1]}`],
      ['Auto threshold', `${info.otsu_threshold} (${info.dark_percent}% would be paint)`],
      ['Colours', info.colours > 4096 ? 'more than 4096' : String(info.colours)],
    ] as [string, string][] : []),
  ]
  return (
    <section className={`imageinfo${showHelp ? ' show-help' : ''}`} aria-label="Image properties">
      <h4>Image properties</h4>
      <Field p={{ name: 'resolution_percent', label: 'Working resolution (%)', kind: 'int', default: 100, min: 1, max: 100, step: 1 }}
        value={shownPercent} onChange={(v) => setParam(nodeId, 'resolution_percent', v)} nodeType="source" />
      {percent <= 0 && <p className="mut">This project uses a legacy pixel setting. <button onClick={() => setParam(nodeId, 'resolution_percent', 100)}>Use full resolution</button></p>}
      <dl>{rows.map(([k, v]) => (<div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>))}</dl>
    </section>
  )
}
