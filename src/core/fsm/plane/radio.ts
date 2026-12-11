import type { AircraftDraft } from './draft'
import type { Scenario } from '../../entities/Scenario'
import type { AwaitingReply } from '../../pilot-radio'
import { LatLon } from '../../../helpers/latlon'
export type PilotProposal = {
  key: string
  text: string
  reason?: 'descent' | 'higher' | 'onward'
  report?: 'holding-entry' | 'holding-level'
}
export const descentRecoveryRequest = (
  procedure: string,
  delayVectors = false
) =>
  `UNABLE TO ${procedure} HIGH ON PROFILE, ${delayVectors ? 'REQUEST DELAY VECTORS TO LOSE ALTITUDE' : 'request holding to lose altitude or make some 360 turns'}`
export const newPilotRadio = () => ({
  descentRecovery: undefined as
    | {
        request: { runway: string; procedure?: string; transition?: string }
        fix: string
        altitude: number
        resumeIndex?: number
      }
    | undefined,
  pendingApproach: undefined as
    | { runway: string; procedure?: string; transition?: string }
    | undefined,
  turnQuestion: undefined as string | undefined,
  descentReports: [] as string[],
  interceptReports: [] as string[],
  proposal: undefined as PilotProposal | undefined,
  holding: undefined as
    | {
        entryReported: boolean
        levelReported?: number
        requestAfterCircuit: number
      }
    | undefined,
  awaitingCheckIn: false,
  checkInSent: false,
  awaitingReply: undefined as AwaitingReply | undefined,
  lastCommand: -Infinity,
  lastSpoken: -Infinity,
  lastReport: '',
  lastReportAt: -Infinity,
  lastReason: '',
  lastRequest: -Infinity,
  sequence: 0,
})
export const evaluatePilotRequest = (
  plane: AircraftDraft,
  scenario: Scenario
): PilotProposal | undefined => {
  if (plane.motion.GROUND || plane.speed <= 0) return
  const nav = plane.navigation
  if (nav.approach?.phase === 'missed' && nav.completed)
    return {
      key: `missed:${nav.approach.procedure}`,
      text: 'Published missed approach complete, request further instructions',
      reason: 'onward',
    }
  if (plane.pilotRadio.descentRecovery)
    return {
      key: `descent-recovery:${plane.pilotRadio.descentRecovery.fix}`,
      text: descentRecoveryRequest(
        plane.pilotRadio.descentRecovery.request.procedure ??
          plane.pilotRadio.descentRecovery.request.runway,
        plane.pilotRadio.awaitingReply?.key ===
          `descent-recovery:${plane.pilotRadio.descentRecovery.fix}`
      ),
      reason: 'descent',
    }
  if (nav.orbit) return
  if (nav.approach && nav.issue?.startsWith('Unable to intercept'))
    return {
      key: `final-vectors:${nav.approach.procedure}`,
      text: nav.issue,
      reason: 'onward',
    }
  if (nav.approach) return
  const clearance = plane.state.operations.clearance
  if (nav.mode === 'hold' && nav.holding.holding) {
    const holding = nav.holding,
      radio = plane.pilotRadio.holding,
      fix = holding.holding_identifier,
      level = Math.round(plane.fl_cleared / 100),
      atLevel = Math.abs(plane.fl - plane.fl_cleared) < 1
    if (!radio) return
    if (holding.entered && !radio.entryReported)
      return {
        key: `holding-entry:${clearance.revision}`,
        text: `entering holding over ${fix}, ${atLevel ? 'maintaining' : plane.fl > plane.fl_cleared ? 'descending to' : 'climbing to'} FL ${level}`,
        report: 'holding-entry',
      }
    if (atLevel && radio.levelReported !== plane.fl_cleared)
      return {
        key: `holding-level:${clearance.revision}:${plane.fl_cleared}`,
        text: holding.entered
          ? `maintain FL ${level}, ${fix} holding`
          : `maintain FL ${level}, inbound to ${fix} holding`,
        report: 'holding-level',
      }
    if (
      !holding.entered ||
      !atLevel ||
      holding.completedCircuits < radio.requestAfterCircuit
    )
      return
    return {
      key: `holding-onward:${clearance.revision}:${radio.requestAfterCircuit}`,
      text: `maintaining ${fix} holding pattern at FL ${level}. Request further instructions when possible`,
      reason: 'onward',
    }
  }
  if (clearance.status === 'holding' || clearance.status === 'requesting')
    return {
      key: `limit:${clearance.revision}:${clearance.limit}`,
      text: `${clearance.status === 'holding' ? 'Holding' : 'At clearance limit'}${clearance.limit ? ` at ${clearance.limit}` : ''}, request further instructions`,
      reason: 'onward',
    }
  const direction =
    plane.schedule?.direction ??
    (plane.arrival ? 'arrival' : plane.departure ? 'departure' : undefined)
  if (nav.mode === 'direct' && nav.target && clearance.limit) {
    const remaining =
      plane
        .getLatLon()
        .distanceTo(new LatLon(nav.target.latitude, nav.target.longitude)) /
      1852
    if (remaining <= Math.max(5, (plane.speed * 120) / 3600))
      return {
        key: `limit:${clearance.revision}:${clearance.limit}`,
        text: `Approaching ${clearance.limit} for further instructions`,
        reason: 'onward',
      }
  }
  if (nav.mode === 'procedure') {
    const geographic = nav.steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => step.coordinate)
    const last = geographic[geographic.length - 1]
    if (last && nav.index >= last.index - 1) {
      let remaining = 0,
        previous = plane.getLatLon(),
        known = true
      for (let index = Math.max(0, nav.index); index <= last.index; index++) {
        const step = nav.steps[index]
        if (!step.coordinate) {
          known = false
          break
        }
        const target = new LatLon(
          step.coordinate.getLatitude(),
          step.coordinate.getLongitude()
        )
        remaining += previous.distanceTo(target) / 1852
        previous = target
      }
      if (
        nav.completed ||
        (known && remaining <= Math.max(5, (plane.speed * 120) / 3600))
      )
        return {
          key: `onward:${nav.route?.name}:${last.step.identifier}`,
          text: nav.completed
            ? `At ${last.step.identifier}, request further instructions`
            : `Approaching ${last.step.identifier} for further instructions`,
          reason: 'onward',
        }
    }
  }
  if (
    direction === 'arrival' &&
    plane.climb <= 0 &&
    plane.fl > 4000 &&
    plane.fl_cleared >= plane.fl - 100
  ) {
    const airport = scenario.airports.find(
      (airport) => airport.icao === plane.airp_dest
    )
    const coordinate = plane.runway?.coordinate1 ?? airport?.coordinate
    if (coordinate) {
      const distance =
        plane
          .getLatLon()
          .distanceTo(
            new LatLon(coordinate.getLatitude(), coordinate.getLongitude())
          ) / 1852
      // Request before a nominal 1,500 ft/min descent to 3,000 ft plus 10 NM of final setup.
      const required =
        ((Math.max(0, plane.fl - 3000) / 1500) * plane.speed) / 60 + 10
      if (distance <= required)
        return { key: 'descent', text: 'Request descent', reason: 'descent' }
    }
  }
  const cruise = plane.fl_final > 0 ? plane.fl_final : 18000
  if (
    direction === 'departure' &&
    plane.fl_cleared > 0 &&
    plane.fl_cleared < cruise &&
    plane.climb >= 0 &&
    plane.fl_cleared >= plane.fl - 100 &&
    plane.fl >= plane.fl_cleared - 500
  )
    return {
      key: `higher:${plane.fl_cleared}`,
      text: 'Request higher level',
      reason: 'higher',
    }
  return undefined
}
