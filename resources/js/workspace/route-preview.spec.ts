import { RoutePreview } from './route-preview'
it('keeps pinned previews across release/blur, toggles them off across windows, and clears held previews', () => {
  jest.useFakeTimers()
  const previousWindow = globalThis.window,
    previousDocument = globalThis.document,
    previousChannel = globalThis.BroadcastChannel
  const peers: FakeChannel[] = []
  class FakeChannel {
    onmessage?: (message: { data: unknown }) => void
    constructor(readonly name: string) {
      peers.push(this)
    }
    postMessage(data: unknown) {
      for (const peer of peers)
        if (peer !== this && peer.name === this.name) peer.onmessage?.({ data })
    }
    close() {
      peers.splice(peers.indexOf(this), 1)
    }
  }
  Object.assign(globalThis, {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { hidden: false }),
    BroadcastChannel: FakeChannel,
  })
  const first = new RoutePreview('test', () => {}),
    second = new RoutePreview('test', () => {})
  try {
    first.select({ planeId: 'plane', flightId: 'flight' })
    expect(second.selection?.planeId).toBe('plane')
    first.start({ planeId: 'plane', flightId: 'flight' }, true)
    window.dispatchEvent(new Event('pointerup'))
    window.dispatchEvent(new Event('blur'))
    jest.advanceTimersByTime(3000)
    expect(second.target?.planeId).toBe('plane')
    second.start({ flightId: 'flight' })
    expect(first.target).toBeUndefined()
    expect(second.target).toBeUndefined()
    jest.advanceTimersByTime(1000)
    expect(first.target).toBeUndefined()
    const picked = jest.fn()
    first.onWaypointChoose = picked
    first.requestWaypoint('input', 'plane/TO ')
    expect(second.waypointRequest?.inputId).toBe('input')
    second.chooseWaypoint('FIX')
    expect(picked).toHaveBeenCalledWith('input', 'FIX')
    expect(first.waypointRequest).toBeUndefined()
    first.start({ planeId: 'other' })
    window.dispatchEvent(new Event('pointerup'))
    expect(second.target).toBeUndefined()
  } finally {
    first.dispose()
    second.dispose()
    Object.assign(globalThis, {
      window: previousWindow,
      document: previousDocument,
      BroadcastChannel: previousChannel,
    })
    jest.useRealTimers()
  }
})
