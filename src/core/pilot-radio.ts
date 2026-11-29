import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
import type { Communication } from '../shared/protocol'
import { LatLon } from '../helpers/latlon'
import { radioSpeech, timeGreeting } from './phraseology'
export const PILOT_REQUEST_REPEAT_SECONDS = 120
export const PILOT_RADIO_GAP_SECONDS = 30
export const newPilotRadio = () => ({
  awaitingCheckIn: false,
  lastCommand: -Infinity,
  lastSpoken: -Infinity,
  lastReason: '',
  lastRequest: -Infinity,
  sequence: 0,
})
export const stationName = (context: Context) =>
  context.scenario.name ? `${context.scenario.name} control` : 'Control'
const nextRequest = (
  plane: Plane,
  context: Context
):
  | { key: string; text: string; reason: 'descent' | 'higher' | 'onward' }
  | undefined => {
  if (plane.motion.GROUND || plane.speed <= 0 || plane.navigation.approach)
    return
  const nav = plane.navigation
  const direction =
    plane.schedule?.direction ??
    (plane.arrival ? 'arrival' : plane.departure ? 'departure' : undefined)
  if (
    nav.mode === 'procedure' &&
    ['SID', 'STAR'].includes(nav.route?.type ?? '')
  ) {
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
    const airport = context.scenario.airports.find(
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
/** Generates requests only; never changes an aircraft clearance or motion targets. */
export const pilotRadioMessages = (
  context: Context,
  utcMillis: number
): Communication[] => {
  const messages: Communication[] = []
  for (const plane of context.planes) {
    if (plane.control !== 'local' || !plane.callsign) continue
    const state = plane.pilotRadio,
      now = context.elapsedSeconds
    let text: string,
      kind: 'check-in' | 'request',
      reason: 'descent' | 'higher' | 'onward' | undefined
    if (state.awaitingCheckIn) {
      state.awaitingCheckIn = false
      text = `${stationName(context)}, with you, good ${timeGreeting(utcMillis)}, ${plane.callsign}.`
      kind = 'check-in'
    } else {
      const request = nextRequest(plane, context)
      if (!request) {
        state.lastReason = ''
        continue
      }
      if (
        now - state.lastCommand < PILOT_RADIO_GAP_SECONDS ||
        now - state.lastSpoken < PILOT_RADIO_GAP_SECONDS
      )
        continue
      if (
        state.lastReason === request.key &&
        now - state.lastRequest < PILOT_REQUEST_REPEAT_SECONDS
      )
        continue
      state.lastReason = request.key
      state.lastRequest = now
      text = `${request.text}, ${plane.callsign}.`
      kind = 'request'
      reason = request.reason
    }
    state.lastSpoken = now
    const message: Communication = {
      id: `pilot:${context.simulationId}:${context.generation}:${plane.id}:${++state.sequence}`,
      generation: context.generation,
      elapsedSeconds: now,
      recordedAt: new Date(utcMillis).toISOString(),
      speaker: 'pilot',
      callsign: plane.callsign,
      planeId: plane.id,
      text,
      speechText: radioSpeech(text, plane.callsign),
      kind,
      requestReason: reason,
      result: {
        status: 'success',
        message: 'Pilot radio message',
        appliedActions: [],
      },
    }
    messages.push(message)
  }
  if (messages.length)
    context.communications = [...context.communications, ...messages].slice(
      -100
    )
  return messages
}
