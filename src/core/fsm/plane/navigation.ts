import {
  extendedTypes,
  guideExtendedLeg,
  validateExtendedLeg,
  type LegProgress,
} from './procedure-leg'
import type { ApproachState } from './approach'
import {
  approachTurnLead,
  guideFinalReversal,
  approachFixAltitudeSatisfied,
  approachFixPassed,
} from './approach-turn'
import type { AircraftDraft as Plane } from './draft'
import { AtsRoute, Step, StepType } from '../../entities/AtsRoute'
import { Waypoint } from '../../entities/Waypoint'
import { Coordinate } from '../../valueObjects/Coordinate'
import { LatLon } from '../../../helpers/latlon'
import { coordsFromCoarseDistance } from '../../../helpers/geomath'
import { headingDifference, normalizeHeading } from '../../motion'

export interface NavigationState {
  legProgress?: LegProgress
  approach?: ApproachState
  turnDirection?: string
  flyBy?: { course: number; direction: string }
  mode: 'vector' | 'direct' | 'procedure' | 'radial' | 'hold' | 'orbit'
  orbit?: {
    previousMode: Exclude<NavigationState['mode'], 'orbit'>
    altitude: number
    resumeHeading: number
    remainingDegrees: number
    completedCircuits: number
  }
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
    entered: boolean
    completedCircuits: number
    holding_points: LatLon[]
    holding_point_next: number
    radial: number
    legNm: number
    direction: string
    holding_identifier?: string
    outboundStarted?: number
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
    entered: false,
    completedCircuits: 0,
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
  StepType.HA,
  StepType.HF,
  ...extendedTypes,
])
export const prepareProcedure = (
  route: AtsRoute,
  waypoints: Readonly<Record<string, Waypoint>> = {}
) => {
  if (route.issue) throw Error(route.issue)
  if (!route.legs.length) throw new Error('Procedure has no legs')
  for (const step of route.legs)
    if (!step.type || !supported.has(step.type))
      throw new Error(`Unsupported procedure leg ${step.type || 'unknown'}`)
  const steps = route.legs.map((source, index) => {
    validateExtendedLeg(source, route.legs[index + 1], route.legs[index + 2])
    const step = Object.assign(new Step(), source)
    const fix = waypoints[step.identifier]
    if (
      [
        StepType.IF,
        StepType.TF,
        StepType.DF,
        StepType.CF,
        StepType.HM,
        StepType.HA,
        StepType.HF,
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
        StepType.HA,
        StepType.HF,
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
      [StepType.HM, StepType.HA, StepType.HF].includes(step.type!) &&
      !(Number(step.leg_distance) > 0 || Number(step.legMinutes) > 0)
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
  if (
    !nav.approach &&
    nav.index >= 0 &&
    nav.steps[nav.index]?.identifier === plane.state.operations.clearance.limit
  ) {
    nav.completed = true
    return
  }
  nav.legProgress = undefined
  nav.index++
  nav.reached = false
  nav.target = undefined
  nav.intercept.intercepting = false
  if (nav.index >= nav.steps.length) {
    nav.completed = true
    plane.turnToHeading(plane.heading, undefined)
    return
  }
  const step = nav.steps[nav.index]
  if (nav.approach || nav.route) {
    nav.turnDirection = step.turn_direction
    const missed = nav.approach?.phase === 'missed'
    const bridge = missed && nav.index < nav.approach!.missedStartIndex
    if (
      !bridge &&
      step.type !== StepType.FA &&
      (!nav.approach || missed) &&
      !nav.approach?.verticalOverride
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
        const handoff = plane.state.operations.handoff
        if (
          !plane.state.isDeparting &&
          plane.state.operations.control !== 'local' &&
          !nav.approach &&
          handoff &&
          !handoff.accepted &&
          handoff.altitude !== undefined
        )
          altitude = handoff.altitude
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
        const app = nav.approach
        // Final capture and descent use the resolved FAF-to-threshold axis.
        // Steer the final CF along that same axis instead of a separate source
        // course through the runway fix that can disagree with the coordinates.
        const course =
          app &&
          app.kind !== 'CONVENTIONAL' &&
          app.phase !== 'missed' &&
          nav.index === app.mapIndex &&
          nav.index > app.fafIndex
            ? new LatLon(
                app.finalStart.latitude,
                app.finalStart.longitude
              ).bearingTo(
                new LatLon(app.threshold.latitude, app.threshold.longitude)
              )
            : step.heading!
        nav.intercept = {
          intercepting: true,
          radial: normalizeHeading(course + 180),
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
      if (step.coordinate) {
        guideExtendedLeg(plane)
        break
      }
      if (!Number.isFinite(step.heading)) {
        nav.issue = 'VM leg requires heading'
        return
      }
      plane.turnToHeading(step.heading!, step.turn_direction)
      break
    case StepType.HA:
    case StepType.HF:
    case StepType.HM:
      if (
        !step.coordinate ||
        !Number.isFinite(step.heading) ||
        !(Number(step.leg_distance) > 0 || Number(step.legMinutes) > 0)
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
        step.legMinutes
          ? (plane.speed * step.legMinutes) / 60
          : step.leg_distance!,
        step.turn_direction || 'R'
      )
      break
    default:
      if (guideExtendedLeg(plane)) return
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
    normalizeHeading(radial + (direction === 'L' ? -90 : 90)),
    legNm / 2
  )
  const c = coordsFromCoarseDistance(
    b.lat,
    b.lon,
    normalizeHeading(radial + 180),
    legNm
  )
  const d = coordsFromCoarseDistance(
    a.lat,
    a.lon,
    normalizeHeading(radial + 180),
    legNm
  )
  const points = [a, b, c, d]
  if (plane.navigation.mode === 'procedure') {
    // Standard-rate racetrack: two semicircles joined by the published outbound leg.
    const sign = direction === 'L' ? -1 : 1
    const radius = Math.max(
      100,
      (plane.speed * 1852) / 3600 / ((3 * Math.PI) / 180)
    )
    const center = a.destinationPoint(radius, radial + sign * 90)
    const second = center.destinationPoint(legNm * 1852, radial + 180)
    const initial = center.bearingTo(a)
    points.splice(0, points.length, a)
    for (let angle = 10; angle <= 180; angle += 10)
      points.push(center.destinationPoint(radius, initial + sign * angle))
    points.push(second.destinationPoint(radius, initial + sign * 180))
    for (let angle = 190; angle <= 360; angle += 10)
      points.push(second.destinationPoint(radius, initial + sign * angle))
    points.push(a)
  }
  plane.navigation.holding = {
    holding: true,
    entered: false,
    completedCircuits: 0,
    holding_points: points,
    holding_point_next: 0,
    radial,
    legNm,
    direction,
    holding_identifier: fix.label || fix.name,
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
  plane.setSpeedKts(plane.profile.approachSpeedKnots)
  configureHold(plane, fix, normalizeHeading(radial), legNm, direction)
  plane.pilotRadio.holding = { entryReported: false, requestAfterCircuit: 1 }
  updateGuidance(plane)
}
export const updateGuidance = (plane: Plane, previous?: LatLon) => {
  const nav = plane.navigation
  if (nav.orbit) return
  if (nav.issue || nav.completed) return
  if (
    plane.pilotRadio.descentRecovery?.resumeIndex !== undefined &&
    nav.approach &&
    !nav.orbit
  ) {
    plane.turnToHeading(plane.heading)
    return
  }
  if (nav.mode === 'procedure' && guideExtendedLeg(plane, previous)) return
  if (guideFinalReversal(plane)) return
  if (nav.flyBy) {
    if (Math.abs(headingDifference(plane.heading, nav.flyBy.course)) > 2) {
      plane.turnToHeading(nav.flyBy.course, nav.flyBy.direction)
      return
    }
    nav.flyBy = undefined
    nav.turnDirection = undefined
  }
  const current = nav.steps[Math.max(0, nav.index)],
    next = nav.steps[Math.max(0, nav.index) + 1]
  if (
    nav.approach &&
    nav.approach.phase !== 'missed' &&
    !nav.reached &&
    approachFixPassed(plane, current, next)
  ) {
    nav.reached = true
    nav.turnDirection = undefined
    return
  }
  const lead = approachTurnLead(plane)
  if (
    lead &&
    !nav.reached &&
    lead.distance <= lead.lead &&
    Math.abs(
      headingDifference(plane.heading, plane.getLatLon().bearingTo(lead.fix))
    ) < 15 &&
    approachFixAltitudeSatisfied(plane, nav.steps[Math.max(0, nav.index)])
  ) {
    nav.reached = true
    nav.flyBy = { course: lead.course, direction: lead.direction }
    plane.turnToHeading(lead.course, lead.direction)
    return
  }
  if (
    nav.approach &&
    nav.approach.phase !== 'missed' &&
    nav.approach.phase !== 'final' &&
    !nav.approach.verticalCaptured &&
    plane.motion.PHASE !== 'Final' &&
    nav.index <= nav.approach.fafIndex &&
    current?.coordinate &&
    !nav.reached &&
    approachFixAltitudeSatisfied(plane, current)
  ) {
    const fix = new LatLon(
      current.coordinate.getLatitude(),
      current.coordinate.getLongitude()
    )
    const distance = plane.getLatLon().distanceTo(fix)
    const radius = (plane.speed * 1852) / 3600 / ((3 * Math.PI) / 180)
    if (
      distance > CAPTURE_METERS &&
      distance < radius * 2 &&
      Math.abs(
        headingDifference(plane.heading, plane.getLatLon().bearingTo(fix))
      ) > 100
    ) {
      nav.issue = `Unable to intercept ${nav.approach.procedure}, request vectors for final`
      plane.turnToHeading(plane.heading)
      plane.setTargetAltitudeFeet(plane.fl)
      return
    }
  }
  if (nav.holding.holding) {
    const holding = nav.holding,
      step = nav.steps[nav.index]
    if (
      step?.legMinutes &&
      holding.holding_points.length > 4 &&
      holding.holding_point_next === 19
    ) {
      holding.outboundStarted ??= plane.flightSeconds
      const remaining =
        step.legMinutes * 60 - (plane.flightSeconds - holding.outboundStarted)
      if (remaining > 0) {
        nav.target = undefined
        plane.turnToHeading(normalizeHeading(holding.radial + 180))
        return
      }
      // Anchor the second turn at the actual timed-leg endpoint, including speed changes.
      const sign = holding.direction === 'L' ? -1 : 1
      const radius = Math.max(
        100,
        (plane.speed * 1852) / 3600 / ((3 * Math.PI) / 180)
      )
      const here = plane.getLatLon(),
        center = here.destinationPoint(radius, holding.radial + 180 + sign * 90)
      const initial = center.bearingTo(here)
      for (let index = 0; index < 18; index++)
        holding.holding_points[20 + index] = center.destinationPoint(
          radius,
          initial + sign * (index + 1) * 10
        )
      holding.holding_point_next = 20
      const target = holding.holding_points[20]
      setTarget(plane, target.lat, target.lon)
    }
    if (
      atTarget(plane, previous) ||
      (nav.mode === 'procedure' &&
        targetPoint(plane) &&
        plane.getLatLon().distanceTo(targetPoint(plane)!) < 0.15 * 1852)
    ) {
      if (holding.holding_point_next === 0) {
        if (holding.entered && nav.mode === 'hold') holding.completedCircuits++
        holding.entered = true
      }
      // Procedure racetracks include a duplicate fix as their final point;
      // explicit holds return to point zero after the inbound leg.
      if (
        nav.mode === 'procedure' &&
        holding.holding_point_next === holding.holding_points.length - 1
      )
        holding.completedCircuits++
      nav.holding.holding_point_next =
        (nav.holding.holding_point_next + 1) % nav.holding.holding_points.length
      const step = nav.steps[nav.index]
      if (nav.holding.holding_point_next === 0)
        nav.holding.outboundStarted = undefined
      if (
        nav.holding.holding_point_next === 0 &&
        (step?.type === StepType.HF ||
          (step?.type === StepType.HA &&
            step.altitude_1 !== undefined &&
            Math.abs(plane.fl - step.altitude_1) < 100))
      ) {
        nav.holding.holding = false
        nav.reached = true
        return
      }
      const point = nav.holding.holding_points[nav.holding.holding_point_next]
      setTarget(plane, point.lat, point.lon)
    }
  } else if (atTarget(plane, previous)) {
    const step = nav.steps[nav.index]
    nav.reached =
      step?.type !== StepType.CF ||
      Math.abs(
        headingDifference(
          plane.heading,
          normalizeHeading(nav.intercept.radial + 180)
        )
      ) < 5
    if (
      nav.reached &&
      nav.approach &&
      nav.approach.phase !== 'missed' &&
      !nav.approach.verticalOverride &&
      plane.fl > (step?.altitude_1 ?? Infinity) + 500 &&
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
