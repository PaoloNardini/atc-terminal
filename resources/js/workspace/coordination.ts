import { defaultLayout, readLayout, reduceLayout, type Action } from './model'

/** Browser locks fence actual rendering and guarantee one persistent layout writer. No simulation data is relayed. */
export class WorkspaceStore {
  readonly windowId = crypto.randomUUID()
  readonly channel: BroadcastChannel
  layout = defaultLayout()
  readonly peers = new Map<string, { token: string; seen: number }>()
  private leader = false
  private disposed = false
  private releaseWriter?: () => void
  private releaseWindow?: () => void
  private writerAttempt = false
  private timer?: ReturnType<typeof setInterval>
  private pending = new Map<
    string,
    {
      resolve: () => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  onChange: () => void = () => undefined
  onMessage: (message: Record<string, unknown>) => void = () => undefined
  constructor(
    readonly workspace: string,
    readonly token: string,
    private notice: (text: string) => void
  ) {
    this.channel = new BroadcastChannel(`atc-workspace:${workspace}`)
    try {
      const saved = localStorage.getItem(this.key)
      if (saved) this.layout = readLayout(JSON.parse(saved))
    } catch {
      notice('Saved layout was invalid. A default workspace has been restored.')
    }
    this.channel.onmessage = (event) => this.receive(event.data)
  }
  get key() {
    return `atc-workspace:${this.workspace}:v1`
  }
  savePreference() {
    localStorage.setItem(
      `${this.key}:saved`,
      JSON.stringify(readLayout(this.layout))
    )
  }
  async restorePreference() {
    const saved = localStorage.getItem(`${this.key}:saved`)
    if (saved)
      await this.act({ type: 'restore', layout: readLayout(JSON.parse(saved)) })
  }
  get isWriter() {
    return this.leader
  }
  async start(): Promise<boolean> {
    if (!navigator.locks)
      throw Error(
        'Workspace requires HTTPS or localhost and a browser with Web Locks support.'
      )
    const owned = await this.acquire(`window:${this.token}`, (release) => {
      this.releaseWindow = release
    })
    if (!owned) return false
    if (this.token === 'main') {
      const locks = await navigator.locks.query()
      const otherWindow = locks.held?.some(
        (lock) =>
          lock.name?.startsWith(`atc:${this.workspace}:window:`) &&
          lock.name !== `atc:${this.workspace}:window:main`
      )
      if (!otherWindow) {
        try {
          const saved = localStorage.getItem(`${this.key}:saved`)
          if (saved) {
            const preference = readLayout(JSON.parse(saved))
            this.layout = {
              ...preference,
              epoch: this.layout.epoch + 1,
              revision: this.layout.revision + 1,
            }
            localStorage.setItem(this.key, JSON.stringify(this.layout))
          }
        } catch {
          this.notice(
            'Saved preference was invalid or unavailable; current layout retained.'
          )
        }
      }
    }
    this.heartbeat()
    this.timer = setInterval(() => this.heartbeat(), 2000)
    this.post({ type: 'hello' })
    void this.elect()
    return true
  }
  private acquire(
    name: string,
    held: (release: () => void) => void
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      void navigator.locks
        .request(
          `atc:${this.workspace}:${name}`,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) {
              resolve(false)
              return
            }
            await new Promise<void>((release) => {
              if (this.disposed) {
                release()
                resolve(false)
                return
              }
              held(release)
              resolve(true)
            })
          }
        )
        .catch(reject)
    })
  }
  acquirePanel(id: string, held: (release: () => void) => void) {
    return this.acquire(`panel:${id}`, held)
  }
  post(body: Record<string, unknown>) {
    if (!this.disposed)
      this.channel.postMessage({
        epoch: this.layout.epoch,
        ...body,
        sender: this.windowId,
        token: this.token,
      })
  }
  private heartbeat() {
    this.post({ type: 'heartbeat' })
    for (const [id, p] of this.peers)
      if (Date.now() - p.seen > 10000) this.peers.delete(id)
    void this.elect()
    this.onChange()
  }
  private async elect() {
    if (this.disposed || this.leader || this.writerAttempt) return
    this.writerAttempt = true
    await this.acquire('writer', (release) => {
      this.releaseWriter = release
      if (this.disposed) {
        release()
        return
      }
      // Previous writer saved before broadcasting, so a takeover reads its latest committed revision.
      try {
        const saved = localStorage.getItem(this.key)
        if (saved) this.layout = readLayout(JSON.parse(saved))
      } catch {
        this.notice(
          'Layout storage could not be read; using the current workspace.'
        )
      }
      this.leader = true
      this.post({ type: 'layout', layout: this.layout })
      this.onChange()
    }).catch((error) => this.notice(String(error)))
    this.writerAttempt = false
  }
  private receive(message: unknown) {
    if (!message || typeof message !== 'object') return
    const m = message as Record<string, unknown>
    if (
      typeof m.sender !== 'string' ||
      typeof m.token !== 'string' ||
      m.sender === this.windowId
    )
      return
    this.peers.set(m.sender, { token: m.token, seen: Date.now() })
    if (m.type === 'hello' && this.leader)
      this.post({ type: 'layout', layout: this.layout })
    else if (m.type === 'layout') {
      try {
        const incoming = readLayout(m.layout)
        if (incoming.revision >= this.layout.revision) {
          this.layout = incoming
          this.onChange()
        }
      } catch {
        this.notice('An invalid workspace update was ignored.')
      }
    } else if (m.type === 'action' && this.leader) {
      try {
        this.commit(m.action as Action, m.token, Number(m.epoch))
        this.post({ type: 'ack', request: m.request })
      } catch (error) {
        this.post({ type: 'ack', request: m.request, error: String(error) })
      }
    } else if (m.type === 'ack' && typeof m.request === 'string') {
      const request = this.pending.get(m.request)
      if (request) {
        clearTimeout(request.timer)
        this.pending.delete(m.request)
        m.error ? request.reject(Error(String(m.error))) : request.resolve()
      }
    } else if (m.type === 'bye') this.peers.delete(m.sender)
    this.onMessage(m)
  }
  private commit(
    action: Action,
    origin = this.token,
    epoch = this.layout.epoch
  ) {
    if (epoch !== this.layout.epoch)
      throw Error('Workspace layout changed; stale update ignored.')
    if (action.type === 'settings' || action.type === 'hide') {
      const panel = this.layout.panels.find((p) => p.id === action.id)
      if (panel?.location !== origin)
        throw Error('Panel moved to another window; stale update ignored.')
    }
    if (action.type === 'dock' && action.location !== origin)
      throw Error('Cannot save another window’s dock arrangement')
    const next = reduceLayout(this.layout, action)
    try {
      localStorage.setItem(this.key, JSON.stringify(next))
    } catch {
      this.notice(
        'Layout could not be saved. Free browser storage to persist this workspace.'
      )
    }
    this.layout = next
    this.post({ type: 'layout', layout: next })
    this.onChange()
  }
  async act(action: Action): Promise<void> {
    if (this.disposed) throw Error('Workspace is closed')
    const epoch = this.layout.epoch
    if (this.leader) {
      this.commit(action, this.token, epoch)
      return
    }
    await this.elect()
    if (this.leader) {
      this.commit(action, this.token, epoch)
      return
    }
    const request = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request)
        reject(
          Error(
            'Layout result unavailable. Check the panel list, then wait for owner takeover before retrying if needed.'
          )
        )
      }, 6000)
      this.pending.set(request, { resolve, reject, timer })
      this.post({ type: 'action', request, action, epoch })
    })
  }
  // pagehide cannot await an RPC. Queue the last local edits before releasing leases.
  finish(action: Action) {
    if (this.disposed) return
    if (this.leader) {
      try {
        this.commit(action)
      } catch {
        /* the window is closing */
      }
    } else this.post({ type: 'action', request: crypto.randomUUID(), action })
  }
  dispose() {
    if (this.disposed) return
    this.post({ type: 'bye' })
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.releaseWriter?.()
    this.releaseWindow?.()
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(Error('Workspace closed'))
    }
    this.pending.clear()
    this.channel.close()
  }
}
