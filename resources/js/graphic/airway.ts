import { BitmapText, Container, Graphics } from 'pixi.js'
import type { ScenarioSnapshot } from '../../../src/shared/protocol'
import { project, ViewParameters } from './view'
import { clipLine, type Box } from './label-layout'

/** Geographic segments, with dash lengths and text sizes expressed in screen pixels. */
export class AirwayGraphic extends Container {
  private lastLayout = ''
  readonly line = new Graphics()
  private readonly segments: {
    from: { x: number; y: number }
    to: { x: number; y: number }
    label: BitmapText
  }[] = []
  constructor(
    readonly route: ScenarioSnapshot['atsRoutes'][number],
    view: ViewParameters,
    fontFamily: string
  ) {
    super()
    this.eventMode = 'none'
    this.addChild(this.line)
    for (let i = 1; i < route.legs.length; i++) {
      const a = route.legs[i - 1].coordinate,
        b = route.legs[i].coordinate
      if (!a || !b) continue
      const from = project(a.latitude, a.longitude, view),
        to = project(b.latitude, b.longitude, view)
      // Do not connect opposite sides of the projection's longitude seam.
      if (
        Math.abs(to.x - from.x) >
        180 *
          Math.max(0.01, Math.cos((view.latitudeCenter * Math.PI) / 180)) *
          1500
      )
        continue
      const label = new BitmapText({
        text: route.name,
        style: { fontFamily, fontSize: 10, fill: 0xffffff },
      })
      label.anchor.set(0.5, 1)
      label.position.set((from.x + to.x) / 2, (from.y + to.y) / 2)
      this.addChild(label)
      this.segments.push({ from, to, label })
    }
  }
  layout(zoom: number, labels: boolean, viewport: Box, fontSize: number) {
    const signature = `${zoom}/${labels}/${fontSize}/${viewport.x}/${viewport.y}/${viewport.width}/${viewport.height}`
    if (signature === this.lastLayout) return
    this.lastLayout = signature
    this.line.clear()
    for (const { from, to, label } of this.segments) {
      const dx = to.x - from.x,
        dy = to.y - from.y,
        length = Math.hypot(dx, dy)
      const clipped = clipLine({ from, to }, viewport)
      label.renderable =
        label.x >= viewport.x &&
        label.x <= viewport.x + viewport.width &&
        label.y >= viewport.y &&
        label.y <= viewport.y + viewport.height
      // Keep dash phase anchored to the original leg while generating only visible dashes.
      const start = clipped
        ? (Math.floor((clipped.low * length * zoom) / 12) * 12) / zoom
        : 0
      const stop = clipped ? clipped.high * length : 0
      for (let d = start; d < stop; d += 12 / zoom) {
        const end = Math.min(d + 6 / zoom, length)
        this.line
          .moveTo(from.x + (dx * d) / length, from.y + (dy * d) / length)
          .lineTo(from.x + (dx * end) / length, from.y + (dy * end) / length)
      }
      label.position.y = (from.y + to.y) / 2 - 3 / zoom
      label.style.fontSize = fontSize
      label.scale.set(1 / zoom)
      label.visible = labels
    }
    this.line.stroke({ width: 1 / zoom, color: 0xffffff, alpha: 0.55 })
  }
}
