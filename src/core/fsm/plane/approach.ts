import { AtsRoute, RouteType, Step, StepType } from '../../entities/AtsRoute'
import type { AircraftDraft as Plane } from './draft'
import type { Scenario } from '../../entities/Scenario'
import type { Runway } from '../../entities/Runway'
import { LatLon } from '../../../helpers/latlon'
import { headingDifference } from '../../motion'
import { assignProcedure, prepareProcedure } from './navigation'
import { approachTurnLead, approachFixPassed } from './approach-turn'
import { assertRunwaySuitable } from '../../aircraft-types'

export interface ApproachState {
  reversal?: {
    stage: 'slow' | 'outbound-turn' | 'outbound' | 'inbound-turn'
    direction: string
    course: number
    outbound: number
  }
  airport: string
  runway: string
  procedure: string
  transition?: string
  kind: 'ILS' | 'RNAV' | 'CONVENTIONAL'
  phase: 'transition' | 'intercept' | 'localizer' | 'final' | 'missed'
  fafIndex: number
  mapIndex: number
  missedStartIndex: number
  lateralCaptured: boolean
  verticalCaptured: boolean
  verticalMode: 'glideslope' | 'advisory'
  reason?: string
  verticalOverride?: boolean
  descending?: boolean
  lastDescentReportLevel?: number
  holdUntilSlope?: boolean
  threshold: { latitude: number; longitude: number; altitude: number }
  finalStart: { latitude: number; longitude: number; altitude: number }
  glideAngle: number
  missedSteps: Step[]
}
const point = (step: Step) => {
  if (!step.coordinate)
    throw Error(`Missing approach geometry: ${step.identifier}`)
  return new LatLon(
    step.coordinate.getLatitude(),
    step.coordinate.getLongitude()
  )
}
const supportedFinal = (
  scenario: Scenario,
  route: AtsRoute,
  runway: Runway
) => {
  if (route.source) {
    prepareProcedure(route, scenario.waypoints)
    const map = (route.mapFixPos ?? 0) - 1
    if (map < 0 || map >= route.legs.length - 1)
      throw Error('Published MAP/missed boundary is missing')
    const faf =
      route.fafIndex !== undefined && route.fafIndex >= 0
        ? route.fafIndex
        : route.legs.findIndex(
            (s, i) => i < map && s.coordinate && s.altitude_1 !== undefined
          )
    if (faf < 0 || !route.legs[map].coordinate)
      throw Error('Published approach geometry is incomplete')
    const start = point(route.legs[faf]),
      end = point(route.legs[map])
    const thresholdAltitude =
      route.legs[map].glideAltitude ??
      route.legs[map].altitude_1 ??
      (runway.elevationFeet ?? 0) + (runway.thresholdCrossingFeet ?? 0)
    return { faf, map, start, end, thresholdAltitude }
  }
  if (!['I', 'G'].includes(route.type_number ?? ''))
    throw Error('Only ILS/RNAV approaches are supported')
  const map = (route.mapFixPos ?? 0) - 1
  if (!Number.isInteger(map) || map < 1 || map >= route.legs.length - 1)
    throw Error('Missing final/missed boundary')
  prepareProcedure(route, scenario.waypoints) // Validate both final AND missed before accepting clearance.
  if (
    route.legs
      .slice(0, map + 1)
      .some(
        (leg) =>
          ![StepType.IF, StepType.TF, StepType.CF, StepType.DF].includes(
            leg.type!
          )
      )
  )
    throw Error('Unsupported final geometry')
  const faf =
    route.fafIndex ??
    route.legs.findIndex(
      (leg, index) =>
        index < map && leg.sourceFields?.[leg.sourceFields.length - 2] === '2'
    )
  if (faf < 0 || route.legs[faf].altitude_1 === undefined)
    throw Error('Missing FAF/altitude')
  const end = point(route.legs[map]),
    start = point(route.legs[faf])
  if (
    !runway.coordinate1 ||
    end.distanceTo(
      new LatLon(
        runway.coordinate1.getLatitude(),
        runway.coordinate1.getLongitude()
      )
    ) > 185.2
  )
    throw Error('MAP is not a supported runway-threshold final')
  if (start.distanceTo(end) < 1852) throw Error('Final segment too short')
  if (
    runway.elevationFeet === undefined ||
    runway.thresholdCrossingFeet === undefined ||
    !runway.glideAngle ||
    runway.glideAngle < 2 ||
    runway.glideAngle > 4
  )
    throw Error('Missing/invalid runway vertical data')
  const thresholdAltitude = runway.elevationFeet + runway.thresholdCrossingFeet
  if (Math.abs((route.legs[map].altitude_1 ?? -1000) - thresholdAltitude) > 30)
    throw Error('Threshold crossing data disagree')
  if (
    route.type_number === 'I' &&
    (!runway.ilsFrequency || runway.localizerCourse === undefined)
  )
    throw Error('Runway has no ILS data')
  return { faf, map, start, end, thresholdAltitude }
}
export const approachAvailability = (scenario: Scenario) =>
  scenario.atsRoutes
    .filter(
      (route) =>
        route.type === RouteType.FINAL &&
        (route.approachKind || ['I', 'G'].includes(route.type_number ?? ''))
    )
    .flatMap((route) =>
      route.runwayName
        ? [route]
        : scenario.runways.map((runway) =>
            Object.assign(new AtsRoute(), route, { runwayName: runway.name })
          )
    )
    .map((route) => {
      const runway = scenario.runways.find(
        (r) => r.icao === route.icao && r.name === route.runwayName
      )
      let issue: string | undefined
      try {
        if (!runway) throw Error('Runway missing')
        supportedFinal(scenario, route, runway)
      } catch (error) {
        issue = error instanceof Error ? error.message : String(error)
      }
      const transitions = scenario.atsRoutes
        .filter(
          (r) =>
            r.type === RouteType.APPTR &&
            r.icao === route.icao &&
            r.name === route.name &&
            (!r.runwayName || r.runwayName === route.runwayName)
        )
        .flatMap((r) => {
          try {
            prepareProcedure(r, scenario.waypoints)
            return [r.type_number!]
          } catch {
            return []
          }
        })
      return {
        airport: route.icao!,
        runway: route.runwayName!,
        name: route.name,
        kind:
          route.approachKind ??
          (route.type_number === 'I' ? ('ILS' as const) : ('RNAV' as const)),
        available: !issue,
        issue,
        transitions,
      }
    })

export const MAX_APPROACH_DESCENT_FPM = 2500

/** Required average descent to the next published altitude, using distance along remaining fixes. */
export const nextApproachDescent = (
  plane: Plane,
  steps = plane.navigation.steps,
  index = Math.max(0, plane.navigation.index),
  altitude = plane.fl
) => {
  let previous = plane.getLatLon(),
    distance = 0
  for (const step of steps.slice(index)) {
    if (!step.coordinate) continue
    const fix = point(step)
    distance += previous.distanceTo(fix)
    previous = fix
    const target = step.glideAltitude ?? step.altitude_1
    if (target === undefined) continue
    const loss = Math.max(0, altitude - target)
    const lead =
      step === steps[index]
        ? (approachTurnLead(plane, steps, index)?.lead ?? 0)
        : 0
    const minutes =
      (Math.max(0, distance - lead) / 1852 / Math.max(plane.speed, 1)) * 60
    return {
      fix: step.identifier,
      altitude: target,
      rate: loss === 0 ? 0 : minutes > 0 ? loss / minutes : Infinity,
    }
  }
  return undefined
}

export const clearApproach = (
  plane: Plane,
  scenario: Scenario,
  request: { runway: string; procedure?: string; transition?: string },
  confirmed = false,
  recoveryTurns = false
) => {
  if (plane.motion.GROUND || plane.speed <= 0)
    throw Error('Approach requires an airborne aircraft')
  const airport = plane.airp_dest
  if (!airport)
    throw Error('Aircraft destination is required for approach clearance')
  const runway = scenario.runways.find(
    (r) => r.icao === airport && r.name === request.runway
  )
  if (!runway?.landing)
    throw Error('Destination runway is not available for arrivals')
  assertRunwaySuitable(
    plane.profile,
    runway,
    'landing',
    plane.state.landingProfile
  )
  const options = approachAvailability(scenario).filter(
    (o) =>
      o.airport === airport &&
      o.runway === request.runway &&
      o.available &&
      (!request.procedure || o.name === request.procedure)
  )
  if (options.length !== 1)
    throw Error(
      options.length
        ? `Select approach with C ${request.runway} APP ${options.map((o) => o.name).join(' / ')}`
        : 'No executable published approach for this runway/procedure'
    )
  const selected = options[0]
  const final = scenario.atsRoutes.find(
    (r) =>
      r.type === RouteType.FINAL &&
      r.icao === airport &&
      r.name === selected.name &&
      (!r.runwayName || r.runwayName === request.runway)
  )!
  const geometry = supportedFinal(scenario, final, runway)
  let transition: AtsRoute | undefined
  if (request.transition) {
    const matches = scenario.atsRoutes.filter(
      (r) =>
        r.type === RouteType.APPTR &&
        r.icao === airport &&
        r.name === selected.name &&
        (!r.runwayName || r.runwayName === request.runway) &&
        r.type_number === request.transition
    )
    if (matches.length !== 1)
      throw Error('Unknown or ambiguous approach transition')
    transition = matches[0]
    prepareProcedure(transition, scenario.waypoints)
  }
  const prefix = transition ? [...transition.legs] : []
  // Remove the duplicated common fix, retaining the FINAL copy's constraints.
  if (prefix[prefix.length - 1]?.identifier === final.legs[0].identifier)
    prefix.pop()
  const route = Object.assign(new AtsRoute(), final, {
    legs: [...prefix, ...final.legs.slice(0, geometry.map + 1)],
  })
  const steps = prepareProcedure(route, scenario.waypoints)
  const descent = nextApproachDescent(plane, steps, 0)
  if (
    !recoveryTurns &&
    descent &&
    descent.rate > MAX_APPROACH_DESCENT_FPM + 1e-6
  ) {
    plane.pilotRadio.descentRecovery = {
      request: { ...request, procedure: final.name },
      fix: descent.fix,
      altitude: descent.altitude,
    }
    plane.pilotRadio.pendingApproach = undefined
    plane.pilotRadio.turnQuestion = undefined
    return
  }
  plane.pilotRadio.descentRecovery = undefined
  const entry = point(steps[0])
  const turn = headingDifference(
    plane.heading,
    plane.getLatLon().bearingTo(entry)
  )
  if (
    !confirmed &&
    !approachFixPassed(plane, steps[0], steps[1]) &&
    plane.getLatLon().distanceTo(entry) > 92.6 &&
    Math.abs(turn) > 90
  ) {
    plane.pilotRadio.pendingApproach = { ...request }
    plane.pilotRadio.turnQuestion = `Confirm turning ${turn < 0 ? 'left' : 'right'} inbound to ${steps[0].identifier}`
    return
  }
  plane.pilotRadio.pendingApproach = undefined
  plane.pilotRadio.turnQuestion = undefined
  plane.setTargetAltitudeFeet(plane.fl)
  assignProcedure(plane, route, scenario.waypoints)
  plane.runway = runway
  plane.navigation.approach = {
    holdUntilSlope: plane.fl < (steps[0].altitude_1 ?? plane.fl),
    airport,
    runway: request.runway,
    procedure: final.name,
    transition: request.transition,
    kind: selected.kind,
    phase: prefix.length ? 'transition' : 'intercept',
    fafIndex: prefix.length + geometry.faf,
    mapIndex: prefix.length + geometry.map,
    missedStartIndex: 0,
    lateralCaptured: false,
    verticalCaptured: false,
    verticalMode: selected.kind === 'ILS' ? 'glideslope' : 'advisory',
    threshold: {
      latitude: geometry.end.lat,
      longitude: geometry.end.lon,
      altitude: geometry.thresholdAltitude,
    },
    finalStart: {
      latitude: geometry.start.lat,
      longitude: geometry.start.lon,
      altitude:
        final.legs[geometry.faf].glideAltitude ??
        final.legs[geometry.faf].altitude_1!,
    },
    glideAngle: final.glideAngle ?? runway.glideAngle ?? 3,
    missedSteps: prepareProcedure(
      Object.assign(new AtsRoute(), final, {
        legs: final.legs.slice(geometry.map + 1),
      }),
      scenario.waypoints
    ),
  }
  plane.actor.send({ type: 'Approach Cleared' })
}

/** Early GA keeps the remaining final lateral path to MAP before any published missed turn. */
export const goAround = (plane: Plane, reason = 'ATC go-around') => {
  const nav = plane.navigation,
    app = nav.approach
  if (
    !app ||
    app.phase === 'missed' ||
    (nav.index < app.fafIndex && reason !== 'traffic on runway')
  )
    throw Error(
      'Go-around requires an active final approach; use vectors to cancel a transition'
    )
  const bridge = nav.completed
    ? []
    : nav.steps.slice(Math.max(0, nav.index), app.mapIndex + 1).map((source) =>
        Object.assign(new Step(), source, {
          altitude_constraint: 0,
          speed_constraint: 0,
        })
      )
  const route = Object.assign(new AtsRoute(), nav.route, {
    legs: [...bridge, ...app.missedSteps],
  })
  const firstAltitude = app.missedSteps.find(
    (leg) => leg.altitude_1 && leg.altitude_constraint
  )?.altitude_1
  if (firstAltitude === undefined)
    throw Error('Missed approach has no climb altitude')
  assignProcedure(plane, route)
  plane.navigation.approach = {
    ...app,
    phase: 'missed',
    verticalOverride: false,
    reason,
    lateralCaptured: false,
    verticalCaptured: false,
    mapIndex: bridge.length - 1,
    missedStartIndex: bridge.length,
  }
  plane.setTargetAltitudeFeet(Math.max(plane.fl, firstAltitude))
  const operations = plane.motion.operations
  operations.control = 'local'
  operations.responsibility = 'local'
  if (operations.handoff) operations.handoff.accepted = true
  operations.clearance.permissions.landing = false
  plane.pilotRadio.awaitingCheckIn = false
  plane.pilotRadio.awaitingReply = undefined
  plane.pilotRadio.descentReports = []
  plane.pilotRadio.interceptReports = [
    `going around, ${reason}, flying missed approach, request instructions`,
  ]
  plane.actor.send({ type: 'Go Around' })
}

export const updateApproach = (plane: Plane) => {
  const nav = plane.navigation,
    app = nav.approach
  if (!app || nav.orbit || app.reversal) return
  if (app.phase === 'missed') {
    if (nav.completed)
      app.reason =
        'Published missed approach complete; further instructions required'
    return
  }
  if (
    !app.verticalOverride &&
    !app.verticalCaptured &&
    nav.index <= app.fafIndex
  ) {
    const descent = nextApproachDescent(plane)
    if (descent && descent.rate > MAX_APPROACH_DESCENT_FPM + 1e-6) {
      plane.pilotRadio.descentRecovery = {
        request: {
          runway: app.runway,
          procedure: app.procedure,
          transition: app.transition,
        },
        fix: descent.fix,
        altitude: descent.altitude,
        resumeIndex: nav.index,
      }
      app.verticalOverride = true
      app.descending = false
      plane.setTargetAltitudeFeet(plane.fl)
    }
  }
  if (!plane.runway?.landing && nav.index >= app.fafIndex) {
    goAround(plane, 'Arrival runway closed')
    return
  }
  if (nav.issue) {
    app.reason = nav.issue
    if (
      nav.issue.startsWith('Unable to intercept') &&
      nav.index <= app.fafIndex
    )
      return
    if (nav.index >= app.fafIndex) goAround(plane, nav.issue)
    return
  }
  if (nav.completed) {
    if (plane.state.operations.clearance.permissions.landing) return
    goAround(plane, 'MAP reached; landing is not cleared/modelled')
    return
  }
  if (nav.index < app.fafIndex) return
  if (app.kind === 'CONVENTIONAL') {
    app.phase = 'final'
    plane.send({ type: 'Approach Final' })
    return
  }
  const start = new LatLon(app.finalStart.latitude, app.finalStart.longitude),
    end = new LatLon(app.threshold.latitude, app.threshold.longitude)
  const cross = Math.abs(plane.getLatLon().crossTrackDistanceTo(start, end))
  const heading = start.bearingTo(end)
  app.lateralCaptured =
    cross < 185.2 && Math.abs(headingDifference(plane.heading, heading)) < 5
  const pathAltitude = altitudeOnPath(plane, plane.latitude, plane.longitude)
  if (app.lateralCaptured) {
    app.phase = app.kind === 'ILS' ? 'localizer' : 'intercept'
    if (
      !app.verticalOverride &&
      plane.fl <= pathAltitude + 60 &&
      plane.fl >= pathAltitude - 80
    )
      app.verticalCaptured = true
    if (app.verticalCaptured) {
      app.phase = 'final'
      if (plane.motion.PHASE !== 'Final')
        plane.actor.send({ type: 'Approach Final' })
    }
  } else if (app.verticalCaptured) {
    app.verticalCaptured = false
    app.phase = 'intercept'
    app.reason = 'Final course lost; vertical capture suspended'
    plane.setTargetAltitudeFeet(plane.fl)
  }
}
const altitudeOnPath = (plane: Plane, latitude: number, longitude: number) => {
  const app = plane.navigation.approach!
  const start = new LatLon(app.finalStart.latitude, app.finalStart.longitude),
    end = new LatLon(app.threshold.latitude, app.threshold.longitude)
  const here = new LatLon(latitude, longitude)
  const remaining = Math.max(
    0,
    start.distanceTo(end) - here.alongTrackDistanceTo(start, end)
  )
  if (app.kind === 'ILS')
    return (
      app.threshold.altitude +
      (remaining * Math.tan((app.glideAngle * Math.PI) / 180)) / 0.3048
    )
  return (
    app.threshold.altitude +
    Math.min(1, remaining / start.distanceTo(end)) *
      (app.finalStart.altitude - app.threshold.altitude)
  )
}
export const approachAltitude = (
  plane: Plane,
  motion: { latitude: number; longitude: number; FL: number },
  seconds: number
) => {
  const app = plane.navigation.approach
  if (
    !app ||
    plane.navigation.issue ||
    plane.navigation.orbit ||
    app.reversal ||
    app.phase === 'missed' ||
    app.verticalOverride
  )
    return motion.FL
  let target = plane.fl
  if (app.verticalCaptured && app.lateralCaptured) {
    target = Math.min(
      plane.fl,
      altitudeOnPath(plane, motion.latitude, motion.longitude)
    )
  } else {
    const step = plane.navigation.steps[Math.max(0, plane.navigation.index)]
    if (
      !app.holdUntilSlope &&
      (plane.navigation.index <= app.fafIndex || app.kind === 'CONVENTIONAL') &&
      step?.coordinate &&
      step.altitude_1 !== undefined
    ) {
      const lead = approachTurnLead(plane)?.lead ?? 0
      const secondsToFix =
        (Math.max(0, plane.getLatLon().distanceTo(point(step)) - lead) /
          1852 /
          Math.max(plane.speed, 1)) *
        3600
      target =
        plane.fl -
        Math.max(0, plane.fl - (step.glideAltitude ?? step.altitude_1)) *
          Math.min(
            1,
            seconds /
              Math.max(
                seconds,
                secondsToFix,
                plane.navigation.index === 0 && secondsToFix < seconds ? 60 : 0
              )
          )
    }
  }
  target = Math.max(
    target,
    plane.fl - (MAX_APPROACH_DESCENT_FPM * seconds) / 60
  )
  const delta = target - plane.fl
  const altitude = Math.max(app.threshold.altitude, target)
  const leavingLevel = Math.round(plane.fl / 100)
  // Capture corrections can alternate level/descent ticks at the same altitude.
  // Report a new departure level, rather than repeating the same announcement.
  if (
    delta < -0.001 &&
    !app.descending &&
    app.lastDescentReportLevel !== leavingLevel
  ) {
    plane.pilotRadio.descentReports.push(
      `Leaving now flight level ${leavingLevel}, cleared for the approach`
    )
    app.lastDescentReportLevel = leavingLevel
  }
  app.descending = delta < -0.001
  if (delta === 0) {
    plane.actor.send({ type: 'Level' })
    return altitude
  }
  plane.actor.send({
    type: delta > 0 ? 'Climb' : 'Descent',
    ROC: seconds ? (delta * 60) / seconds : 0,
    TARGET_FL: app.threshold.altitude,
  })
  return altitude
}
