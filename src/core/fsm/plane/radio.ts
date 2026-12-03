import type { AircraftDraft } from './draft'
import type { Scenario } from '../../entities/Scenario'
import type { AwaitingReply } from '../../pilot-radio'
import { LatLon } from '../../../helpers/latlon'
export const newPilotRadio = () => ({
  pendingApproach: undefined as
    | { runway: string; procedure?: string; transition?: string }
    | undefined,
  turnQuestion: undefined as string | undefined,
  descentReports: [] as string[],
  proposal: undefined as
    | { key: string; text: string; reason: 'descent' | 'higher' | 'onward' }
    | undefined,
  awaitingCheckIn: false,
  awaitingReply: undefined as AwaitingReply | undefined,
  lastCommand: -Infinity,
  lastSpoken: -Infinity,
  lastReason: '',
  lastRequest: -Infinity,
  sequence: 0,
})
export const evaluatePilotRequest = (
  plane: AircraftDraft,
  scenario: Scenario
):
  | { key: string; text: string; reason: 'descent' | 'higher' | 'onward' }
  | undefined => {
  if (plane.motion.GROUND || plane.speed <= 0) return
  const nav = plane.navigation
  if (nav.approach?.phase === 'missed' && nav.completed)
    return {
      key: `missed:${nav.approach.procedure}`,
      text: 'Published missed approach complete, request further instructions',
      reason: 'onward',
    }
  if (nav.approach) return
  const clearance = plane.state.operations.clearance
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
