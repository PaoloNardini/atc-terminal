import {
  Plane,
  planeMove,
  planeInterceptRadial,
  planeHoldingPattern,
} from './entities/Plane'
import { Coordinate } from './valueObjects/Coordinate'
import { AtsRoute, Step, StepType } from './entities/AtsRoute'
import { Waypoint } from './entities/Waypoint'
import { planeSnapshot } from './snapshots'
import { coordsFromCoarseDistance } from '../helpers/geomath'

const planes: Plane[] = []
const aircraft = () => {
  const p = new Plane()
  planes.push(p)
  p.setCoordinate(new Coordinate(41, 12))
  p.setCurrentAltitudeFeet(10000)
  p.setCurrentSpeedKts(250)
  p.setCurrentHeadingDegrees(0)
  return p
}
const fix = (name: string, latitude: number, longitude: number) =>
  Object.assign(new Waypoint(), { name, label: name, latitude, longitude })
const route = (name: string, ...points: Waypoint[]) => {
  const r = new AtsRoute()
  r.name = name
  points.forEach((p, i) => {
    const step = new Step()
    step.type = i === 0 ? StepType.IF : StepType.TF
    step.identifier = p.name
    step.coordinate = new Coordinate(p.latitude, p.longitude)
    r.addLeg(step)
  })
  return r
}
afterEach(() => {
  for (const p of planes) p.dispose()
  planes.length = 0
})

it('retargets climbing to descending and captures the exact altitude with coherent FSM and snapshots', () => {
  const p = aircraft()
  p.setTargetAltitudeFeet(12000)
  planeMove(p, 3)
  expect(p.fl).toBeCloseTo(10100, 8)
  expect(p.actor.getSnapshot().matches({ Vertical: 'Climbing' })).toBe(true)
  p.setTargetAltitudeFeet(10050)
  expect(p.actor.getSnapshot().matches({ Vertical: 'Descending' })).toBe(true)
  planeMove(p, 3)
  expect(p.fl).toBe(10050)
  expect(p.climb).toBe(0)
  expect(p.fl_cleared).toBe(p.fl_target)
  expect(p.actor.getSnapshot().matches({ Vertical: 'Rest' })).toBe(true)
  expect(planeSnapshot(p)).toMatchObject({
    fl: 10050,
    fl_target: 10050,
    fl_cleared: 10050,
    climb: 0,
    ground: false,
  })
})

it('retargets acceleration to deceleration and captures speed without overshoot', () => {
  const p = aircraft()
  p.setSpeedKts(270)
  planeMove(p, 2)
  expect(p.speed).toBe(253)
  expect(p.actor.getSnapshot().matches({ Speed: 'Accelerating' })).toBe(true)
  p.setSpeedKts(240)
  expect(p.actor.getSnapshot().matches({ Speed: 'Decelerating' })).toBe(true)
  planeMove(p, 20)
  expect(p.speed).toBe(240)
  expect(p.speed_target).toBe(240)
  expect(p.actor.getSnapshot().matches({ Speed: 'Rest' })).toBe(true)
})

it.each([
  { start: 359, target: 1, direction: 'R' },
  { start: 1, target: 359, direction: 'L' },
])(
  'captures a $direction turn across north',
  ({ start, target, direction }) => {
    const p = aircraft()
    p.setCurrentHeadingDegrees(start)
    p.turnToHeading(target, direction)
    planeMove(p, 1)
    expect(p.heading).toBe(target)
    expect(p.heading_target).toBe(target)
    expect(p.turn).toBe(0)
    expect(p.actor.getSnapshot().matches({ Horizontal: 'Rest' })).toBe(true)
  }
)

it('respects forced long turns and reverses a turn while already turning', () => {
  const p = aircraft()
  p.setCurrentHeadingDegrees(10)
  p.turnToHeading(20, 'L')
  planeMove(p, 1)
  expect(p.heading).toBe(7)
  expect(p.turn).toBe(-3)
  p.turnToHeading(20, 'R')
  planeMove(p, 10)
  expect(p.heading).toBe(20)
  expect(p.actor.getSnapshot().matches({ Horizontal: 'Rest' })).toBe(true)
})

it('cancels ongoing maneuvers when instructed to maintain current values', () => {
  const p = aircraft()
  p.setTargetAltitudeFeet(12000)
  p.setSpeedKts(300)
  p.turnToHeading(90)
  planeMove(p, 1)
  p.setTargetAltitudeFeet(p.fl)
  p.setSpeedKts(p.speed)
  p.turnToHeading(p.heading)
  expect(
    p.actor
      .getSnapshot()
      .matches({ Vertical: 'Rest', Horizontal: 'Rest', Speed: 'Rest' })
  ).toBe(true)
  expect(p.climb).toBe(0)
  expect(p.turn).toBe(0)
  expect(p.fl_target).toBe(p.fl)
  expect(p.speed_target).toBe(p.speed)
  expect(p.heading_target).toBe(p.heading)
})

it('keeps fractional motion through short samples and preserves the baseline endpoint projection', () => {
  const a = aircraft(),
    b = aircraft()
  for (const p of [a, b]) {
    p.setTargetAltitudeFeet(12000)
    p.setSpeedKts(270)
  }
  for (let i = 0; i < 10; i++) planeMove(a, 0.1)
  planeMove(b, 1)
  expect(a.fl).toBeCloseTo(b.fl, 8)
  expect(a.speed).toBeCloseTo(b.speed, 8)
  expect(a.getLatLon().distanceTo(b.getLatLon())).toBeLessThan(0.5)
  const p = aircraft()
  p.setCurrentHeadingDegrees(90)
  p.turnToHeading(120, 'R')
  p.setTargetAltitudeFeet(12000)
  p.setSpeedKts(270)
  planeMove(p, 10)
  expect(p.fl).toBeCloseTo(10333.333333, 5)
  expect(p.speed).toBe(265)
  expect(p.heading).toBe(120)
  const expected = coordsFromCoarseDistance(41, 12, 120, (265 / 3600) * 10)
  expect(p.getLatLon().distanceTo(expected)).toBeLessThan(0.001)
})

it('has no independent writable numeric copies, including initialization during a maneuver', () => {
  const p = aircraft()
  p.setTargetAltitudeFeet(11000)
  p.setSpeedKts(300)
  p.setCurrentAltitudeFeet(15000)
  p.setCurrentSpeedKts(400)
  expect(p.fl).toBe(15000)
  expect(p.fl_target).toBe(15000)
  expect(p.speed).toBe(400)
  expect(p.speed_target).toBe(400)
  expect(
    p.actor.getSnapshot().matches({ Vertical: 'Rest', Speed: 'Rest' })
  ).toBe(true)
  for (const key of [
    'latitude',
    'longitude',
    'fl',
    'speed',
    'heading',
    'climb',
    'turn',
    'fl_target',
    'speed_target',
    'heading_target',
  ])
    expect(Object.prototype.hasOwnProperty.call(p, key)).toBe(false)
  p.actor.send({ type: 'Update Heading', HDG: 123 })
  expect(planeSnapshot(p).heading).toBe(123)
})

it('handles direct-to on zero coordinates and lets an ATC vector supersede guidance', () => {
  const p = aircraft()
  p.setCoordinate(new Coordinate(0, 1))
  p.setCurrentHeadingDegrees(270)
  p.goToFix(fix('ZERO', 0, 0))
  planeMove(p, 2)
  expect(p.longitude).toBeLessThan(1)
  expect(p.heading_target).toBeCloseTo(270, 5)
  p.vectorToHeading(90, 'R')
  planeMove(p, 2)
  expect(p.navigation.mode).toBe('vector')
  expect(p.heading_target).toBe(90)
})

it('detects crossing a direct-to fix without teleporting or inventing a hold', () => {
  const p = aircraft()
  p.setCurrentHeadingDegrees(90)
  p.setCurrentSpeedKts(360)
  const target = coordsFromCoarseDistance(41, 12, 90, 1)
  p.goToFix(fix('A', target.lat, target.lon))
  planeMove(p, 20)
  expect(p.navigation.completed).toBe(true)
  expect(p.navigation.mode).toBe('vector')
  expect(p.holding.holding).toBe(false)
  expect(p.checkDistanceToPoint(41, 12)).toBeCloseTo(2, 4)
})

it('advances supported procedure legs on capture, not on ticks, and replaces rather than appends routes', () => {
  const p = aircraft()
  p.setCurrentHeadingDegrees(90)
  const a = coordsFromCoarseDistance(41, 12, 90, 0.5),
    b = coordsFromCoarseDistance(41, 12, 90, 1)
  p.followProcedure(
    route('ARR', fix('A', a.lat, a.lon), fix('B', b.lat, b.lon))
  )
  for (let i = 0; i < 10; i++) planeMove(p, 0.1)
  expect(p.step_current).toBe(0)
  for (let i = 0; i < 30 && !p.navigation.completed; i++) planeMove(p, 1)
  expect(p.navigation.completed).toBe(true)
  expect(p.step_current).toBe(2)
  p.followProcedure(route('NEW', fix('C', 42, 12)))
  expect(p.steps).toHaveLength(1)
  expect(p.step_current).toBe(-1)
  expect(p.navigation.route?.name).toBe('NEW')
  const old = p.navigation
  const invalid = new AtsRoute()
  const unsupported = new Step()
  unsupported.type = StepType.RF
  invalid.addLeg(unsupported)
  expect(() => p.followProcedure(invalid)).toThrow(
    'RF leg requires fix coordinates'
  )
  expect(p.navigation).toBe(old)
})

it.each([true, false])(
  'tracks an aligned radial with inbound=$value',
  (inbound) => {
    const p = aircraft()
    const point = coordsFromCoarseDistance(0, 0, 0, 5)
    p.setCoordinate(new Coordinate(point.lat, point.lon))
    p.setCurrentHeadingDegrees(inbound ? 180 : 0)
    const before = p.checkDistanceToPoint(0, 0)
    planeInterceptRadial(p, fix('NAV', 0, 0), 0, inbound)
    planeMove(p, 2)
    expect(p.navigation.mode).toBe('radial')
    expect(p.intercept.intercepting).toBe(false)
    expect(p.heading_target).toBeCloseTo(inbound ? 180 : 0, 3)
    const after = p.checkDistanceToPoint(0, 0)
    expect(inbound ? after < before : after > before).toBe(true)
  }
)

it('follows and replaces an explicit holding pattern without retaining the old route', () => {
  const p = aircraft()
  const holdingFix = fix('HOLD', 41, 12)
  planeHoldingPattern(p, holdingFix, 0, 10, 'R')
  expect(p.holding.holding_points).toHaveLength(4)
  expect(p.holding.holding_point_next).toBe(1)
  const target = p.holding.holding_points[1]
  p.setCoordinate(new Coordinate(target.lat, target.lon))
  planeMove(p, 0.01)
  expect(p.holding.holding_point_next).toBe(2)
  const old = p.holding.holding_points
  planeHoldingPattern(p, holdingFix, 180, 5, 'L')
  expect(p.holding.holding_points).not.toEqual(old)
  p.goToFix(fix('EXIT', 42, 12))
  expect(p.holding.holding).toBe(false)
  expect(p.navigation.mode).toBe('direct')
})

it('follows an aligned course-to-fix and completes the leg only at the fix', () => {
  const p = aircraft()
  const fixPoint = fix('C', 0, 0)
  const origin = coordsFromCoarseDistance(0, 0, 0, 1)
  p.setCoordinate(new Coordinate(origin.lat, origin.lon))
  p.setCurrentHeadingDegrees(180)
  const r = new AtsRoute()
  const s = new Step()
  s.type = StepType.CF
  s.identifier = 'C'
  s.heading = 180
  r.addLeg(s)
  p.followProcedure(r, { C: fixPoint })
  planeMove(p, 1)
  expect(p.navigation.completed).toBe(false)
  expect(p.heading_target).toBeCloseTo(180, 3)
  for (let i = 0; i < 30 && !p.navigation.completed; i++) planeMove(p, 1)
  expect(p.navigation.completed).toBe(true)
})

it('completes an altitude leg and waits indefinitely at a manual vector leg', () => {
  const p = aircraft()
  const r = new AtsRoute()
  const climb = new Step()
  climb.type = StepType.CA
  climb.heading = 90
  climb.altitude_1 = 10010
  const manual = new Step()
  manual.type = StepType.VM
  manual.heading = 180
  r.addLeg(climb)
  r.addLeg(manual)
  p.followProcedure(r)
  planeMove(p, 1)
  expect(p.fl).toBe(10010)
  expect(p.step_current).toBe(1)
  expect(p.heading_target).toBe(180)
  for (let i = 0; i < 10; i++) planeMove(p, 1)
  expect(p.step_current).toBe(1)
  expect(p.navigation.completed).toBe(false)
})

it('leaves the current clearance untouched when route geometry is missing', () => {
  const p = aircraft()
  p.goToFix(fix('KNOWN', 42, 12))
  const before = p.navigation
  const bad = new AtsRoute()
  const leg = new Step()
  leg.type = StepType.IF
  leg.identifier = 'MISSING'
  bad.addLeg(leg)
  expect(() => p.followProcedure(bad)).toThrow('Missing waypoint MISSING')
  expect(p.navigation).toBe(before)
})

it('terminates an inbound radial crossed between samples rather than turning back to the fix', () => {
  const p = aircraft()
  const start = coordsFromCoarseDistance(0, 0, 0, 0.1)
  p.setCoordinate(new Coordinate(start.lat, start.lon))
  p.setCurrentHeadingDegrees(180)
  p.setCurrentSpeedKts(450)
  planeInterceptRadial(p, fix('NAV', 0, 0), 0, true)
  planeMove(p, 2)
  expect(p.navigation.completed).toBe(true)
  expect(p.navigation.mode).toBe('vector')
  expect(p.heading_target).toBeCloseTo(180, 5)
  expect(p.turn).toBe(0)
})
