import { performance } from 'perf_hooks'
import type { Coordinator } from '../../application/Coordinator'

/** Monotonic sampling and one pending pulse prevent queued intervals replaying stale deltas. */
export class Scheduler {
  private previous: number
  private pending?: Promise<unknown>
  constructor(
    private readonly coordinator: Coordinator,
    private readonly tick: (
      seconds: number,
      advanceRoutes: boolean
    ) => Promise<unknown>,
    private readonly now: () => number = () => performance.now(),
    private readonly generation: () => number = () => 0
  ) {
    this.previous = now()
  }
  pulse(): Promise<unknown> {
    if (this.pending) return this.pending
    const generation = this.generation()
    this.pending = this.coordinator
      .run(async () => {
        if (generation !== this.generation()) return
        return this.settle(true)
      })
      .finally(() => {
        this.pending = undefined
      })
    return this.pending
  }
  /** Called inside the coordinator before a command, to charge elapsed time at the old rate. */
  settle(advanceRoutes = false): Promise<unknown> {
    const sample = this.now()
    if (!Number.isFinite(sample))
      throw new Error('Monotonic clock returned a non-finite value')
    const now = Math.max(sample, this.previous)
    const elapsed = Math.max(0, (now - this.previous) / 1000)
    this.previous = now
    return this.tick(elapsed, advanceRoutes)
  }
  rebase() {
    this.previous = this.now()
  }
}
