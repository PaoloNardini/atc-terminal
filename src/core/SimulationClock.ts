/** Deterministic millisecond clock shared by aircraft actors and legacy callbacks. */
export class SimulationClock {
  private nowMs = 0
  private sequence = 0
  private timers = new Map<number, { due: number; callback: () => void }>()

  get now() {
    return this.nowMs
  }
  get nextDue() {
    return Math.min(...[...this.timers.values()].map((timer) => timer.due))
  }
  get pendingCount() {
    return this.timers.size
  }
  setTimeout(callback: () => void, delay: number): number {
    if (!Number.isFinite(delay)) throw new Error('Timer delay must be finite')
    const id = ++this.sequence
    this.timers.set(id, { due: this.nowMs + Math.max(0, delay), callback })
    return id
  }
  clearTimeout(id: number) {
    this.timers.delete(id)
  }
  advance(milliseconds: number) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0)
      throw new Error('Elapsed time must be finite and nonnegative')
    const target = this.nowMs + milliseconds
    if (!Number.isFinite(target)) throw new Error('Simulation time overflow')
    let callbacks = 0
    while (true) {
      const next = [...this.timers.entries()]
        .filter(([, timer]) => timer.due <= target)
        .sort(([a, x], [b, y]) => x.due - y.due || a - b)[0]
      if (!next) break
      if (++callbacks > 10000)
        throw new Error('Simulation timer callback limit exceeded')
      const [id, timer] = next
      this.nowMs = timer.due
      this.timers.delete(id)
      timer.callback()
    }
    this.nowMs = target
  }
  reset() {
    this.timers.clear()
    this.nowMs = 0
    this.sequence = 0
  }
}
export const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state += 0x6d2b79f5
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}
