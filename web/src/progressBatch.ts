const INTERVAL_MS = 50
const MAX_LOGS = 128

// Keep scope labels (including tile numbers) intact; numeric counters in the leaf
// identify updates within the same phase, not a new phase.
function phaseOf(label: string): string {
  const at = label.lastIndexOf(': ')
  const leaf = at < 0 ? 0 : at + 2
  return label.slice(0, leaf) + label.slice(leaf).replace(/\d+/g, '#')
}

export class ProgressBatch<T> {
  private phase = ''
  private lastSent = -Infinity
  private pending: { label: string; fraction: number; logs: T[] } | undefined

  constructor(private send: (label: string, fraction: number, logs: T[]) => void) {}

  push(label: string, fraction: number, log: T, now: number) {
    const phase = phaseOf(label)
    if (phase !== this.phase) {
      this.flush(now)
      this.phase = phase
      this.pending = { label, fraction, logs: [log] }
      this.flush(now)
      return
    }
    if (!this.pending) this.pending = { label, fraction, logs: [] }
    this.pending.label = label
    this.pending.fraction = fraction
    this.pending.logs.push(log)
    if (now - this.lastSent >= INTERVAL_MS || this.pending.logs.length >= MAX_LOGS) this.flush(now)
  }

  flush(now: number) {
    if (!this.pending) return
    const { label, fraction, logs } = this.pending
    this.pending = undefined
    this.lastSent = now
    this.send(label, fraction, logs)
  }
}
