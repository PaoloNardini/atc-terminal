import { checkInMessage } from './check-in'
import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
import type { Communication } from '../shared/protocol'
import { radioSpeech } from './phraseology'
import { radioAirport } from './airport-radio'
import { formatRadioAltitudeUnits } from '../shared/altitude-units'
export { stationName } from './airport-radio'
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
  plane.updateRadio({
    awaitingReply: pending,
    lastSpoken: context.elapsedSeconds,
  })
  context.radioChannel = {
    waitingFor: plane.id,
    until: context.elapsedSeconds + RADIO_REPLY_WAIT_SECONDS,
  }
}
export const PILOT_REQUEST_REPEAT_SECONDS = 120
export const PILOT_RADIO_GAP_SECONDS = 30
export { newPilotRadio } from './fsm/plane/radio'
/** Generates requests only; never changes an aircraft clearance or motion targets. */
export const pilotRadioMessages = (
  context: Context,
  utcMillis: number
): Communication[] => {
  const now = context.elapsedSeconds
  if (
    !context.planes.some(
      (p) =>
        p.pilotRadio.descentReports.length ||
        p.pilotRadio.interceptReports.length
    ) &&
    context.radioChannel.waitingFor &&
    now < context.radioChannel.until
  )
    return []
  const candidates = context.planes
    .filter(
      (plane) =>
        plane.callsign &&
        (plane.control === 'local' ||
          (plane.operations.responsibility !== 'transferred' &&
            plane.operations.handoff?.offered))
    )
    .sort(
      (a, b) =>
        a.pilotRadio.lastSpoken - b.pilotRadio.lastSpoken ||
        a.voiceIndex - b.voiceIndex ||
        a.id.localeCompare(b.id)
    )
  for (const plane of candidates) {
    if (
      plane.control !== 'local' &&
      !plane.pilotRadio.awaitingCheckIn &&
      plane.pilotRadio.awaitingReply?.kind !== 'check-in'
    )
      continue
    const state = {
      ...plane.pilotRadio,
      holding: plane.pilotRadio.holding
        ? { ...plane.pilotRadio.holding }
        : undefined,
      descentReports: [...plane.pilotRadio.descentReports],
      interceptReports: [...plane.pilotRadio.interceptReports],
    }
    let text: string,
      kind: 'check-in' | 'request' | 'report',
      key: string,
      reason: 'descent' | 'higher' | 'onward' | undefined
    if (state.interceptReports.length && !state.awaitingCheckIn) {
      text = `${plane.callsign}, ${state.interceptReports.shift()}.`
      kind = 'report'
      key = 'intercept-report'
    } else if (state.descentReports.length && !state.awaitingCheckIn) {
      text = `${plane.callsign}, ${state.descentReports.shift()}.`
      kind = 'report'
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
      state.checkInSent = true
      text = checkInMessage(context, plane, utcMillis)
      kind = 'check-in'
      key = 'check-in'
    } else {
      if (plane.control !== 'local') continue
      plane.execute({ type: 'radioPoll', scenario: context.scenario })
      const request = plane.pilotRadio.proposal
      if (!request) {
        state.lastReason = ''
        state.awaitingReply = undefined
        plane.updateRadio(state)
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
      kind = request.report ? 'report' : 'request'
      key = request.key
      reason = request.reason
      if (request.report && state.holding) {
        state.lastSpoken = now
        if (request.report === 'holding-entry')
          state.holding.entryReported = true
        if (Math.abs(plane.fl - plane.fl_target) < 1)
          state.holding.levelReported = plane.fl_target
      }
    }
    if (kind === 'report') {
      if (
        text === state.lastReport &&
        now - state.lastReportAt < PILOT_RADIO_GAP_SECONDS
      )
        continue
      state.lastReport = text
      state.lastReportAt = now
    }
    state.lastSpoken = now
    plane.updateRadio(state)
    if (key !== 'descent-report' && kind !== 'report')
      awaitPilotAnswer(context, plane, { kind, key })
    text = formatRadioAltitudeUnits(text, radioAirport(context, plane))
    const message: Communication = {
      id: `pilot:${context.simulationId}:${context.generation}:${plane.id}:${state.sequence + 1}`,
      generation: context.generation,
      elapsedSeconds: now,
      recordedAt: new Date(utcMillis).toISOString(),
      speaker: 'pilot',
      callsign: plane.callsign,
      planeId: plane.id,
      voiceIndex: plane.voiceIndex,
      text,
      speechText: radioSpeech(text, plane.callsign, context.scenario.waypoints),
      kind,
      requestReason: reason,
      result: {
        status: 'success',
        message: 'Pilot radio message',
        appliedActions: [],
      },
    }
    plane.updateRadio({ sequence: state.sequence + 1 })
    context.communications = [...context.communications, message].slice(-100)
    return [message]
  }
  return []
}
