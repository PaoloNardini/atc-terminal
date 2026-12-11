import { validateLandingProfile, captureLandingThreshold } from './landing'
import type { AirplaneContext, AirplaneEvents } from './index'
import { AircraftDraft } from './draft'
import {
  assignProcedure,
  directTo,
  planeAdvance2NextStep,
  updateGuidance,
  planeHoldingPattern,
  planeInterceptRadial,
  prepareProcedure,
} from './navigation'
import {
  clearApproach,
  goAround,
  updateApproach,
  approachAltitude,
} from './approach'
import { LatLon } from '../../../helpers/latlon'
import { assertRunwaySuitable } from '../../aircraft-types'
import { integrateMotion, headingDifference } from '../../motion'
import { guideDescentTurns } from './descent-turns'
import { evaluatePilotRequest } from './radio'
import { routeLimit } from './contracts'
import {
  executeClearance,
  coordinateClearance,
  advanceLifecycle,
  advanceBackground,
  validateFallback,
} from './operations'

const clone = (c: AirplaneContext): AirplaneContext => ({
  ...c,
  navigation: {
    ...c.navigation,
    flyBy: c.navigation.flyBy ? { ...c.navigation.flyBy } : undefined,
    orbit: c.navigation.orbit ? { ...c.navigation.orbit } : undefined,
    target: c.navigation.target ? { ...c.navigation.target } : undefined,
    intercept: { ...c.navigation.intercept },
    holding: {
      ...c.navigation.holding,
      holding_points: [...c.navigation.holding.holding_points],
    },
    approach: c.navigation.approach
      ? {
          ...c.navigation.approach,
          reversal: c.navigation.approach.reversal
            ? { ...c.navigation.approach.reversal }
            : undefined,
        }
      : undefined,
    legProgress: c.navigation.legProgress
      ? { ...c.navigation.legProgress }
      : undefined,
  },
  pilotRadio: {
    ...c.pilotRadio,
    holding: c.pilotRadio.holding ? { ...c.pilotRadio.holding } : undefined,
    descentReports: [...c.pilotRadio.descentReports],
    interceptReports: [...c.pilotRadio.interceptReports],
  },
  operations: {
    ...c.operations,
    clearance: {
      ...c.operations.clearance,
      permissions: { ...c.operations.clearance.permissions },
    },
    handoff: c.operations.handoff ? { ...c.operations.handoff } : undefined,
    events: [...c.operations.events],
  },
})
export const reduceAircraft = (
  context: AirplaneContext,
  event: AirplaneEvents
): AirplaneContext => {
  const c = clone(context),
    plane = new AircraftDraft(c)
  if (
    context.lastError &&
    context.pendingStep &&
    [
      'Compute guidance',
      'Integrate motion',
      'Capture navigation',
      'Complete step',
    ].includes(event.type)
  )
    return event.type === 'Complete step'
      ? {
          ...context,
          pendingStep: undefined,
          operations: { ...context.operations, issue: context.lastError },
        }
      : context
  c.lastError = undefined
  try {
    switch (event.type) {
      case 'Configure landing profile':
        validateLandingProfile(event.profile)
        c.landingProfile = { ...event.profile }
        break
      case 'Identify':
        c.identifiedUntil = event.now + 18
        break
      case 'Configure aircraft':
        if ('runway' in event) {
          c.runway = event.runway
          c.groundElevation = event.runway?.elevationFeet ?? 0
        }
        if ('destination' in event) c.destination = event.destination
        if ('schedule' in event) c.schedule = event.schedule
        if (event.control) {
          c.operations.control = event.control
          c.operations.responsibility =
            event.control === 'local' ? 'local' : 'background'
        }
        break
      case 'Ground contact':
        c.contact = event.grounded ? 'ground' : 'airborne'
        c.GROUND = event.grounded
        c.groundElevation = event.elevation
        if (
          !event.grounded &&
          ['Rest', 'Hold', 'AtGate', 'GroundTransit', 'LinedUp'].includes(
            c.PHASE
          )
        )
          c.PHASE =
            c.navigation.route?.type === 'SID'
              ? 'SID'
              : c.navigation.route?.type === 'STAR'
                ? 'STAR'
                : 'Cruise'
        if (event.grounded) c.PHASE = 'Hold'
        if (event.grounded) {
          c.FL = c.TARGET_FL = event.elevation
          c.ROC = 0
        }
        break
      case 'Initialize navigation':
        c.navigation = { ...event.navigation }
        break
      case 'Radio state':
        Object.assign(c.pilotRadio, event.patch)
        break
      case 'Altitude read back':
        if (!c.GROUND && event.target === c.TARGET_FL)
          c.descentReportedFor = event.target
        break
      case 'Ground movement':
        if (event.duration < 0 || !Number.isFinite(event.duration))
          throw Error('Invalid ground duration')
        c.PHASE = 'GroundTransit'
        c.GROUND = true
        c.contact = 'ground'
        c.KTS = c.TARGET_KTS = 0
        c.operations.groundDeadline = event.now + event.duration
        break
      case 'Aircraft operation': {
        const op = event.operation
        switch (op.type) {
          case 'background':
            advanceBackground(plane, op.expectedRevision, op.now, op.scenario)
            break
          case 'vector':
            plane.vectorToHeading(op.heading, op.direction)
            break
          case 'radioPoll':
            c.pilotRadio.proposal = evaluatePilotRequest(plane, op.scenario)
            break
          case 'flight': {
            const f = op.flight
            assertRunwaySuitable(
              plane.profile,
              f.runway,
              f.direction === 'departure' ? 'takeoff' : 'landing',
              c.landingProfile
            )
            prepareProcedure(f.route)
            if (f.fallback)
              validateFallback(
                f.fallback,
                f.direction === 'arrival' ? undefined : f.altitude
              )
            c.runway = f.runway
            c.groundElevation = f.runway.elevationFeet ?? 0
            c.destination = f.destination
            c.latitude = f.position.getLatitude()
            c.longitude = f.position.getLongitude()
            c.HDG = c.TARGET_HDG = f.heading
            c.ROT = 0
            assignProcedure(plane, f.route)
            c.operations.control =
              f.direction === 'departure' ? 'tower' : 'enroute'
            c.operations.responsibility = 'incoming'
            c.operations.plan = f.plan ?? {
              revision: 1,
              rules: 'IFR',
              origin: f.origin,
              destination: f.destination,
              segments: [f.route],
              complete: false,
              issue: 'Terminal flight segment; full en-route plan unresolved',
            }
            c.operations.filedPlan = c.operations.plan
            c.operations.clearance = {
              revision: 1,
              issuer: c.operations.control,
              issuedAt: f.now,
              route: f.route,
              altitude: f.altitude,
              speed: f.speed,
              limit: routeLimit(f.route.legs),
              fallback: f.fallback,
              status: 'executing',
              permissions: {
                lineup: false,
                takeoff: false,
                approach: false,
                landing: false,
              },
            }
            c.operations.handoff = {
              revision: 1,
              fix: f.handoffFix,
              minimumAltitude: f.handoffMinimumAltitude,
              maximumAltitude: f.handoffMaximumAltitude,
              altitude: f.direction === 'arrival' ? f.altitude : undefined,
              speed: f.direction === 'arrival' ? f.speed : undefined,
              offered: false,
              accepted: false,
            }
            c.isDeparting = f.direction === 'departure'
            if (c.isDeparting) {
              c.PHASE = 'AtGate'
              c.GROUND = true
              c.contact = 'ground'
              c.FL = c.TARGET_FL = c.groundElevation
              c.KTS = c.TARGET_KTS = 0
              c.ROC = 0
              c.operations.groundDeadline = f.now + f.groundDuration
            } else {
              c.PHASE = 'STAR'
              c.GROUND = false
              c.contact = 'airborne'
              c.FL = c.TARGET_FL = f.altitude
              c.KTS = c.TARGET_KTS = f.speed
              c.ROC = 0
            }
            break
          }
          case 'route':
            assignProcedure(plane, op.route, op.waypoints)
            c.PHASE =
              op.route.type === 'SID'
                ? 'SID'
                : op.route.type === 'STAR'
                  ? 'STAR'
                  : 'Cruise'
            break
          case 'direct':
            directTo(plane, op.fix)
            break
          case 'radial':
            planeInterceptRadial(plane, op.waypoint, op.radial, op.inbound)
            break
          case 'hold':
            planeHoldingPattern(
              plane,
              op.fix,
              op.radial,
              op.legNm,
              op.direction
            )
            break
          case 'approach':
            clearApproach(plane, op.scenario, op.request, op.confirmed)
            break
          case 'goaround':
            goAround(plane, op.reason)
            break
          case 'guidance':
            planeAdvance2NextStep(plane)
            updateGuidance(plane)
            break
          case 'command':
            executeClearance(plane, op.action, op.scenario, op.now)
            break
          case 'coordinate':
            coordinateClearance(plane, op.amendment, op.scenario, op.now)
            break
        }
        break
      }
      case 'Simulation step':
        if (event.seconds < 0 || !Number.isFinite(event.seconds))
          throw Error('Invalid simulation step')
        c.pendingStep = {
          seconds: event.seconds,
          now: event.now,
          runwayAvailable: event.runwayAvailable,
        }
        break
      case 'Compute guidance': {
        const step = c.pendingStep
        if (!step) break
        c.flightSeconds += step.seconds
        if (c.PHASE === 'AtGate') c.PHASE = 'GroundTransit'
        if (
          c.PHASE === 'GroundTransit' &&
          step.now >= c.operations.groundDeadline!
        ) {
          c.PHASE = 'Hold'
          c.operations.clearance.status = 'awaiting'
          c.pilotRadio.awaitingCheckIn = c.operations.control === 'local'
        }
        if (
          c.GROUND ||
          ['Landing', 'Completed', 'RunwayVacated'].includes(c.PHASE)
        )
          break
        guideDescentTurns(plane)
        planeAdvance2NextStep(plane)
        updateGuidance(plane)
        updateApproach(plane)
        const fallback = c.operations.clearance.fallback
        if (
          fallback?.maximumSpeed !== undefined &&
          c.KTS > fallback.maximumSpeed
        ) {
          const distance = plane
            .getLatLon()
            .distanceTo(
              new LatLon(
                fallback.coordinate.getLatitude(),
                fallback.coordinate.getLongitude()
              )
            )
          const braking =
            (((c.KTS ** 2 - fallback.maximumSpeed ** 2) / (2 * 1.5)) * 1852) /
            3600
          if (distance <= braking + (c.KTS * step.seconds * 1852) / 3600)
            plane.setSpeedKts(fallback.maximumSpeed)
        }
        break
      }
      case 'Integrate motion': {
        const step = c.pendingStep
        if (
          !step ||
          (c.GROUND && !['Take-Off-Run', 'Landing'].includes(c.PHASE))
        )
          break
        c.pendingStep = {
          ...step,
          previous: { latitude: c.latitude, longitude: c.longitude },
        }
        let motion = integrateMotion(
          c,
          step.seconds,
          c.PHASE === 'Landing'
            ? c.landingProfile?.rolloutKnotsPerSecond
            : c.PHASE === 'Take-Off-Run'
              ? plane.profile.takeoffAccelerationKnotsPerSecond
              : undefined
        )
        if (
          c.PHASE !== 'Take-Off-Run' &&
          c.PHASE !== 'Landing' &&
          c.landingStage !== 'flare'
        )
          motion.FL = approachAltitude(plane, motion, step.seconds)
        if (!c.navigation.orbit)
          motion = captureLandingThreshold(
            plane,
            motion,
            step.seconds,
            step.runwayAvailable
          )
        if (
          !c.navigation.approach &&
          motion.FL < c.FL &&
          c.ROC < 0 &&
          c.descentReportedFor !== c.TARGET_FL
        ) {
          if (c.operations.control === 'local')
            c.pilotRadio.descentReports.push(
              `Leaving flight level ${Math.round(c.FL / 100)} descending to flight level ${Math.round(c.TARGET_FL / 100)}`
            )
          c.descentReportedFor = c.TARGET_FL
        }
        if (c.ROC >= 0) c.descentReportedFor = undefined
        if (c.navigation.orbit)
          c.navigation.orbit.remainingDegrees -= Math.abs(
            headingDifference(c.HDG, motion.HDG)
          )
        Object.assign(c, motion)
        break
      }
      case 'Capture navigation': {
        const step = c.pendingStep
        if (
          !step ||
          c.GROUND ||
          ['Landing', 'Completed', 'RunwayVacated'].includes(c.PHASE)
        )
          break
        const previous = step.previous
          ? new LatLon(step.previous.latitude, step.previous.longitude)
          : undefined
        updateGuidance(plane, previous)
        planeAdvance2NextStep(plane)
        updateGuidance(plane)
        updateApproach(plane)
        break
      }
      case 'Complete step': {
        if (c.pendingStep)
          advanceLifecycle(
            plane,
            c.pendingStep.seconds,
            c.pendingStep.now,
            c.pendingStep.runwayAvailable
          )
        c.pendingStep = undefined
        break
      }
      case 'Schedule Departure':
        c.PHASE = 'Hold'
        c.GROUND = true
        c.contact = 'ground'
        c.isDeparting = true
        c.FL = c.TARGET_FL = c.groundElevation
        c.ROC = 0
        break
      case 'Schedule Arrival':
        c.PHASE = 'STAR'
        c.GROUND = false
        c.contact = 'airborne'
        c.isDeparting = false
        break
      case 'Approach Cleared':
      case 'Approach Final':
      case 'Approach Cancelled':
      case 'Go Around':
        plane.send(event)
        break
    }
    if (c.PHASE !== context.PHASE) {
      c.operations.events.push({
        at: c.pendingStep?.now ?? c.flightSeconds,
        revision: c.operations.clearance.revision,
        kind: 'phase',
        message: `${context.PHASE} -> ${c.PHASE}`,
      })
      c.operations.events = c.operations.events.slice(-40)
    }
    return c
  } catch (error) {
    return {
      ...context,
      lastError:
        error instanceof Error ? error.message : 'Aircraft event failed',
    }
  }
}
