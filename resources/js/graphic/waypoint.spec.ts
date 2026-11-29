import { WaypointGraphic } from './waypoint'
import { ViewParameters } from './view'
jest.mock('pixi.js', () => {
  const { EventEmitter } = require('events')
  class Display extends EventEmitter {
    children: Display[] = []
    position = { set: jest.fn() }
    addChild(...items: Display[]) {
      this.children.push(...items)
    }
  }
  class Graphics extends Display {
    poly() {
      return this
    }
    fill() {
      return this
    }
    stroke() {
      return this
    }
    circle() {
      return this
    }
  }
  return {
    Container: Display,
    Graphics,
    BitmapText: class extends Display {},
    Rectangle: class {},
  }
})
it('allows both a waypoint symbol and its label to fill a requested waypoint, and disables hit testing afterward', () => {
  const point = new WaypointGraphic(
    {
      name: 'FIX',
      label: 'FIX',
      latitude: 42,
      longitude: 12,
      isNavaid: false,
      isAts: false,
      isFix: true,
      useCounter: 1,
      labelVisibleTemp: false,
    },
    new ViewParameters(),
    'font'
  )
  const choose = jest.fn()
  point.setPickable(choose)
  for (const child of point.children) {
    expect(child.eventMode).toBe('static')
    child.emit('pointertap', { button: 0, stopPropagation: jest.fn() } as never)
  }
  expect(choose).toHaveBeenCalledTimes(2)
  expect(choose).toHaveBeenCalledWith('FIX')
  point.setPickable()
  expect(point.eventMode).toBe('none')
  expect(point.children.every((child) => child.eventMode === 'none')).toBe(true)
})
