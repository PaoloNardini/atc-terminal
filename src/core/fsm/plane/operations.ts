import { advanceLanding, validateLandingProfile } from './landing'
import {
  arrivalReleaseBounds,
  assertArrivalReleaseAltitude,
} from '../../arrival-release'
import { resolveFlightPlan } from '../../flight-plan'
import type { AircraftDraft } from './draft'
import type { AircraftAction } from '../../commands'
import type { Scenario } from '../../entities/Scenario'
import { AtsRoute, Step, StepType } from '../../entities/AtsRoute'
import { LatLon } from '../../../helpers/latlon'
import { assertRunwaySuitable } from '../../aircraft-types'
import { Coordinate } from '../../valueObjects/Coordinate'
import {
  assignProcedure,
  directTo,
  planeHoldingPattern,
  planeInterceptRadial,
  prepareProcedure,
} from './navigation'
import {
  clearApproach,
  goAround,
  nextApproachDescent,
  MAX_APPROACH_DESCENT_FPM,
} from './approach'
import { routeLimit, type Coordination } from './contracts'
const passedHandoffFix = (plane: AircraftDraft) => {
  const fix = plane.state.operations.handoff?.fix
  const index = plane.navigation.steps.findIndex(
    (step) => step.identifier === fix
  )
  return (
    !!fix &&
    index >= 0 &&
    (plane.navigation.index > index || plane.navigation.completed)
  )
}
const acceptHandoff = (plane: AircraftDraft) => {
  const c = plane.state,
    ops = c.operations
  const resumeProfile = !!ops.handoff && !ops.handoff.accepted
  ops.control = 'local'
  ops.responsibility = 'local'
  if (ops.handoff) {
    ops.handoff.accepted = true
    ops.handoff.readyRequested = false
  }
  c.pilotRadio.awaitingCheckIn = !c.pilotRadio.checkInSent
  // A leg may have sequenced while the previous controller held the release level.
  const step = c.navigation.steps[Math.max(0, c.navigation.index)]
  if (
    resumeProfile &&
    !c.GROUND &&
    !c.navigation.approach &&
    step?.altitude_1 !== undefined &&
    step.altitude_constraint
  ) {
    const a = step.altitude_1,
      b = step.altitude_2 ?? a
    plane.setTargetAltitudeFeet(
      step.altitude_constraint === 3
        ? Math.min(c.FL, a)
        : step.altitude_constraint === 4
          ? Math.max(Math.min(a, b), Math.min(Math.max(a, b), c.FL))
          : a
    )
  }
}
const numeric = (n: number, max: number) => {
  if (!Number.isFinite(n) || n < 0 || n > max)
    throw Error(`Value must be between 0 and ${max}`)
  return n
}
const resolveFix = (scenario: Scenario, name: string) => {
  const exact = scenario.waypoints[name],
    matches = Object.values(scenario.waypoints).filter(
      (w) => w.label === name || w.name === name
    )
  if (!exact && matches.length !== 1)
    throw Error(
      matches.length
        ? `Waypoint ${name} is ambiguous`
        : `Waypoint ${name} not found`
    )
  return exact ?? matches[0]
}
// Simulator fallback only: this is not an extra instruction in the radio clearance.
const internalHold = (
  plane: AircraftDraft,
  scenario: Scenario,
  fix: string,
  coordinate: Coordinate
) => {
  const target = new LatLon(coordinate.getLatitude(), coordinate.getLongitude())
  const geometry = scenario.publishedHolds.find(
    (h) =>
      h.fix === fix &&
      target.distanceTo(
        new LatLon(h.coordinate.getLatitude(), h.coordinate.getLongitude())
      ) < 185.2
  )
  return {
    fix,
    coordinate,
    inbound: geometry?.inbound ?? plane.getLatLon().bearingTo(target),
    direction: geometry?.direction ?? ('R' as const),
    legNm: geometry?.legNm,
    legMinutes: geometry?.legMinutes ?? (geometry?.legNm ? undefined : 1),
    altitude: plane.fl_cleared,
  }
}
export const executeClearance = (
  plane: AircraftDraft,
  action: AircraftAction,
  scenario: Scenario,
  now: number
) => {
  const c = plane.state,
    ops = c.operations,
    clearance = ops.clearance,
    previous = c.navigation.approach
  if (ops.control !== 'local' && action.type !== 'release')
    throw Error(
      'Aircraft is on another frequency; accept release with REL before issuing instructions'
    )
  const administrative = [
    'release',
    'handoff',
    'squawk',
    'identify',
    'continue',
    'maintain',
    'roger',
    'correction',
  ].includes(action.type)
  if (
    c.GROUND &&
    ['Hold', 'GroundTransit', 'AtGate', 'LinedUp'].includes(c.PHASE) &&
    !['takeoff', 'lineup', 'procedure', 'altitude', 'speed'].includes(
      action.type
    ) &&
    !administrative
  )
    throw Error(
      'Aircraft is at the holding point; issue TAKEOFF before flight instructions'
    )
  if (action.type === 'procedure') c.pilotRadio.descentRecovery = undefined
  switch (action.type) {
    case 'roger':
      if (
        c.pilotRadio.awaitingReply?.kind === 'request' ||
        c.pilotRadio.pendingApproach ||
        c.pilotRadio.descentRecovery
      )
        throw Error(
          'Pilot is requesting instructions or confirmation; issue the appropriate clearance'
        )
      c.pilotRadio.awaitingReply = undefined
      c.pilotRadio.awaitingCheckIn = false
      c.pilotRadio.lastCommand = now
      return
    case 'confirm':
      if (!c.pilotRadio.pendingApproach)
        throw Error('No approach turn awaiting confirmation')
      clearApproach(plane, scenario, c.pilotRadio.pendingApproach, true)
      break
    case 'correction':
      c.pilotRadio.pendingApproach = undefined
      c.pilotRadio.turnQuestion = undefined
      c.pilotRadio.descentRecovery = undefined
      break
    case 'release':
      if (
        ops.handoff &&
        !ops.handoff.offered &&
        !(!c.isDeparting && passedHandoffFix(plane))
      ) {
        ops.handoff.readyRequested = true
        ops.handoff.readyAt ??= now + 120
        c.pilotRadio.lastCommand = now
        return
      }
      if (ops.handoff && ops.handoff.revision !== clearance.revision)
        throw Error('Handoff offer is stale')
      acceptHandoff(plane)
      break
    case 'handoff':
      if (c.GROUND)
        throw Error(
          'Cannot transfer runway responsibility while aircraft is on the ground'
        )
      if (
        ops.plan &&
        !ops.plan.complete &&
        !(c.isDeparting && action.station === 'ATC')
      )
        throw Error('Receiving controller cannot accept an unresolved IFR plan')
      ops.control = action.station === 'TWR' ? 'tower' : 'enroute'
      ops.responsibility = 'transferred'
      break
    case 'squawk':
      if (!/^[0-7]{4}$/.test(action.code))
        throw Error('Squawk must be four octal digits (0–7)')
      c.squawk = action.code
      break
    case 'identify':
      c.identifiedUntil = now + 18
      break
    case 'continue':
    case 'maintain':
      if (c.navigation.issue || c.navigation.completed)
        throw Error('No executable remaining clearance; issue new instructions')
      if (c.navigation.mode === 'hold' && c.pilotRadio.holding)
        c.pilotRadio.holding.requestAfterCircuit =
          c.navigation.holding.completedCircuits + 1
      break
    case 'lineup':
      if (!c.GROUND || c.PHASE !== 'Hold' || !c.runway?.takeoff)
        throw Error('Aircraft is not ready to line up')
      assertRunwaySuitable(plane.profile, c.runway, 'takeoff')
      clearance.permissions.lineup = true
      c.PHASE = 'LinedUp'
      break
    case 'takeoff': {
      if (
        !c.GROUND ||
        !['Hold', 'LinedUp'].includes(c.PHASE) ||
        !c.runway?.takeoff
      )
        throw Error(
          'Aircraft is not awaiting takeoff on an available departure runway'
        )
      const altitude =
        clearance.altitude ??
        c.navigation.steps.find((s) => s.altitude_1 !== undefined)?.altitude_1
      if (altitude === undefined || altitude <= c.groundElevation)
        throw Error('Assign a departure altitude before takeoff')
      assertRunwaySuitable(plane.profile, c.runway, 'takeoff')
      clearance.permissions.lineup = clearance.permissions.takeoff = true
      c.latitude = c.runway.coordinate1!.getLatitude()
      c.longitude = c.runway.coordinate1!.getLongitude()
      c.HDG = c.TARGET_HDG = c.runway.heading!.degrees!
      c.ROT = 0
      c.PHASE = 'Take-Off-Run'
      c.ROC = 0
      c.TARGET_FL = c.FL
      c.TARGET_KTS = Math.max(c.V2 + 30, clearance.speed ?? 180)
      break
    }
    case 'land':
      if (!c.landingProfile)
        throw Error(
          'Landing profile is awaiting confirmation; approach and published missed procedures remain available'
        )
      validateLandingProfile(c.landingProfile)
      if (
        !c.navigation.approach ||
        c.navigation.approach.phase === 'missed' ||
        !c.runway?.landing
      )
        throw Error(
          'Landing requires an assigned active approach and open runway'
        )
      assertRunwaySuitable(
        plane.profile,
        c.runway!,
        'landing',
        c.landingProfile
      )
      clearance.permissions.landing = true
      clearance.speed = Math.min(
        c.TARGET_KTS || plane.profile.landingSpeedKnots,
        plane.profile.landingSpeedKnots
      )
      plane.setSpeedKts(clearance.speed)
      break
    case 'approach':
      clearApproach(plane, scenario, action)
      if (!c.pilotRadio.descentRecovery) clearance.permissions.landing = false
      break
    case 'descentTurns': {
      if (c.GROUND || plane.speed <= 0)
        throw Error('360 turns require an airborne aircraft')
      const altitude = numeric(action.feet, 99900)
      if (altitude >= plane.fl)
        throw Error('360 descent clearance must specify a lower flight level')
      if (c.navigation.orbit)
        throw Error(
          '360 descent turns are already active; use vectors to cancel'
        )
      const recovery = c.pilotRadio.descentRecovery
      if (recovery) {
        if (recovery.resumeIndex === undefined)
          clearApproach(plane, scenario, recovery.request, true, true)
        const descent = nextApproachDescent(
          plane,
          undefined,
          undefined,
          altitude
        )
        if (descent && descent.rate > MAX_APPROACH_DESCENT_FPM + 1e-6)
          throw Error(
            'Cleared level is too high to resume the approach within 2500 ft/min'
          )
        if (c.navigation.approach) {
          c.navigation.approach.verticalOverride = false
          c.navigation.approach.descending = false
        }
      }
      const previousMode = c.navigation.mode as Exclude<
        typeof c.navigation.mode,
        'orbit'
      >
      c.navigation.orbit = {
        previousMode,
        altitude,
        resumeHeading: c.TARGET_HDG,
        remainingDegrees: 360,
        completedCircuits: 0,
      }
      c.navigation.mode = 'orbit'
      c.pilotRadio.descentRecovery = undefined
      c.pilotRadio.pendingApproach = undefined
      c.pilotRadio.turnQuestion = undefined
      clearance.altitude = altitude
      clearance.speed = plane.profile.approachSpeedKnots
      plane.setSpeedKts(clearance.speed)
      clearance.permissions.landing = false
      plane.setTargetAltitudeFeet(altitude)
      break
    }
    case 'goaround':
      goAround(plane)
      clearance.permissions.landing = false
      break
    case 'heading':
      c.pilotRadio.interceptReports = []
      c.PHASE = 'Cruise'
      clearance.route = undefined
      clearance.limit = undefined
      clearance.fallback = undefined
      plane.vectorToHeading(
        numeric(action.heading, 360) % 360,
        action.direction
      )
      break
    case 'speed':
      plane.setSpeedKts(numeric(action.knots, 999))
      clearance.speed = action.knots
      break
    case 'altitude':
      if (c.navigation.orbit) {
        if (action.feet >= plane.fl)
          throw Error(
            'During descent turns specify a lower level, or use vectors to cancel'
          )
        c.navigation.orbit.altitude = action.feet
        c.pilotRadio.descentRecovery = undefined
      }
      clearance.altitude = numeric(action.feet, 99900)
      if (c.navigation.mode === 'hold' && c.pilotRadio.holding)
        c.pilotRadio.holding.requestAfterCircuit =
          c.navigation.holding.completedCircuits + 1
      if (clearance.fallback) {
        const fallback = { ...clearance.fallback, altitude: action.feet }
        validateFallback(fallback)
        clearance.fallback = fallback
      }
      if (!c.GROUND) plane.setTargetAltitudeFeet(action.feet)
      if (
        c.navigation.approach &&
        !c.navigation.orbit &&
        c.navigation.approach.phase !== 'missed'
      ) {
        c.navigation.approach.verticalOverride = true
        c.navigation.approach.verticalCaptured = false
        c.navigation.approach.reason =
          'ATC altitude overrides approach vertical guidance'
      }
      break
    case 'direct': {
      const fix = resolveFix(scenario, action.waypoint)
      clearance.route = undefined
      clearance.limit = fix.label
      clearance.fallback = internalHold(
        plane,
        scenario,
        fix.label,
        new Coordinate(fix.latitude, fix.longitude)
      )
      c.PHASE = 'Cruise'
      directTo(plane, fix)
      break
    }
    case 'procedure': {
      const routes = scenario.atsRoutes.filter(
        (r) =>
          !['APPTR', 'ATS'].includes(r.type ?? '') &&
          r.name === action.name &&
          (!action.variant || r.name2 === action.variant)
      )
      if (routes.length !== 1)
        throw Error(
          routes.length
            ? `Procedure ${action.name} is ambiguous`
            : `Procedure ${action.name} not found`
        )
      const route = routes[0]
      if (route.type !== 'FINAL') {
        const runway =
          route.runwayName && route.runwayName !== 'ALL'
            ? scenario.runways.find(
                (r) => r.icao === route.icao && r.name === route.runwayName
              )
            : c.runway
        if (route.runwayName && route.runwayName !== 'ALL' && !runway)
          throw Error('Procedure runway not found')
        if (runway)
          assertRunwaySuitable(
            plane.profile,
            runway,
            route.type === 'SID' ? 'takeoff' : 'landing',
            c.landingProfile
          )
      }
      if (route.type === 'FINAL')
        clearApproach(plane, scenario, {
          runway: route.runwayName ?? c.runway?.name ?? '',
          procedure: route.name,
        })
      else {
        if (ops.plan) {
          const previousPlan = ops.plan
          const plan = resolveFlightPlan(
            previousPlan.origin,
            previousPlan.destination,
            route,
            scenario.remoteTerminals[
              c.isDeparting ? previousPlan.destination : previousPlan.origin
            ],
            scenario.airwayNetwork
          )
          if (previousPlan.complete && !plan.complete)
            throw Error(plan.issue ?? 'Revised IFR plan is incomplete')
          ops.plan = { ...plan, revision: previousPlan.revision + 1 }
        }
        assignProcedure(plane, route, scenario.waypoints)
        const limit = [...route.legs].reverse().find((step) => step.coordinate)
        clearance.fallback = limit?.coordinate
          ? internalHold(plane, scenario, limit.identifier, limit.coordinate)
          : undefined
        clearance.route = route
        clearance.limit = routeLimit(route.legs)
        c.PHASE = c.GROUND ? c.PHASE : route.type === 'SID' ? 'SID' : 'STAR'
      }
      break
    }
    case 'radial':
      planeInterceptRadial(
        plane,
        resolveFix(scenario, action.waypoint),
        numeric(action.radial, 360) % 360,
        action.inbound
      )
      break
    case 'hold':
      c.PHASE = 'Holding'
      clearance.limit = action.waypoint
      clearance.route = undefined
      clearance.fallback = undefined
      planeHoldingPattern(
        plane,
        resolveFix(scenario, action.waypoint),
        numeric(action.radial, 360) % 360,
        10,
        'R'
      )
      clearance.speed = plane.speed_target
      break
  }
  if (
    (action.type === 'approach' ||
      action.type === 'procedure' ||
      action.type === 'confirm') &&
    c.pilotRadio.descentRecovery
  )
    return
  if (
    ['heading', 'direct', 'radial', 'hold', 'goaround'].includes(action.type) ||
    (action.type === 'procedure' && !c.pilotRadio.descentRecovery)
  ) {
    c.pilotRadio.descentRecovery = undefined
    c.pilotRadio.pendingApproach = undefined
    c.pilotRadio.turnQuestion = undefined
  }
  if (previous && !c.navigation.approach) {
    if (previous.verticalCaptured && !previous.verticalOverride)
      plane.setTargetAltitudeFeet(c.FL)
    plane.send({ type: 'Approach Cancelled' })
  }
  if (c.navigation.approach && !c.pilotRadio.pendingApproach)
    clearance.permissions.approach = true
  if (!administrative) {
    clearance.revision++
    clearance.issuer = 'local'
    clearance.issuedAt = now
    clearance.status = action.type === 'hold' ? 'holding' : 'executing'
  }
  ops.events.push({
    at: now,
    revision: clearance.revision,
    kind: 'clearance',
    message: action.type,
  })
  ops.events = ops.events.slice(-40)
  ops.issue = undefined
  c.pilotRadio.awaitingReply = undefined
  c.pilotRadio.lastCommand = now
  c.pilotRadio.awaitingCheckIn =
    action.type === 'release' &&
    ops.control === 'local' &&
    !c.pilotRadio.checkInSent
}
export const coordinateClearance = (
  plane: AircraftDraft,
  amendment: Coordination,
  scenario: Scenario,
  now: number
) => {
  const c = plane.state,
    ops = c.operations,
    clearance = ops.clearance
  if (ops.control === 'local')
    throw Error(
      'Use operational clearances while responsible for this aircraft'
    )
  if (amendment.expectedRevision !== clearance.revision)
    throw Error('Clearance changed; refresh the strip before coordinating')
  if (
    !amendment.route &&
    !amendment.runway &&
    !amendment.fix &&
    amendment.altitude === undefined &&
    amendment.speed === undefined &&
    !amendment.fallback
  )
    throw Error('No coordination changes supplied')
  const runway = amendment.runway
    ? scenario.runways.find(
        (r) =>
          r.icao === (c.schedule?.airport ?? c.runway?.icao) &&
          r.name === amendment.runway
      )
    : c.runway
  if (!runway) throw Error('Coordinated runway not found')
  assertRunwaySuitable(
    plane.profile,
    runway,
    c.isDeparting ? 'takeoff' : 'landing',
    c.landingProfile
  )
  const route = amendment.route ?? clearance.route
  if (!route) throw Error('Coordinated route is required')
  if (route.icao && route.icao !== (c.schedule?.airport ?? c.runway?.icao))
    throw Error('Procedure belongs to another airport')
  if (route.type !== (c.isDeparting ? 'SID' : 'STAR'))
    throw Error('Procedure direction does not match flight plan')
  prepareProcedure(route, scenario.waypoints)
  if (
    route.runwayName &&
    route.runwayName !== 'ALL' &&
    route.runwayName !== runway.name
  )
    throw Error('Procedure is not applicable to this runway')
  const handoffFix = amendment.fix ?? ops.handoff?.fix
  const fix = handoffFix ? resolveFix(scenario, handoffFix) : undefined
  if (
    fix &&
    !route.legs.some(
      (s) =>
        s.identifier === fix.label &&
        s.coordinate &&
        new LatLon(
          s.coordinate.getLatitude(),
          s.coordinate.getLongitude()
        ).distanceTo(new LatLon(fix.latitude, fix.longitude)) < 185.2
    )
  )
    throw Error('Handoff fix must be on the coordinated route')
  const altitude = amendment.altitude ?? clearance.altitude,
    speed = amendment.speed ?? clearance.speed
  if (
    altitude !== undefined &&
    (!Number.isFinite(altitude) || altitude < runway.elevationFeet!)
  )
    throw Error('Invalid coordinated altitude')
  if (speed !== undefined) {
    numeric(speed, 999)
    if (speed === 0) throw Error('Airborne clearance requires positive speed')
  }
  const releaseBounds = !c.isDeparting
    ? arrivalReleaseBounds(
        scenario.airports.find((airport) => airport.icao === runway.icao),
        handoffFix
          ? route.legs.find((step) => step.identifier === handoffFix)
          : route.legs.find((step) => step.coordinate),
        runway.elevationFeet
      )
    : undefined
  if (releaseBounds && altitude !== undefined)
    assertArrivalReleaseAltitude(altitude, releaseBounds)
  const fallback = amendment.fallback ?? clearance.fallback
  if (!fallback)
    throw Error('A finite clearance requires an explicit holding fallback')
  if (fallback && fallback.fix !== routeLimit(route.legs))
    throw Error(
      'Provide a compatible pre-cleared holding fallback for the new limit'
    )
  validateFallback(fallback)
  const limitStep = [...route.legs].reverse().find((s) => s.coordinate)
  if (
    !limitStep?.coordinate ||
    new LatLon(
      limitStep.coordinate.getLatitude(),
      limitStep.coordinate.getLongitude()
    ).distanceTo(
      new LatLon(
        fallback.coordinate.getLatitude(),
        fallback.coordinate.getLongitude()
      )
    ) > 185.2
  )
    throw Error('Holding fallback location does not match the clearance limit')
  if (!c.GROUND && fix && c.KTS > 0) {
    const available =
      (plane.getLatLon().distanceTo(new LatLon(fix.latitude, fix.longitude)) /
        1852 /
        c.KTS) *
      3600
    const vertical =
      altitude === undefined
        ? 0
        : (Math.max(0, Math.abs(c.FL - altitude) - 500) / 2000) * 60
    const acceleration =
      speed === undefined ? 0 : Math.max(0, Math.abs(c.KTS - speed) - 10) / 1.5
    if (Math.max(vertical, acceleration) > available)
      throw Error(
        'Handoff level/speed cannot be reached at this fix under the training profile'
      )
  }
  if (
    fallback.maximumSpeed !== undefined &&
    speed !== undefined &&
    speed > fallback.maximumSpeed
  )
    throw Error('Speed exceeds the fallback holding limit')
  const limit = route.legs.find((s) => s.identifier === handoffFix)
  if (
    limit &&
    altitude !== undefined &&
    !restrictionSatisfied(
      altitude,
      limit.altitude_constraint,
      limit.altitude_1,
      limit.altitude_2,
      500
    )
  )
    throw Error('Handoff level conflicts with the published fix constraint')
  let plan = ops.plan
  if (amendment.route && plan) {
    plan = resolveFlightPlan(
      plan.origin,
      plan.destination,
      route,
      scenario.remoteTerminals[c.isDeparting ? plan.destination : plan.origin],
      scenario.airwayNetwork
    )
    if (ops.plan?.complete && !plan.complete)
      throw Error(plan.issue ?? 'Revised IFR plan is incomplete')
    plan = { ...plan, revision: ops.plan!.revision + 1 }
  }
  plane.runway = runway
  if (amendment.route) {
    assignProcedure(plane, route, scenario.waypoints)
    ops.plan = plan
  }
  if (altitude !== undefined && !c.GROUND) plane.setTargetAltitudeFeet(altitude)
  if (speed !== undefined && !c.GROUND) plane.setSpeedKts(speed)
  c.pilotRadio.awaitingReply = undefined
  c.pilotRadio.proposal = undefined
  ops.issue = undefined
  Object.assign(clearance, {
    route,
    altitude,
    speed,
    limit: routeLimit(route.legs),
    fallback,
    revision: clearance.revision + 1,
    issuedAt: now,
    issuer: ops.control,
    status: 'executing',
  })
  ops.handoff = {
    revision: clearance.revision,
    fix: handoffFix,
    minimumAltitude: releaseBounds?.minimum,
    maximumAltitude: Number.isFinite(releaseBounds?.maximum)
      ? releaseBounds?.maximum
      : undefined,
    altitude,
    speed,
    readyRequested: ops.handoff?.readyRequested,
    readyAt: ops.handoff?.readyAt,
    offered: false,
    accepted: false,
  }
  ops.events.push({
    at: now,
    revision: clearance.revision,
    kind: 'coordination',
    message: 'Background controller applied coordinated clearance',
  })
  ops.events = ops.events.slice(-40)
}
export const advanceLifecycle = (
  plane: AircraftDraft,
  seconds: number,
  now: number,
  runwayAvailable: boolean
) => {
  const c = plane.state,
    ops = c.operations,
    clearance = ops.clearance,
    nav = c.navigation,
    app = nav.approach
  if (c.PHASE === 'Take-Off-Run' && c.KTS >= c.V2) {
    c.contact = 'airborne'
    c.GROUND = false
    c.PHASE = 'Take-Off'
    plane.setTargetAltitudeFeet(
      clearance.altitude ??
        nav.steps.find((s) => s.altitude_1 !== undefined)?.altitude_1 ??
        c.FL
    )
  } else if (c.PHASE === 'Take-Off' && c.FL > c.groundElevation && c.KTS > c.V2)
    c.PHASE = 'SID'
  if (app?.phase === 'final' && !c.GROUND) c.PHASE = 'Final'
  if (app?.phase === 'missed') c.PHASE = 'Missed'
  if (!nav.orbit && c.landingStage !== 'rollout')
    advanceLanding(plane, runwayAvailable)
  const wasVacated = c.PHASE === 'RunwayVacated'
  if (c.PHASE === 'Landing' && c.KTS === 0) {
    c.PHASE = 'RunwayVacated'
    c.landingStage = undefined
    clearance.permissions.landing = false
  }
  if (wasVacated && seconds > 0) c.PHASE = 'Completed'
  // The receiving ATC owns a released departure beyond its last local cleared fix.
  // Its onward route is outside this simulation; do not require a published hold or
  // synthesize a route to the remote destination before allowing the transfer.
  if (
    c.isDeparting &&
    ops.control === 'enroute' &&
    ops.responsibility === 'transferred' &&
    (nav.completed || (clearance.status === 'holding' && nav.holding.entered))
  ) {
    c.PHASE = 'Completed'
    ops.issue = undefined
    return
  }
  if (nav.completed && !app && !nav.orbit) {
    if (clearance.fallback && clearance.status !== 'holding') {
      const h = clearance.fallback
      const step = Object.assign(new Step(), {
        type: StepType.HM,
        identifier: h.fix,
        coordinate: h.coordinate,
        heading: h.inbound,
        legMinutes: h.legMinutes,
        leg_distance: h.legNm,
        turn_direction: h.direction,
      })
      assignProcedure(
        plane,
        Object.assign(new AtsRoute(), { name: `HOLD ${h.fix}`, legs: [step] })
      )
      plane.setTargetAltitudeFeet(h.altitude)
      clearance.status = 'holding'
      c.PHASE = 'Holding'
    } else if (!clearance.fallback) {
      clearance.status = 'requesting'
      ops.issue = 'Onward clearance and pre-cleared holding authority required'
    }
  }
  if (ops.handoff && !ops.handoff.accepted && ops.control !== 'local') {
    const h = ops.handoff,
      fix = h.fix
        ? clearance.route?.legs.find((s) => s.identifier === h.fix)?.coordinate
        : undefined
    // Departure transfer happens at the holding point, before airborne targets
    // can be flown. Incoming airborne flights must meet their coordinated terms.
    h.offered =
      h.offered ||
      (c.isDeparting
        ? c.PHASE === 'Hold'
        : (h.altitude === undefined || Math.abs(c.FL - h.altitude) <= 500) &&
          (h.minimumAltitude === undefined || c.FL >= h.minimumAltitude) &&
          (h.maximumAltitude === undefined || c.FL <= h.maximumAltitude) &&
          (h.speed === undefined || Math.abs(c.KTS - h.speed) <= 10) &&
          (!h.fix ||
            passedHandoffFix(plane) ||
            (!!fix &&
              plane
                .getLatLon()
                .distanceTo(
                  new LatLon(fix.getLatitude(), fix.getLongitude())
                ) <= 1852)))
    if (h.offered && h.offeredAt === undefined) {
      h.offeredAt = now
      if (!c.pilotRadio.checkInSent) c.pilotRadio.awaitingCheckIn = true
    }
    const coordinated =
      h.readyRequested &&
      now >= (h.readyAt ?? Infinity) &&
      (c.isDeparting
        ? c.PHASE === 'Hold'
        : (h.altitude === undefined || Math.abs(c.FL - h.altitude) <= 500) &&
          (h.minimumAltitude === undefined || c.FL >= h.minimumAltitude) &&
          (h.maximumAltitude === undefined || c.FL <= h.maximumAltitude) &&
          (h.speed === undefined || Math.abs(c.KTS - h.speed) <= 10))
    if (coordinated) {
      h.offered = true
      h.offeredAt ??= now
      acceptHandoff(plane)
    }
  }
  if (c.identifiedUntil !== undefined && now >= c.identifiedUntil)
    c.identifiedUntil = undefined
}

export const validateFallback = (
  hold: import('./contracts').HoldAuthority,
  altitude?: number
) => {
  if (
    !hold.fix ||
    !Number.isFinite(hold.inbound) ||
    hold.inbound < 0 ||
    hold.inbound >= 360 ||
    !Number.isFinite(hold.altitude) ||
    hold.altitude < -2000 ||
    !(Number(hold.legNm) > 0 || Number(hold.legMinutes) > 0)
  )
    throw Error(
      'Holding fallback requires a fix, inbound course, level and positive time or distance'
    )
  if (
    hold.minimumAltitude !== undefined &&
    hold.altitude < hold.minimumAltitude
  )
    throw Error('Holding level is below the published minimum')
  if (
    hold.maximumAltitude !== undefined &&
    hold.altitude > hold.maximumAltitude
  )
    throw Error('Holding level exceeds the published maximum')
  if (altitude !== undefined && Math.abs(altitude - hold.altitude) > 500)
    throw Error(
      'Holding fallback altitude must match the clearance at its limit'
    )
}

const restrictionSatisfied = (
  value: number,
  kind?: number,
  a?: number,
  b?: number,
  tolerance = 0
) =>
  !kind ||
  a === undefined ||
  (kind === 1
    ? Math.abs(value - a) <= tolerance
    : kind === 2
      ? value >= a - tolerance
      : kind === 3
        ? value <= a + tolerance
        : value >= Math.min(a, b ?? a) - tolerance &&
          value <= Math.max(a, b ?? a) + tolerance)

/** Background acceptance is revision-fenced and never operates under player responsibility. */
export const advanceBackground = (
  plane: AircraftDraft,
  expectedRevision: number,
  now: number,
  scenario: Scenario
) => {
  const c = plane.state,
    ops = c.operations,
    clearance = ops.clearance,
    plan = ops.plan
  if (ops.control === 'local' || ops.responsibility !== 'transferred')
    throw Error('Background authority is not responsible for this flight')
  if (expectedRevision !== clearance.revision)
    throw Error('Stale background clearance')
  if (
    !plan?.complete ||
    !clearance.route ||
    !(c.navigation.completed || clearance.status === 'holding')
  )
    return
  const index = plan.segments.indexOf(clearance.route)
  const next = plan.segments[index + 1]
  if (index < 0 || !next) return
  const last = [...next.legs].reverse().find((s) => s.coordinate)
  const fallback = last
    ? scenario.publishedHolds.find(
        (h) =>
          h.fix === last.identifier &&
          new LatLon(
            h.coordinate.getLatitude(),
            h.coordinate.getLongitude()
          ).distanceTo(
            new LatLon(
              last.coordinate!.getLatitude(),
              last.coordinate!.getLongitude()
            )
          ) < 185.2
      )
    : undefined
  if (!fallback) {
    ops.issue =
      'Background continuation has no compatible holding fallback; retaining current hold'
    return
  }
  validateFallback(fallback)
  if (fallback.maximumSpeed !== undefined && c.KTS > fallback.maximumSpeed) {
    ops.issue = 'Background continuation requires a lower holding speed'
    return
  }
  prepareProcedure(next)
  assignProcedure(plane, next)
  clearance.fallback = fallback
  clearance.altitude = fallback.altitude
  plane.setTargetAltitudeFeet(fallback.altitude)
  clearance.route = next
  clearance.limit = routeLimit(next.legs)
  clearance.revision++
  clearance.issuer = ops.control
  clearance.issuedAt = now
  clearance.status = 'executing'
  // A complete published en-route continuation authorizes this segment only.
  // Terminal entry remains under the background unit until a new explicit transfer is accepted.
  c.PHASE =
    next.type === 'STAR' ? 'STAR' : next.type === 'SID' ? 'SID' : 'Cruise'
  ops.events.push({
    at: now,
    revision: clearance.revision,
    kind: 'background',
    message: `Issued ${next.name}`,
  })
  ops.events = ops.events.slice(-40)
}
