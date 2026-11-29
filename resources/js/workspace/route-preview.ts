import type { PreviewTarget } from '../../../src/shared/route-preview'

/** Transient UI-only state. Held previews expire; pinned previews require explicit clearing. */
export class RoutePreview {
  target?: PreviewTarget
  selection?: PreviewTarget
  waypointRequest?: { id: string; inputId: string; key: string }
  onWaypointChoose: (inputId: string, name: string) => void = () => undefined
  private channel: BroadcastChannel
  private active?: { id: string; expires: number; pinned?: boolean }
  private held?: { id: string; target: PreviewTarget; pinned?: boolean }
  private timer: ReturnType<typeof setInterval>
  constructor(
    workspace: string,
    private changed: () => void
  ) {
    this.channel = new BroadcastChannel(`atc-route-preview:${workspace}`)
    this.channel.onmessage = ({ data }) => {
      if (!data || typeof data.id !== 'string') return
      if (
        data.type === 'waypoint-request' &&
        typeof data.inputId === 'string' &&
        typeof data.key === 'string'
      ) {
        this.waypointRequest = {
          id: data.id,
          inputId: data.inputId,
          key: data.key,
        }
        this.changed()
        return
      }
      if (data.type === 'waypoint-cancel') {
        if (this.waypointRequest?.id === data.requestId) {
          this.waypointRequest = undefined
          this.changed()
        }
        return
      }
      if (data.type === 'waypoint-choice') {
        this.acceptWaypoint(data)
        return
      }
      if (data.type === 'selection-request') {
        if (this.waypointRequest)
          this.channel.postMessage({
            type: 'waypoint-request',
            ...this.waypointRequest,
          })
        if (this.selection)
          this.channel.postMessage({
            type: 'selection',
            id: crypto.randomUUID(),
            target: this.selection,
          })
        return
      }
      if (data.type === 'selection') {
        if (
          data.target &&
          (typeof data.target.planeId === 'string' ||
            typeof data.target.flightId === 'string')
        ) {
          this.selection = data.target
          this.changed()
        }
        return
      }
      if (data.type === 'end') {
        if (this.held?.id === data.id) this.held = undefined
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
        this.active = {
          id: data.id,
          expires: data.pinned ? Infinity : Date.now() + 1500,
          pinned: data.pinned === true,
        }
        this.target = data.target
        this.changed()
      }
    }
    this.channel.postMessage({
      type: 'selection-request',
      id: crypto.randomUUID(),
    })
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
    window.addEventListener('keydown', this.escape)
    document.addEventListener('visibilitychange', this.visibility)
  }
  requestWaypoint(inputId: string, key: string) {
    if (
      this.waypointRequest?.inputId === inputId &&
      this.waypointRequest.key === key
    )
      return
    this.waypointRequest = { id: crypto.randomUUID(), inputId, key }
    this.channel.postMessage({
      type: 'waypoint-request',
      ...this.waypointRequest,
    })
    this.changed()
  }
  cancelWaypoint(inputId: string) {
    if (this.waypointRequest?.inputId !== inputId) return
    this.channel.postMessage({
      type: 'waypoint-cancel',
      id: crypto.randomUUID(),
      requestId: this.waypointRequest.id,
    })
    this.waypointRequest = undefined
    this.changed()
  }
  chooseWaypoint(name: string) {
    if (!this.waypointRequest || !/^[A-Z0-9]{1,10}$/.test(name)) return
    const data = {
      type: 'waypoint-choice',
      id: crypto.randomUUID(),
      requestId: this.waypointRequest.id,
      inputId: this.waypointRequest.inputId,
      name,
    }
    this.channel.postMessage(data)
    this.acceptWaypoint(data)
  }
  private acceptWaypoint(data: {
    requestId?: unknown
    inputId?: unknown
    name?: unknown
  }) {
    const request = this.waypointRequest
    if (
      !request ||
      data.requestId !== request.id ||
      typeof data.name !== 'string' ||
      data.inputId !== request.inputId ||
      !/^[A-Z0-9]{1,10}$/.test(data.name)
    )
      return
    this.waypointRequest = undefined
    this.changed()
    this.onWaypointChoose(request.inputId, data.name)
  }
  select = (target: PreviewTarget) => {
    this.selection = target
    this.channel.postMessage({
      type: 'selection',
      id: crypto.randomUUID(),
      target,
    })
    this.changed()
  }
  start = (target: PreviewTarget, pinned = false) => {
    this.select(target)
    const same =
      this.active?.pinned &&
      ((target.planeId && target.planeId === this.target?.planeId) ||
        (target.flightId && target.flightId === this.target?.flightId))
    this.clear()
    if (same) return
    this.held = { id: crypto.randomUUID(), target, pinned }
    this.publish()
  }
  private publish() {
    if (!this.held) return
    this.active = {
      id: this.held.id,
      expires: this.held.pinned ? Infinity : Date.now() + 1500,
      pinned: this.held.pinned,
    }
    this.target = this.held.target
    this.channel.postMessage({ type: 'hold', ...this.held })
    this.changed()
  }
  end = () => {
    if (!this.held || this.held.pinned) return
    this.clear()
  }
  private clear() {
    const id = this.active?.id ?? this.held?.id
    this.held = undefined
    this.active = undefined
    this.target = undefined
    if (id) this.channel.postMessage({ type: 'end', id })
    this.changed()
  }
  private escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.waypointRequest)
      this.cancelWaypoint(this.waypointRequest.inputId)
  }
  private visibility = () => {
    if (document.hidden) this.end()
  }
  dispose() {
    if (this.held) this.clear()
    clearInterval(this.timer)
    this.channel.close()
    window.removeEventListener('pointerup', this.end, true)
    window.removeEventListener('pointercancel', this.end, true)
    window.removeEventListener('blur', this.end)
    window.removeEventListener('keydown', this.escape)
    document.removeEventListener('visibilitychange', this.visibility)
  }
}
