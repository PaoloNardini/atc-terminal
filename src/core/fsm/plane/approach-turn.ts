import { StepType, type Step } from '../../entities/AtsRoute'
import { LatLon } from '../../../helpers/latlon'
import { headingDifference } from '../../motion'
import type { AircraftDraft } from './draft'

/** Fly-by tangent lead for the simulator's standard-rate turn, with a two-second integration margin. */
export const approachTurnLead = (
  plane: AircraftDraft,
  planningSteps?: Step[],
  planningIndex?: number
) => {
  const nav = plane.navigation,
    steps = planningSteps ?? nav.steps
  const app = steps === nav.steps ? nav.approach : undefined
  const index = planningIndex ?? Math.max(0, nav.index)
  if (
    (!app && !planningSteps) ||
    app?.phase === 'missed' ||
    (nav.orbit && !planningSteps)
  )
    return
  const step = steps[index],
    next = steps[index + 1]
  if (
    !step?.coordinate ||
    !next?.coordinate ||
    step.flyOver ||
    ![StepType.IF, StepType.TF, StepType.DF, StepType.CF].includes(
      step.type!
    ) ||
    ![StepType.TF, StepType.DF, StepType.CF].includes(next.type!)
  )
    return
  const fix = new LatLon(
    step.coordinate.getLatitude(),
    step.coordinate.getLongitude()
  )
  const after = new LatLon(
    next.coordinate.getLatitude(),
    next.coordinate.getLongitude()
  )
  const finalLeg =
    app &&
    index + 1 === app.mapIndex &&
    index + 1 > app.fafIndex &&
    app.kind !== 'CONVENTIONAL'
  const course = finalLeg
    ? new LatLon(app.finalStart.latitude, app.finalStart.longitude).bearingTo(
        new LatLon(app.threshold.latitude, app.threshold.longitude)
      )
    : next.type === StepType.CF
      ? next.heading
      : fix.bearingTo(after)
  if (course === undefined || !Number.isFinite(course)) return
  const turn = headingDifference(plane.heading, course),
    angle = Math.abs(turn)
  if (angle < 10 || angle > 135) return
  const direction = turn < 0 ? 'L' : 'R'
  if (next.turn_direction && next.turn_direction !== direction) return
  let targetSpeed = plane.speed_target
  if (next.speed_constraint && next.speed_1) {
    targetSpeed =
      next.speed_constraint === 3
        ? Math.min(targetSpeed, next.speed_1)
        : next.speed_constraint === 2
          ? Math.max(targetSpeed, next.speed_1)
          : next.speed_1
  }
  // Account for a speed restriction that takes effect on the outgoing leg.
  const turnSeconds = angle / 3,
    change = targetSpeed - plane.speed
  const changingSeconds = Math.min(turnSeconds, Math.abs(change) / 1.5)
  const meanKnots =
    plane.speed +
    (Math.sign(change) *
      (0.75 * changingSeconds ** 2 +
        Math.abs(change) * (turnSeconds - changingSeconds))) /
      turnSeconds
  const speed = (meanKnots * 1852) / 3600,
    radius = speed / ((3 * Math.PI) / 180)
  const lead = radius * Math.tan((angle * Math.PI) / 360) + speed * 2
  const nextLength = fix.distanceTo(after)
  if (nextLength <= 0 || lead > nextLength * 0.8) return
  const previous = steps[index - 1]?.coordinate
  if (
    previous &&
    lead >
      fix.distanceTo(
        new LatLon(previous.getLatitude(), previous.getLongitude())
      ) *
        0.45
  )
    return
  return {
    fix,
    course,
    direction,
    lead,
    radius,
    distance: plane.getLatLon().distanceTo(fix),
  }
}

export const approachFixAltitudeSatisfied = (
  plane: AircraftDraft,
  step: Step | undefined
) => {
  const a = step?.altitude_1,
    b = step?.altitude_2 ?? a
  if (a === undefined || !step?.altitude_constraint) return true
  // Preserve the approved below-profile entry: maintain level until slope capture.
  if (
    plane.navigation.approach?.holdUntilSlope &&
    step === plane.navigation.steps[0] &&
    plane.fl < a
  )
    return true
  switch (step.altitude_constraint) {
    case 1:
      return Math.abs(plane.fl - a) <= 100
    case 2:
      return plane.fl >= a - 100
    case 3:
      return plane.fl <= a + 100
    case 4:
      return (
        plane.fl >= Math.min(a, b!) - 100 && plane.fl <= Math.max(a, b!) + 100
      )
    default:
      return true
  }
}

/** A fly-by fix already behind an aligned aircraft must not be chased backwards. */
export const approachFixPassed = (
  plane: AircraftDraft,
  step: Step | undefined,
  next: Step | undefined
) => {
  if (
    !step?.coordinate ||
    !next?.coordinate ||
    step.flyOver ||
    ![StepType.IF, StepType.TF, StepType.DF, StepType.CF].includes(
      step.type!
    ) ||
    ![StepType.TF, StepType.DF, StepType.CF].includes(next.type!) ||
    !approachFixAltitudeSatisfied(plane, step)
  )
    return false
  const from = new LatLon(
    step.coordinate.getLatitude(),
    step.coordinate.getLongitude()
  )
  const to = new LatLon(
    next.coordinate.getLatitude(),
    next.coordinate.getLongitude()
  )
  const along = plane.getLatLon().alongTrackDistanceTo(from, to)
  return (
    along > 0 &&
    along < from.distanceTo(to) &&
    Math.abs(plane.getLatLon().crossTrackDistanceTo(from, to)) < 0.1 * 1852 &&
    Math.abs(headingDifference(plane.heading, from.bearingTo(to))) <
      (step.type === StepType.CF ? 5 : 15)
  )
}
