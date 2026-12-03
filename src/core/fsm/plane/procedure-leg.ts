import type { AircraftDraft as Plane } from './draft'
import { Step, StepType } from '../../entities/AtsRoute'
import { LatLon } from '../../../helpers/latlon'
import { headingDifference, normalizeHeading } from '../../motion'

export type LegProgress = {
  origin: LatLon
  stage: number
  bearing?: number
  remaining?: number
  target?: LatLon
  dmeSide?: number
}
const geographic = new Set([
  StepType.FA,
  StepType.FC,
  StepType.FD,
  StepType.FM,
  StepType.AF,
  StepType.RF,
  StepType.PI,
  StepType.VM,
])
export const extendedTypes = new Set([
  ...geographic,
  StepType.CD,
  StepType.VD,
  StepType.CR,
  StepType.VR,
  StepType.CI,
  StepType.VI,
])
const point = (c: { getLatitude(): number; getLongitude(): number }) =>
  new LatLon(c.getLatitude(), c.getLongitude())
export const validateExtendedLeg = (step: Step, next?: Step, after?: Step) => {
  if (!extendedTypes.has(step.type!)) return
  const require = (valid: boolean, what: string) => {
    if (!valid) throw Error(`${step.type} leg requires ${what}`)
  }
  if (geographic.has(step.type!) && step.type !== StepType.VM)
    require(!!step.coordinate, 'fix coordinates')
  if (![StepType.RF, StepType.AF].includes(step.type!))
    require(Number.isFinite(step.heading), 'heading/course')
  if ([StepType.RF, StepType.AF].includes(step.type!)) {
    require(!!(step.center || step.navaidCoordinate), 'arc centre')
    require(step.turn_direction === 'L' ||
      step.turn_direction === 'R', 'turn direction')
  }
  if (
    [StepType.CD, StepType.VD, StepType.FD, StepType.CR, StepType.VR].includes(
      step.type!
    )
  )
    require(!!step.navaidCoordinate, 'reference navaid coordinates')
  if ([StepType.CD, StepType.VD, StepType.FD].includes(step.type!))
    require((step.distance ?? step.track_distance ?? 0) > 0, 'DME distance')
  if ([StepType.CR, StepType.VR].includes(step.type!))
    require(Number.isFinite(step.track_bearing), 'terminating radial')
  if ([StepType.CI, StepType.VI].includes(step.type!))
    require(!!next?.coordinate &&
      (Number.isFinite(next.heading) ||
        Number.isFinite(after?.heading) ||
        !!after?.coordinate), 'following intercept course and fix')
  if (step.type === StepType.FC)
    require((step.distance ?? 0) > 0, 'track distance')
  if (step.type === StepType.FA)
    require(Number.isFinite(step.altitude_1), 'altitude')
}
const reached = (here: LatLon, target: LatLon, previous?: LatLon) => {
  if (here.distanceTo(target) <= 185.2) return true
  if (!previous || previous.distanceTo(here) < 0.001) return false
  const along = target.alongTrackDistanceTo(previous, here)
  return (
    along >= 0 &&
    along <= previous.distanceTo(here) &&
    Math.abs(target.crossTrackDistanceTo(previous, here)) < 185.2
  )
}
/** Stateful termination logic: arcs stay arcs, DME legs terminate at a range crossing, vectors remain manual. */
export const guideExtendedLeg = (plane: Plane, previous?: LatLon) => {
  const nav = plane.navigation,
    step = nav.steps[nav.index]
  if (!step || !extendedTypes.has(step.type!)) return false
  const here = plane.getLatLon()
  const state =
    nav.legProgress ?? (nav.legProgress = { origin: here, stage: 0 })
  const steer = (target: LatLon) => {
    nav.target = { latitude: target.lat, longitude: target.lon }
    plane.turnToHeading(here.bearingTo(target), step.turn_direction)
  }
  if ([StepType.RF, StepType.AF].includes(step.type!)) {
    const center = point((step.center || step.navaidCoordinate)!),
      end = point(step.coordinate!)
    const radius = step.arcRadius
      ? step.arcRadius * 1852
      : center.distanceTo(end)
    if (!radius) {
      nav.issue = 'Arc radius is zero'
      return true
    }
    const bearing = center.bearingTo(here),
      sign = step.turn_direction === 'L' ? -1 : 1
    if (state.remaining === undefined) {
      state.bearing = bearing
      state.remaining = normalizeHeading(
        sign * (center.bearingTo(end) - bearing)
      )
    } else {
      state.remaining = Math.max(
        0,
        state.remaining - sign * headingDifference(state.bearing!, bearing)
      )
      state.bearing = bearing
    }
    if (reached(here, end, previous) || state.remaining < 0.5) {
      nav.reached = true
      return true
    }
    const look = Math.min(
      state.remaining,
      Math.max(
        1,
        (((((plane.speed * 1852) / 3600) * 10) / radius) * 180) / Math.PI
      )
    )
    steer(center.destinationPoint(radius, bearing + sign * look))
    return true
  }
  if (geographic.has(step.type!) && step.coordinate && state.stage === 0) {
    const fix = point(step.coordinate!)
    if (!reached(here, fix, previous)) {
      steer(fix)
      return true
    }
    state.stage = 1
    state.origin = fix
    if (step.type === StepType.FA)
      plane.setTargetAltitudeFeet(
        nav.approach?.phase === 'missed'
          ? Math.max(plane.fl, step.altitude_1!)
          : step.altitude_1!
      )
  }
  if (step.type === StepType.PI) {
    // Published course reversal: outbound, 45-degree offset, reciprocal intercept, return to fix.
    const fix = point(step.coordinate!),
      course = step.heading!,
      side = step.turn_direction === 'L' ? -1 : 1
    const distance =
      (step.distance ??
        Math.max(1, (plane.speed * (step.legMinutes ?? 1)) / 60)) * 1852
    const outbound = fix.destinationPoint(distance, normalizeHeading(course))
    const offset = outbound.destinationPoint(
      distance / 2,
      normalizeHeading(course + side * 45)
    )
    const targets = [outbound, offset, outbound, fix]
    const target = targets[Math.min(3, state.stage - 1)]
    const lead = (plane.speed * 1852) / 3600 / ((3 * Math.PI) / 180)
    if (
      reached(here, target, previous) ||
      (state.stage < 4 && here.distanceTo(target) < lead)
    )
      state.stage++
    if (state.stage > 4) nav.reached = true
    else {
      nav.target = { latitude: target.lat, longitude: target.lon }
      plane.turnToHeading(here.bearingTo(target))
    }
    return true
  }
  if (step.type === StepType.FC) {
    const target = state.origin.destinationPoint(
      step.distance! * 1852,
      step.heading!
    )
    if (reached(here, target, previous)) nav.reached = true
    else steer(target)
    return true
  }
  if (
    [StepType.CI, StepType.VI, StepType.CR, StepType.VR].includes(step.type!)
  ) {
    if (!state.target) {
      const next = nav.steps[nav.index + 1]
      const reference = [StepType.CR, StepType.VR].includes(step.type!)
        ? point(step.navaidCoordinate!)
        : point(next.coordinate!)
      const after = nav.steps[nav.index + 2]
      const course = [StepType.CR, StepType.VR].includes(step.type!)
        ? step.track_bearing!
        : next.heading !== undefined
          ? normalizeHeading(next.heading + 180)
          : after.heading !== undefined
            ? after.heading
            : reference.bearingTo(point(after.coordinate!))
      state.target =
        here.intersection(state.origin, step.heading!, reference, course) ??
        here.intersection(
          state.origin,
          step.heading!,
          reference,
          normalizeHeading(course + 180)
        ) ??
        undefined
      if (!state.target) {
        nav.issue = `${step.type}: no forward course intersection`
        return true
      }
    }
    if (reached(here, state.target, previous)) nav.reached = true
    else steer(state.target)
    return true
  }
  plane.turnToHeading(step.heading!, step.turn_direction)
  nav.target = undefined
  if (step.type === StepType.FA)
    nav.reached = Math.abs(plane.fl - step.altitude_1!) < 1
  if ([StepType.CD, StepType.VD, StepType.FD].includes(step.type!)) {
    const distance = point(step.navaidCoordinate!).distanceTo(here) / 1852,
      desired = step.distance ?? step.track_distance!
    const side = distance - desired
    if (
      Math.abs(side) < 0.05 ||
      (state.dmeSide !== undefined && side * state.dmeSide < 0)
    )
      nav.reached = true
    state.dmeSide = side
  }
  // FM has no automatic termination: ATC must issue a replacement instruction.
  return true
}
