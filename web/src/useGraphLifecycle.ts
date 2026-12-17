import { useEffect, useRef, type RefObject } from 'react'
import { runGraph, useStudio } from './store'

/** Debounces graph evaluation and keeps the fast first run / slider draft behavior. */
export default function useGraphLifecycle(
  signature: string,
  ready: boolean,
  sliding: RefObject<boolean>,
) {
  const first = useRef(true)
  const previousSignature = useRef(signature)
  const previousBench = useRef<string | null>(null)
  const deferred = useRef(false)
  const types = useStudio((state) => state.types)
  const bench = useStudio((state) => state.bench)

  useEffect(() => {
    if (!ready || !Object.keys(types).length) return
    const firstRun = first.current
    const graphChanged = firstRun || previousSignature.current !== signature
    const enteredPreview = !!bench && bench !== previousBench.current
    const previewRun = bench ? useStudio.getState().runs[bench] : undefined
    const openedNeedsRun = enteredPreview && (!previewRun || previewRun.state === 'pending' || previewRun.stale)
    const openedWhileBusy = enteredPreview && useStudio.getState().busy
    first.current = false
    previousSignature.current = signature
    previousBench.current = bench

    if (bench) {
      if (!graphChanged && !openedNeedsRun && !openedWhileBusy) return
      deferred.current = true
      if (openedWhileBusy || (!graphChanged && openedNeedsRun)) {
        void runGraph(sliding.current ?? false)
        return
      }
    } else if (!graphChanged && !deferred.current) {
      return
    } else {
      deferred.current = false
    }

    const wait = firstRun ? 0 : sliding.current ? 150 : 350
    const timer = window.setTimeout(() => runGraph(sliding.current ?? false), wait)
    return () => window.clearTimeout(timer)
  }, [ready, signature, sliding, types, bench])
}
