import { BitmapText, Container, Graphics, Rectangle } from 'pixi.js'
import type { PlaneSnapshot } from '../../../src/shared/protocol'
import { LatLon } from '../../../src/helpers/latlon'
import { color, project, ViewParameters } from './view'

/** Owns display objects, never mutates the received aircraft snapshot or simulates flight. */
export class PlaneGraphic {
  readonly trail = new Graphics()
  readonly symbol = new Graphics()
  readonly annotation = new Container()
  private readonly connector = new Graphics()
  private readonly label: BitmapText
  private selected = false
  private connectorOnLeft?: boolean
  constructor(
    public plane: PlaneSnapshot,
    view: ViewParameters,
    fontFamily: string,
    select: (plane: PlaneSnapshot) => void,
    preview?: (plane: PlaneSnapshot, pinned: boolean) => void
  ) {
    this.label = new BitmapText({
      text: '',
      style: { fontFamily, fontSize: 10, fill: color.text },
    })
    this.annotation.addChild(this.connector, this.label)
    this.trail.eventMode = 'none'
    this.annotation.eventMode = 'none'
    this.symbol.eventMode = 'static'
    this.symbol.cursor = 'pointer'
    this.symbol.hitArea = new Rectangle(-6, -6, 18, 18)
    this.symbol.on('pointerdown', (event) => {
      if (event.button === 0 || event.button === 2)
        preview?.(this.plane, event.button === 2)
    })
    this.symbol.on('pointertap', (event) => {
      event.stopPropagation()
      if (event.button === 0) select(this.plane)
    })
    this.update(plane, view)
  }
  update(plane: PlaneSnapshot, view: ViewParameters) {
    this.plane = plane
    const onLeft = plane.heading < 180
    if (onLeft !== this.connectorOnLeft) {
      this.connectorOnLeft = onLeft
      this.label.position.set(onLeft ? -155 : 50, onLeft ? 30 : -50)
      this.connector.clear()
      if (onLeft) this.connector.moveTo(-5, 5).lineTo(-35, 43).lineTo(-155, 43)
      else this.connector.moveTo(5, -5).lineTo(45, -37).lineTo(165, -37)
      this.connector.stroke({ color: color.connector, alpha: 0.6, width: 1 })
    }
    const p = project(plane.latitude, plane.longitude, view)
    this.symbol.position.set(p.x, p.y)
    this.trail.position.set(p.x, p.y)
    this.annotation.position.set(p.x, p.y)
    const tail = new LatLon(plane.latitude, plane.longitude).destinationPoint(
      (plane.speed / 60) * 1852,
      (plane.heading + 180) % 360
    )
    const q = project(tail.lat, tail.lon, view)
    this.trail.clear()
    if (plane.speed > 0)
      this.trail
        .moveTo(3, 3)
        .lineTo(p.x - q.x, p.y - q.y)
        .stroke({ color: color.plane, alpha: 0.7, width: 1 })
    this.drawSymbol()
    const altitude = Math.floor(plane.fl / 100),
      target = Math.floor(plane.fl_cleared / 100)
    const level = `${altitude}${target !== altitude && plane.climb !== 0 ? `${plane.climb > 0 ? '↑' : '↓'}${target}` : ''}`
    this.label.text = `${plane.completeCallsign.padEnd(7)}${plane.aircraft.padStart(6)}\n${level.padEnd(7)}${String(Math.floor(plane.speed)).padStart(4)}${String(Math.floor(plane.heading)).padStart(4)}\n${[
      plane.squack ? `SQ ${plane.squack}` : '',
      plane.identifying ? 'IDENT' : '',
      plane.approach ? `${plane.approach.kind} ${plane.approach.phase}` : '',
      plane.control && plane.control !== 'local'
        ? plane.control.toUpperCase()
        : '',
    ]
      .filter(Boolean)
      .join(' ')}`
    // Match the legacy aircraft box/text scale at zoom=1; all map objects scale together.
    this.label.scale.set(1.4)
  }
  setSelected(selected: boolean) {
    this.selected = selected
    this.drawSymbol()
  }
  private drawSymbol() {
    this.symbol
      .clear()
      .rect(0, 0, 6, 6)
      .stroke({
        color: this.selected || this.plane.identifying ? 0xffff00 : color.plane,
        alpha: 0.7,
        width: 1,
      })
    this.symbol.scale.set(1.4)
  }
  destroy() {
    this.trail.destroy()
    this.symbol.destroy()
    this.annotation.destroy({ children: true, context: true, style: true })
  }
}
