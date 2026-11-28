/** One in-process mutation/read order, including asynchronous scenario installation. */
export class Coordinator {
  private pending: Promise<unknown> = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.pending.then(work)
    this.pending = next.catch(() => undefined)
    return next
  }
  drain() {
    return this.pending
  }
}
