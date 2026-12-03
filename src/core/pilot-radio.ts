import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
import type { Communication } from '../shared/protocol'
import { LatLon } from '../helpers/latlon'
import { radioSpeech, timeGreeting } from './phraseology'
export const RADIO_REPLY_WAIT_SECONDS = 10
export const PILOT_UNANSWERED_REPEAT_SECONDS = 30
/** Keep unsolicited calls clear while an ATC exchange is active; each valid command renews it. */
export const reserveRadioConversation = (context: Context, plane: Plane) => {
  context.radioConversation = {
    planeId: plane.id,
    until: context.elapsedSeconds + RADIO_REPLY_WAIT_SECONDS,
  }
}
export type AwaitingReply = { kind: 'request' | 'check-in'; key: string }
export const awaitPilotAnswer = (
  context: Context,
  plane: Plane,
  pending: AwaitingReply
) => {
  plane.pilotRadio.awaitingReply = pending
  plane.pilotRadio.lastSpoken = context.elapsedSeconds
  context.radioChannel = {
    waitingFor: plane.id,
    until: context.elapsedSeconds + RADIO_REPLY_WAIT_SECONDS,
  }
}
export const PILOT_REQUEST_REPEAT_SECONDS = 120
export const PILOT_RADIO_GAP_SECONDS = 30
export const newPilotRadio = () => ({
  pendingApproach: undefined as
    | { runway: string; procedure?: string; transition?: string }
    | undefined,
  turnQuestion: undefined as string | undefined,
  descentReports: [] as string[],
  awaitingCheckIn: false,
  awaitingReply: undefined as AwaitingReply | undefined,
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
  const now = context.elapsedSeconds
  if (
    !context.planes.some((p) => p.pilotRadio.descentReports.length) &&
    context.radioChannel.waitingFor &&
    now < context.radioChannel.until
  )
    return []
  const candidates = context.planes
    .filter((plane) => plane.control === 'local' && plane.callsign)
    .sort(
      (a, b) =>
        a.pilotRadio.lastSpoken - b.pilotRadio.lastSpoken ||
        a.voiceIndex - b.voiceIndex ||
        a.id.localeCompare(b.id)
    )
  for (const plane of candidates) {
    const state = plane.pilotRadio
    let text: string,
      kind: 'check-in' | 'request',
      key: string,
      reason: 'descent' | 'higher' | 'onward' | undefined
    if (state.descentReports.length) {
      text = `${plane.callsign}, ${state.descentReports.shift()}.`
      kind = 'request'
      key = 'descent-report'
    } else if (
      state.awaitingCheckIn ||
      state.awaitingReply?.kind === 'check-in'
    ) {
      if (
        now - state.lastSpoken < PILOT_UNANSWERED_REPEAT_SECONDS ||
        now < context.radioConversation.until
      )
        continue
      state.awaitingCheckIn = false
      text = `${plane.callsign}, ${stationName(context)}, with you, good ${timeGreeting(utcMillis)}.`
      kind = 'check-in'
      key = 'check-in'
    } else {
      const request = nextRequest(plane, context)
      if (!request) {
        state.lastReason = ''
        state.awaitingReply = undefined
        continue
      }
      if (now < context.radioConversation.until) continue
      const unanswered = state.awaitingReply?.key === request.key
      if (
        now - state.lastCommand < PILOT_RADIO_GAP_SECONDS ||
        now - state.lastSpoken <
          (unanswered
            ? PILOT_UNANSWERED_REPEAT_SECONDS
            : PILOT_RADIO_GAP_SECONDS)
      )
        continue
      if (
        !unanswered &&
        state.lastReason === request.key &&
        now - state.lastRequest < PILOT_REQUEST_REPEAT_SECONDS
      )
        continue
      state.lastReason = request.key
      state.lastRequest = now
      text = `${plane.callsign}, ${request.text}.`
      kind = 'request'
      key = request.key
      reason = request.reason
    }
    if (key !== 'descent-report')
      awaitPilotAnswer(context, plane, { kind, key })
    const message: Communication = {
      id: `pilot:${context.simulationId}:${context.generation}:${plane.id}:${++state.sequence}`,
      generation: context.generation,
      elapsedSeconds: now,
      recordedAt: new Date(utcMillis).toISOString(),
      speaker: 'pilot',
      callsign: plane.callsign,
      planeId: plane.id,
      voiceIndex: plane.voiceIndex,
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
    context.communications = [...context.communications, message].slice(-100)
    return [message]
  }
  return []
}
