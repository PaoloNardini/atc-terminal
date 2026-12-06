import { BitmapText, Container, Graphics, Rectangle } from 'pixi.js'
import type { WaypointSnapshot } from '../../../src/shared/protocol'
import {
  color,
  project,
  ViewParameters,
  waypointCategory,
  waypointNameGroup,
} from './view'

export class WaypointGraphic extends Container {
  private pick?: (name: string) => void
  private shape!: Graphics
  readonly identifier: string
  readonly nameGroup: ReturnType<typeof waypointNameGroup>
  readonly category: ReturnType<typeof waypointCategory>
  readonly annotation: BitmapText
  constructor(
    readonly waypoint: WaypointSnapshot,
    view: ViewParameters,
    fontFamily: string
  ) {
    super()
    this.identifier = waypoint.label
    this.category = waypointCategory(waypoint)
    this.nameGroup = waypointNameGroup(waypoint.label)
    this.eventMode = 'none'
    const p = project(waypoint.latitude, waypoint.longitude, view)
    this.position.set(p.x, p.y)
    const shape = (this.shape = new Graphics())
    shape.hitArea = new Rectangle(-7, -7, 14, 14)
    const triangle = (size: number, fill = false) => {
      shape.poly([-size, size, 0, -size, size, size], true)
      if (fill) shape.fill({ color: color.fix, alpha: 0.4 })
      shape.stroke({ width: 1, color: color.fix, alpha: 0.4 })
    }
    if (waypoint.isNavaid) {
      if (waypoint.navaidType === 3)
        shape.circle(0, 0, 6).stroke({ width: 1, color: color.fix, alpha: 0.4 })
      else if (waypoint.navaidType === 1 || waypoint.navaidType === 4) {
        shape.circle(0, 0, 7).stroke({ width: 1, color: color.fix, alpha: 0.4 })
        triangle(4, true)
      } else triangle(2, true)
    } else if (waypoint.isAts) triangle(4, true)
    else if (waypoint.isFix) triangle(waypoint.useCounter > 4 ? 5 : 4)
    else triangle(3)
    const label = (this.annotation = new BitmapText({
      text: waypoint.label,
      style: {
        fontFamily,
        fontSize: 10,
        fill: waypoint.labelVisibleTemp ? 0xffff00 : color.fixText,
      },
    }))
    // Stable label offsets replace the old random per-snapshot jitter.
    let hash = 0
    for (const ch of waypoint.name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
    label.position.set(hash % 30, -((hash >>> 5) % 30))
    label.alpha = 0.8
    for (const item of [shape, label]) {
      item.on('pointerdown', (event) => {
        if (event.button === 0) event.stopPropagation()
      })
      item.on('pointertap', (event) => {
        if (event.button === 0) {
          event.stopPropagation()
          this.pick?.(this.identifier)
        }
      })
    }
    this.addChild(shape, label)
  }
  resizeSymbol(zoom: number) {
    this.shape.scale.set(1 / zoom)
  }
  setPickable(pick?: (name: string) => void) {
    this.pick = /^[A-Z0-9]{1,10}$/.test(this.identifier) ? pick : undefined
    this.eventMode = this.pick ? 'passive' : 'none'
    for (const item of [this.shape, this.annotation]) {
      item.eventMode = this.pick ? 'static' : 'none'
      item.cursor = this.pick ? 'crosshair' : 'default'
    }
  }
}
