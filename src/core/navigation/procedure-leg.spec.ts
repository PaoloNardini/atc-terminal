import { Plane, planeMove } from '../entities/Plane'
import { AtsRoute, Step, StepType } from '../entities/AtsRoute'
import { Coordinate } from '../valueObjects/Coordinate'
import { LatLon } from '../../helpers/latlon'
const point = (p: LatLon) => new Coordinate(p.lat, p.lon)
const planeAt = (p: LatLon, heading: number) => {
  const plane = new Plane()
  plane.setCoordinate(point(p))
  plane.setCurrentAltitudeFeet(3000)
  plane.setCurrentHeadingDegrees(heading)
  plane.setCurrentSpeedKts(180)
  return plane
}
const fly = (plane: Plane, seconds = 600) => {
  for (
    let i = 0;
    i < seconds && !plane.navigation.completed && !plane.navigation.issue;
    i += 2
  )
    planeMove(plane, 2)
}
it('flies a constant-radius quarter arc without turning it into a direct segment', () => {
  const center = new LatLon(0, 0),
    origin = center.destinationPoint(5 * 1852, 0),
    end = center.destinationPoint(5 * 1852, 90)
  const plane = planeAt(origin, 90)
  try {
    const arc = Object.assign(new Step(), {
      type: StepType.RF,
      identifier: 'END',
      coordinate: point(end),
      center: point(center),
      arcRadius: 5,
      turn_direction: 'R',
    })
    plane.followProcedure(Object.assign(new AtsRoute(), { legs: [arc] }))
    let maxDeviation = 0
    for (let i = 0; i < 600 && !plane.navigation.completed; i += 2) {
      planeMove(plane, 2)
      maxDeviation = Math.max(
        maxDeviation,
        Math.abs(plane.getLatLon().distanceTo(center) / 1852 - 5)
      )
    }
    expect(plane.navigation.issue).toBeUndefined()
    expect(plane.navigation.completed).toBe(true)
    expect(maxDeviation).toBeLessThan(0.3)
  } finally {
    plane.dispose()
  }
})
it('terminates a DME leg on crossing its range and leaves a manual leg active', () => {
  const center = new LatLon(0, 0),
    plane = planeAt(center.destinationPoint(5 * 1852, 0), 180)
  try {
    const dme = Object.assign(new Step(), {
      type: StepType.CD,
      heading: 180,
      navaidCoordinate: point(center),
      distance: 2,
    })
    const manual = Object.assign(new Step(), { type: StepType.VM, heading: 90 })
    plane.followProcedure(
      Object.assign(new AtsRoute(), { legs: [dme, manual] })
    )
    fly(plane, 120)
    expect(plane.navigation.index).toBe(1)
    expect(plane.navigation.completed).toBe(false)
    expect(plane.heading_target).toBe(90)
  } finally {
    plane.dispose()
  }
})
it('supports time-coded HF holds and exits after one circuit', () => {
  const plane = planeAt(new LatLon(0, 0), 0)
  try {
    const hold = Object.assign(new Step(), {
      type: StepType.HF,
      identifier: 'HOLD',
      coordinate: new Coordinate(0, 0),
      heading: 0,
      legMinutes: 1,
      turn_direction: 'R',
    })
    plane.followProcedure(Object.assign(new AtsRoute(), { legs: [hold] }))
    fly(plane, 600)
    expect(plane.navigation.issue).toBeUndefined()
    expect(plane.navigation.completed).toBe(true)
  } finally {
    plane.dispose()
  }
})
it('intercepts a following geographic course before progressing', () => {
  const plane = planeAt(new LatLon(-0.1, -0.1), 45)
  try {
    const intercept = Object.assign(new Step(), {
      type: StepType.CI,
      heading: 45,
    })
    const fix = Object.assign(new Step(), {
      type: StepType.CF,
      identifier: 'END',
      coordinate: new Coordinate(0.1, 0),
      heading: 0,
    })
    plane.followProcedure(
      Object.assign(new AtsRoute(), { legs: [intercept, fix] })
    )
    fly(plane, 600)
    expect(plane.navigation.issue).toBeUndefined()
    expect(plane.navigation.completed).toBe(true)
  } finally {
    plane.dispose()
  }
})

it('times an outbound holding leg independently of an in-flight speed change', () => {
  const plane = planeAt(new LatLon(0, 0), 0)
  try {
    const hold = Object.assign(new Step(), {
      type: StepType.HM,
      identifier: 'HOLD',
      coordinate: new Coordinate(0, 0),
      heading: 0,
      legMinutes: 1,
      turn_direction: 'R',
    })
    plane.followProcedure(Object.assign(new AtsRoute(), { legs: [hold] }))
    for (
      let i = 0;
      i < 200 && plane.navigation.holding.outboundStarted === undefined;
      i += 2
    )
      planeMove(plane, 2)
    const started = plane.navigation.holding.outboundStarted!
    expect(started).toBeDefined()
    plane.setCurrentSpeedKts(240)
    while (plane.flightSeconds - started < 58) planeMove(plane, 2)
    expect(plane.navigation.holding.holding_point_next).toBe(19)
    planeMove(plane, 4)
    expect(plane.navigation.holding.holding_point_next).toBeGreaterThan(19)
  } finally {
    plane.dispose()
  }
})

it('executes a published procedure reversal and returns to its fix', () => {
  const plane = planeAt(new LatLon(0, 0), 180)
  try {
    const reversal = Object.assign(new Step(), {
      type: StepType.PI,
      identifier: 'REV',
      coordinate: new Coordinate(0, 0),
      heading: 180,
      distance: 3,
      turn_direction: 'R',
    })
    plane.followProcedure(Object.assign(new AtsRoute(), { legs: [reversal] }))
    planeMove(plane, 2)
    expect(plane.navigation.target!.latitude).toBeLessThan(0)
    fly(plane, 1000)
    expect(plane.navigation.issue).toBeUndefined()
    expect(plane.navigation.completed).toBe(true)
  } finally {
    plane.dispose()
  }
})
