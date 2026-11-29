import type { PreviewTarget } from '../../../src/shared/route-preview'

/** Transient UI-only state. A renewable lease clears previews if their source window disappears. */
export class RoutePreview {
  target?: PreviewTarget
  private channel: BroadcastChannel
  private active?: { id: string; expires: number }
  private held?: { id: string; target: PreviewTarget }
  private timer: ReturnType<typeof setInterval>
  constructor(
    workspace: string,
    private changed: () => void
  ) {
    this.channel = new BroadcastChannel(`atc-route-preview:${workspace}`)
    this.channel.onmessage = ({ data }) => {
      if (!data || typeof data.id !== 'string') return
      if (data.type === 'end') {
        if (this.active?.id === data.id) {
          this.active = undefined
          this.target = undefined
          this.changed()
        }
      } else if (
        data.type === 'hold' &&
        data.target &&
        (typeof data.target.planeId === 'string' ||
          typeof data.target.flightId === 'string')
      ) {
        this.active = { id: data.id, expires: Date.now() + 1500 }
        this.target = data.target
        this.changed()
      }
    }
    this.timer = setInterval(() => {
      if (this.held) this.publish()
      if (this.active && this.active.expires < Date.now()) {
        this.active = undefined
        this.target = undefined
        this.changed()
      }
    }, 500)
    window.addEventListener('pointerup', this.end, true)
    window.addEventListener('pointercancel', this.end, true)
    window.addEventListener('blur', this.end)
    document.addEventListener('visibilitychange', this.visibility)
  }
  start = (target: PreviewTarget) => {
    this.end()
    this.held = { id: crypto.randomUUID(), target }
    this.publish()
  }
  private publish() {
    if (!this.held) return
    this.active = { id: this.held.id, expires: Date.now() + 1500 }
    this.target = this.held.target
    this.channel.postMessage({ type: 'hold', ...this.held })
    this.changed()
  }
  end = () => {
    if (!this.held) return
    const id = this.held.id
    this.held = undefined
    this.channel.postMessage({ type: 'end', id })
    if (this.active?.id === id) {
      this.active = undefined
      this.target = undefined
      this.changed()
    }
  }
  private visibility = () => {
    if (document.hidden) this.end()
  }
  dispose() {
    this.end()
    clearInterval(this.timer)
    this.channel.close()
    window.removeEventListener('pointerup', this.end, true)
    window.removeEventListener('pointercancel', this.end, true)
    window.removeEventListener('blur', this.end)
    document.removeEventListener('visibilitychange', this.visibility)
  }
}
