import { expect, test } from '@playwright/test'
import { api } from '../src/api'

test('frequent progress does not postpone hard cancellation of a running node', async () => {
  const saved = new Map(['window', 'Worker', 'indexedDB'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const now = Date.now
  let time = 1000
  const workers: FakeWorker[] = []
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    terminated = false
    runId = 0
    constructor() { workers.push(this) }
    postMessage(message: { id: number; op: string }) { if (message.op === 'run') this.runId = message.id }
    terminate() { this.terminated = true }
    progress() {
      this.onmessage?.(new MessageEvent('message', { data: {
        kind: 'progress', id: this.runId,
        step: { node: 'n', state: { state: 'running', progress: 0.5 }, n: 0, total: 1, log: [], artifacts: [] },
      } }))
    }
  }
  const request = <T,>(result: T) => {
    const r = { result, onsuccess: null as (() => void) | null }
    queueMicrotask(() => r.onsuccess?.())
    return r
  }
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __noSplit: true } })
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker })
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
      open: () => request({ transaction: () => ({ objectStore: () => ({ getAllKeys: () => request([]) }) }) }),
    } })
    Date.now = () => time
    const run = api.run({ nodes: [{ id: 'n', type: 'source', params: {} }], edges: [] }, undefined, () => {}).catch((e: Error) => e)
    await new Promise((resolve) => setTimeout(resolve, 0))
    workers[0].progress()
    time = 1250
    workers[0].progress()
    time = 1350
    workers[0].progress()
    api.cancel()
    expect(workers[0].terminated).toBe(true)
    expect(await run).toEqual(expect.objectContaining({ message: 'superseded' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    Date.now = now
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
