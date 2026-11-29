import { Graphics } from 'pixi.js'
import { project, ViewParameters } from './view'

export class GridGraphic extends Graphics {
  constructor(view: ViewParameters) {
    super()
    this.eventMode = 'none'
    for (let i = -25; i <= 25; i++) {
      const lat = view.latitudeCenter + i * 0.2,
        lon = view.longitudeCenter + i * 0.2
      const a = project(lat, view.longitudeCenter - 5, view),
        b = project(lat, view.longitudeCenter + 5, view)
      const c = project(view.latitudeCenter - 5, lon, view),
        d = project(view.latitudeCenter + 5, lon, view)
      this.moveTo(a.x, a.y).lineTo(b.x, b.y).moveTo(c.x, c.y).lineTo(d.x, d.y)
    }
    this.stroke({ color: 0x5050ff, alpha: 0.2, width: 3 })
  }
}
