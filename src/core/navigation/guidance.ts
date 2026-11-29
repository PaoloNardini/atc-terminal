import type { ApproachState } from './approach'
import type { Plane } from '../entities/Plane'
import { AtsRoute, Step, StepType } from '../entities/AtsRoute'
import { Waypoint } from '../entities/Waypoint'
import { Coordinate } from '../valueObjects/Coordinate'
import { LatLon } from '../../helpers/latlon'
import { coordsFromCoarseDistance } from '../../helpers/geomath'
import { headingDifference, normalizeHeading } from '../motion'

export interface NavigationState {
  approach?: ApproachState
  turnDirection?: string
  mode: 'vector' | 'direct' | 'procedure' | 'radial' | 'hold'
  route?: Readonly<
    Pick<AtsRoute, 'name' | 'name2' | 'type' | 'icao' | 'runwayName'>
  >
  steps: Step[]
  index: number
  target?: { latitude: number; longitude: number }
  reached: boolean
  completed: boolean
  issue?: string
  intercept: {
    intercepting: boolean
    radial: number
    inbound: boolean
    navaid?: Waypoint
  }
  holding: {
    holding: boolean
    holding_points: LatLon[]
    holding_point_next: number
    radial: number
    legNm: number
    direction: string
    holding_identifier?: string
  }
}
export const newNavigation = (): NavigationState => ({
  mode: 'vector',
  steps: [],
  index: -1,
  reached: false,
  completed: false,
  intercept: { intercepting: false, radial: 0, inbound: true },
  holding: {
    holding: false,
    holding_points: [],
    holding_point_next: 0,
    radial: 0,
    legNm: 0,
    direction: 'R',
  },
})
const CAPTURE_METERS = 0.05 * 1852
const targetPoint = (plane: Plane) =>
  plane.navigation.target
    ? new LatLon(
        plane.navigation.target.latitude,
        plane.navigation.target.longitude
      )
    : undefined
const atTarget = (plane: Plane, previous?: LatLon): boolean => {
  const point = targetPoint(plane)
  if (!point) return false
  const current = plane.getLatLon()
  if (current.distanceTo(point) <= CAPTURE_METERS) return true
  if (!previous || previous.distanceTo(current) < 0.001) return false
  const along = point.alongTrackDistanceTo(previous, current)
  return (
    along >= 0 &&
    along <= previous.distanceTo(current) &&
    Math.abs(point.crossTrackDistanceTo(previous, current)) <= CAPTURE_METERS
  )
}
const setTarget = (plane: Plane, latitude: number, longitude: number) => {
  new Coordinate(latitude, longitude) // reject invalid geometry before installing a target
  plane.navigation.target = { latitude, longitude }
}
export const directTo = (plane: Plane, fix: Waypoint) => {
  new Coordinate(fix.latitude, fix.longitude)
  plane.navigation = newNavigation()
  plane.navigation.mode = 'direct'
  setTarget(plane, fix.latitude, fix.longitude)
  updateGuidance(plane)
}
const supported = new Set<StepType>([
  StepType.IF,
  StepType.TF,
  StepType.DF,
  StepType.CF,
  StepType.CA,
  StepType.VA,
  StepType.VM,
  StepType.HM,
])
export const prepareProcedure = (
  route: AtsRoute,
  waypoints: Readonly<Record<string, Waypoint>> = {}
) => {
  if (!route.legs.length) throw new Error('Procedure has no legs')
  for (const step of route.legs)
    if (!step.type || !supported.has(step.type))
      throw new Error(`Unsupported procedure leg ${step.type || 'unknown'}`)
  const steps = route.legs.map((source) => {
    const step = Object.assign(new Step(), source)
    const fix = waypoints[step.identifier]
    if (
      [
        StepType.IF,
        StepType.TF,
        StepType.DF,
        StepType.CF,
        StepType.HM,
      ].includes(step.type!)
    ) {
      const latitude = step.coordinate?.latitude ?? fix?.latitude
      const longitude = step.coordinate?.longitude ?? fix?.longitude
      if (latitude === undefined || longitude === undefined)
        throw new Error(`Missing waypoint ${step.identifier}`)
      step.coordinate = new Coordinate(latitude, longitude)
    }
    if (
      [
        StepType.CF,
        StepType.CA,
        StepType.VA,
        StepType.VM,
        StepType.HM,
      ].includes(step.type!) &&
      !Number.isFinite(step.heading)
    )
      throw new Error(`${step.type} leg requires a heading/course`)
    if (
      [StepType.CA, StepType.VA].includes(step.type!) &&
      (!Number.isFinite(step.altitude_1) || step.altitude_1! < 0)
    )
      throw new Error('Altitude leg requires a nonnegative target in feet')
    if (
      step.type === StepType.HM &&
      (!Number.isFinite(step.leg_distance) || step.leg_distance! <= 0)
    )
      throw new Error('Holding leg requires a positive leg distance')
    return step
  })
  return steps
}
export const assignProcedure = (
  plane: Plane,
  route: AtsRoute,
  waypoints: Readonly<Record<string, Waypoint>> = {}
) => {
  const steps = prepareProcedure(route, waypoints)
  const metadata = {
    name: route.name,
    name2: route.name2,
    type: route.type,
    icao: route.icao,
    runwayName: route.runwayName,
  }
  plane.navigation = {
    ...newNavigation(),
    mode: 'procedure',
    route: metadata,
    steps,
  }
}
export const planeAdvance2NextStep = (plane: Plane) => {
  const nav = plane.navigation
  if (nav.mode !== 'procedure' || nav.completed || nav.issue) return
  // Only completion unlocks the next leg; timer ticks alone never skip legs.
  if (nav.index >= 0 && !nav.reached) return
  if (
    nav.approach &&
    nav.approach.phase !== 'missed' &&
    nav.index === nav.approach.mapIndex
  ) {
    nav.completed = true
    return
  }
  nav.index++
  nav.reached = false
  nav.target = undefined
  if (nav.index >= nav.steps.length) {
    nav.completed = true
    plane.turnToHeading(plane.heading, undefined)
    return
  }
  const step = nav.steps[nav.index]
  if (nav.approach) {
    nav.turnDirection = step.turn_direction
    const missed = nav.approach.phase === 'missed'
    const bridge = missed && nav.index < nav.approach.missedStartIndex
    if (
      !bridge &&
      !nav.approach.verticalOverride &&
      !(
        nav.approach.kind === 'ILS' &&
        !missed &&
        nav.index >= nav.approach.fafIndex
      )
    ) {
      const a = step.altitude_1,
        b = step.altitude_2
      if (a !== undefined && step.altitude_constraint) {
        let altitude =
          step.altitude_constraint === 3
            ? Math.min(plane.fl, a)
            : step.altitude_constraint === 4 && b !== undefined
              ? Math.max(Math.min(a, b), Math.min(Math.max(a, b), plane.fl))
              : a
        if (missed) altitude = Math.max(plane.fl, altitude)
        plane.setTargetAltitudeFeet(altitude)
      }
    }
    if (!bridge && step.speed_constraint && step.speed_1) {
      const target =
        step.speed_constraint === 2
          ? Math.max(plane.speed_target, step.speed_1)
          : step.speed_constraint === 3
            ? Math.min(plane.speed_target, step.speed_1)
            : step.speed_1
      plane.setSpeedKts(target)
    }
  }
  const latitude = step.coordinate?.latitude
  const longitude = step.coordinate?.longitude
  switch (step.type) {
    case StepType.IF:
    case StepType.TF:
    case StepType.DF:
    case StepType.CF:
      if (latitude === undefined || longitude === undefined) {
        nav.issue = `Missing waypoint ${step.identifier}`
        return
      }
      setTarget(plane, latitude, longitude)
      if (step.type === StepType.CF) {
        if (!Number.isFinite(step.heading)) {
          nav.issue = 'CF leg requires a course'
          return
        }
        const navaid = Object.assign(new Waypoint(), {
          name: step.identifier,
          latitude,
          longitude,
        })
        nav.intercept = {
          intercepting: true,
          radial: normalizeHeading(step.heading! + 180),
          inbound: true,
          navaid,
        }
      } else nav.intercept.intercepting = false
      break
    case StepType.CA:
    case StepType.VA:
      if (!Number.isFinite(step.heading) || !Number.isFinite(step.altitude_1)) {
        nav.issue = 'Altitude leg requires heading and altitude'
        return
      }
      plane.turnToHeading(step.heading!, step.turn_direction)
      plane.setTargetAltitudeFeet(
        nav.approach?.phase === 'missed'
          ? Math.max(plane.fl, step.altitude_1!)
          : step.altitude_1!
      )
      break
    case StepType.VM:
      if (!Number.isFinite(step.heading)) {
        nav.issue = 'VM leg requires heading'
        return
      }
      plane.turnToHeading(step.heading!, step.turn_direction)
      break
    case StepType.HM:
      if (
        !step.coordinate ||
        !Number.isFinite(step.heading) ||
        !Number.isFinite(step.leg_distance) ||
        step.leg_distance! <= 0
      ) {
        nav.issue = 'Holding leg requires fix, radial, and leg distance'
        return
      }
      const holdingFix = Object.assign(new Waypoint(), {
        name: step.identifier,
        latitude: step.coordinate!.getLatitude(),
        longitude: step.coordinate!.getLongitude(),
      })
      configureHold(
        plane,
        holdingFix,
        step.heading!,
        step.leg_distance!,
        step.turn_direction || 'R'
      )
      break
    default:
      nav.issue = `Unsupported procedure leg ${step.type}`
  }
}
export const planeInterceptRadial = (
  plane: Plane,
  waypoint?: Waypoint,
  radial = 0,
  inbound = true
) => {
  if (!waypoint) throw new Error('Radial requires a waypoint')
  new Coordinate(waypoint.latitude, waypoint.longitude)
  if (!Number.isFinite(radial)) throw new Error('Radial must be finite')
  plane.navigation = newNavigation()
  plane.navigation.mode = 'radial'
  if (inbound) setTarget(plane, waypoint.latitude, waypoint.longitude)
  plane.navigation.intercept = {
    intercepting: true,
    navaid: waypoint,
    radial: normalizeHeading(radial),
    inbound,
  }
  updateGuidance(plane)
}
const steer = (plane: Plane, heading: number) => {
  const nav = plane.navigation
  if (Math.abs(headingDifference(plane.heading, heading)) < 5)
    nav.turnDirection = undefined
  plane.turnToHeading(heading, nav.turnDirection)
}
const guideRadial = (plane: Plane) => {
  const intercept = plane.navigation.intercept
  if (!intercept.navaid) return
  const fix = new LatLon(intercept.navaid.latitude, intercept.navaid.longitude)
  const origin = plane.getLatLon()
  const distance = origin.distanceTo(fix) / 1852
  const delta =
    (headingDifference(intercept.radial, fix.bearingTo(origin)) * Math.PI) / 180
  const along = distance * Math.cos(delta)
  const cross = Math.abs(distance * Math.sin(delta))
  const course = normalizeHeading(
    intercept.radial + (intercept.inbound ? 180 : 0)
  )
  if (distance < 0.05) {
    plane.turnToHeading(course, undefined)
    intercept.intercepting = false
    if (intercept.inbound && plane.navigation.mode === 'radial') {
      plane.navigation.mode = 'vector'
      plane.navigation.completed = true
    }
    return
  }
  if (cross < 0.1 && Math.abs(headingDifference(plane.heading, course)) < 5)
    intercept.intercepting = false
  const lookahead = Math.max(0.5, (plane.speed / 3600) * 30)
  const interceptDistance = intercept.intercepting
    ? Math.max(0, intercept.inbound ? distance / 2 : distance * 1.5)
    : Math.max(0, along + (intercept.inbound ? -lookahead : lookahead))
  const target = coordsFromCoarseDistance(
    fix.lat,
    fix.lon,
    intercept.radial,
    interceptDistance
  )
  steer(plane, origin.bearingTo(target))
}
const configureHold = (
  plane: Plane,
  fix: Waypoint,
  radial: number,
  legNm: number,
  direction: string
) => {
  const a = new LatLon(fix.latitude, fix.longitude)
  const b = coordsFromCoarseDistance(
    a.lat,
    a.lon,
    normalizeHeading(radial + (direction === 'L' ? 90 : -90)),
    legNm / 2
  )
  const c = coordsFromCoarseDistance(b.lat, b.lon, radial, legNm)
  const d = coordsFromCoarseDistance(a.lat, a.lon, radial, legNm)
  plane.navigation.holding = {
    holding: true,
    holding_points: [a, b, c, d],
    holding_point_next: 0,
    radial,
    legNm,
    direction,
    holding_identifier: fix.name,
  }
  setTarget(plane, a.lat, a.lon)
}
export const planeHoldingPattern = (
  plane: Plane,
  fix: Waypoint,
  radial: number,
  legNm: number,
  direction: string
) => {
  new Coordinate(fix.latitude, fix.longitude)
  if (
    !Number.isFinite(radial) ||
    !Number.isFinite(legNm) ||
    legNm <= 0 ||
    !['L', 'R'].includes(direction)
  )
    throw new Error('Invalid holding pattern')
  plane.navigation = newNavigation()
  plane.navigation.mode = 'hold'
  configureHold(plane, fix, normalizeHeading(radial), legNm, direction)
  updateGuidance(plane)
}
export const updateGuidance = (plane: Plane, previous?: LatLon) => {
  const nav = plane.navigation
  if (nav.issue || nav.completed) return
  if (nav.holding.holding) {
    if (atTarget(plane, previous)) {
      nav.holding.holding_point_next =
        (nav.holding.holding_point_next + 1) % nav.holding.holding_points.length
      const point = nav.holding.holding_points[nav.holding.holding_point_next]
      setTarget(plane, point.lat, point.lon)
    }
  } else if (atTarget(plane, previous)) {
    const step = nav.steps[nav.index]
    nav.reached =
      step?.type !== StepType.CF ||
      Math.abs(headingDifference(plane.heading, step.heading!)) < 5
    if (
      nav.reached &&
      nav.approach &&
      nav.approach.phase !== 'missed' &&
      !nav.approach.verticalOverride &&
      step?.altitude_constraint &&
      step.altitude_1 !== undefined
    ) {
      const a = step.altitude_1,
        b = step.altitude_2 ?? a
      const valid =
        step.altitude_constraint === 1
          ? Math.abs(plane.fl - a) <= 100
          : step.altitude_constraint === 2
            ? plane.fl >= a - 100
            : step.altitude_constraint === 3
              ? plane.fl <= a + 100
              : plane.fl >= Math.min(a, b) - 100 &&
                plane.fl <= Math.max(a, b) + 100
      if (!valid) {
        nav.issue = `Altitude constraint missed at ${step.identifier}`
        nav.reached = false
      }
    }
    if (
      nav.mode === 'direct' ||
      (nav.mode === 'radial' && nav.intercept.inbound)
    ) {
      nav.completed = true
      nav.mode = 'vector'
      nav.intercept.intercepting = false
      plane.turnToHeading(plane.heading, undefined)
      return
    }
  }
  if (
    nav.mode === 'radial' ||
    (nav.mode === 'procedure' && nav.steps[nav.index]?.type === StepType.CF)
  ) {
    guideRadial(plane)
    return
  }
  if (nav.mode === 'procedure') {
    const step = nav.steps[nav.index]
    if (step?.type === StepType.CA || step?.type === StepType.VA)
      nav.reached =
        nav.approach?.phase === 'missed'
          ? plane.fl >= step.altitude_1!
          : Math.abs(plane.fl - step.altitude_1!) < 1e-6
  }
  const target = targetPoint(plane)
  if (target && !nav.reached) steer(plane, plane.getLatLon().bearingTo(target))
}
