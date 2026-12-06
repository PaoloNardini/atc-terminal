import { Container, Graphics } from 'pixi.js'
import type { RunwaySnapshot } from '../../../src/shared/protocol'
import { LatLon } from '../../../src/helpers/latlon'
import { color, project, ViewParameters } from './view'

export class RunwayGraphic extends Container {
  private lastZoom?: number
  stripSegment?: {
    from: { x: number; y: number }
    to: { x: number; y: number }
  }
  centerlineSegment?: {
    from: { x: number; y: number }
    to: { x: number; y: number }
  }
  readonly strip = new Graphics()
  readonly centerline = new Graphics()
  constructor(
    readonly runway: RunwaySnapshot,
    view: ViewParameters
  ) {
    super()
    this.eventMode = 'none'
    this.addChild(this.strip, this.centerline)
    const start = runway.coordinate1,
      end = runway.coordinate2
    if (!start) return
    const p = project(start.latitude, start.longitude, view)
    this.position.set(p.x, p.y)
    const line = this.strip
    if (end) {
      const middle = new LatLon(start.latitude, start.longitude).midpointTo(
        new LatLon(end.latitude, end.longitude)
      )
      const q = project(middle.lat, middle.lon, view)
      this.stripSegment = { from: p, to: q }
      // Legacy radar draws one half from each reciprocal threshold.
      line
        .moveTo(0, 0)
        .lineTo(q.x - p.x, q.y - p.y)
        .stroke({ width: 2, color: color.runway, alpha: 0.5 })
    }
    const centerline = this.centerline
    const extension = new LatLon(
      start.latitude,
      start.longitude
    ).destinationPoint(18520, ((runway.heading?.degrees ?? 0) + 180) % 360)
    const q = project(extension.lat, extension.lon, view),
      dx = q.x - p.x,
      dy = q.y - p.y,
      length = Math.hypot(dx, dy)
    this.centerlineSegment = { from: p, to: q }
    for (let d = 0; d < length; d += 10)
      centerline
        .moveTo((dx * d) / length, (dy * d) / length)
        .lineTo(
          (dx * Math.min(d + 5, length)) / length,
          (dy * Math.min(d + 5, length)) / length
        )
    centerline.stroke({ width: 1, color: color.landing, alpha: 0.5 })
  }
  layout(zoom: number) {
    if (this.lastZoom === zoom) return
    this.lastZoom = zoom
    this.strip.clear()
    if (this.stripSegment) {
      const { from, to } = this.stripSegment
      this.strip
        .moveTo(0, 0)
        .lineTo(to.x - from.x, to.y - from.y)
        .stroke({ width: 2 / zoom, color: color.runway, alpha: 0.5 })
    }
    this.centerline.clear()
    if (!this.centerlineSegment) return
    const { from, to } = this.centerlineSegment
    const dx = to.x - from.x,
      dy = to.y - from.y,
      length = Math.hypot(dx, dy)
    for (let d = 0; d < length; d += 10 / zoom) {
      const end = Math.min(d + 5 / zoom, length)
      this.centerline
        .moveTo((dx * d) / length, (dy * d) / length)
        .lineTo((dx * end) / length, (dy * end) / length)
    }
    this.centerline.stroke({
      width: 1 / zoom,
      color: color.landing,
      alpha: 0.5,
    })
  }
}
