import type { AircraftAction } from './commands'
import { radioAltitude, radioLeavingAltitude } from '../shared/altitude-units'
import { descentRecoveryRequest } from './fsm/plane/radio'
import type { CommandResult } from '../shared/protocol'
const heading = (degrees: number) =>
  String(Math.round(degrees) % 360).padStart(3, '0')
/** Acknowledges only applied instructions; never reports maneuver completion. */
export const instructionPhrases = (
  plane: {
    callsign: string
    runway?: string
    altitude: number
    transitionAltitudeFeet?: number
    towerStation?: string
    grounded?: boolean
    approach?: string
    turnQuestion?: string
    descentRecovery?: string
    station?: string
    greeting?: string
  },
  actions: AircraftAction[],
  result: CommandResult
): string[] => {
  if (result.status === 'error' || !actions.length) return []
  const phrases = actions.map((action) => {
    switch (action.type) {
      case 'confirm':
        return 'confirmed, turning inbound as cleared'
      case 'correction':
        return 'correction'
      case 'release':
        return plane.station
          ? `${plane.station}, with you, good ${plane.greeting ?? 'morning'}`
          : 'on your frequency, ready for instructions'
      case 'handoff':
        return `contact ${action.station === 'TWR' ? (plane.towerStation ?? 'tower') : 'ATC'}`
      case 'squawk':
        return `squawk ${action.code}`
      case 'identify':
        return 'ident'
      case 'continue':
        return 'continuing as instructed'
      case 'maintain':
        return 'maintaining as instructed'
      case 'roger':
        return 'ROGER'
      case 'approach':
        return `cleared approach runway ${action.runway}${(plane.approach ?? action.procedure) ? `, via ${plane.approach ?? action.procedure}` : ''}${action.transition ? ` transition ${action.transition}` : ''}`
      case 'descentTurns':
        return `cleared to make right-hand 360 turns until reaching ${radioAltitude(action.feet, plane)}, then resume the original route after completing the circle`
      case 'goaround':
        return 'going around, published missed approach'
      case 'heading':
        return `${action.direction === 'L' ? 'turn left ' : action.direction === 'R' ? 'turn right ' : ''}heading ${heading(action.heading)}`
      case 'speed':
        return `maintain ${Math.round(action.knots)} knots`
      case 'altitude':
        return `${action.feet > plane.altitude ? 'climb to' : action.feet < plane.altitude ? 'descend to' : 'maintain'} ${radioAltitude(action.feet, plane)}`
      case 'direct':
        return `direct ${action.waypoint}`
      case 'procedure':
        return `proceed via ${action.name}${action.variant ? ` variant ${action.variant}` : ''}`
      case 'radial':
        return `intercept radial ${heading(action.radial)} ${action.inbound ? 'to' : 'from'} ${action.waypoint}`
      case 'hold':
        return `hold at ${action.waypoint}, inbound radial ${heading(action.radial)}`
      case 'lineup':
        return `line up and wait${plane.runway ? ` runway ${plane.runway}` : ''}`
      case 'land':
        return `cleared to land${plane.runway ? ` runway ${plane.runway}` : ''}`
      case 'takeoff':
        return `cleared for takeoff${plane.runway ? ` runway ${plane.runway}` : ''}`
    }
  })
  return phrases
}
export const pilotReadback = (
  plane: Parameters<typeof instructionPhrases>[0],
  actions: AircraftAction[],
  result: CommandResult
): string => {
  const readbackActions = actions.filter((action) => action.type !== 'roger')
  if (result.status === 'error' || !readbackActions.length) return ''
  if (
    plane.descentRecovery &&
    readbackActions.length === 1 &&
    readbackActions.some((a) =>
      ['approach', 'procedure', 'confirm'].includes(a.type)
    )
  )
    return `${plane.callsign} ${descentRecoveryRequest(plane.descentRecovery)}.`
  if (
    readbackActions.length === 1 &&
    plane.turnQuestion &&
    readbackActions.some((a) => a.type === 'approach' || a.type === 'procedure')
  )
    return `${plane.callsign}, ${plane.turnQuestion}?`
  const phrases = instructionPhrases(plane, readbackActions, result).map(
    (phrase, index) => {
      const action = readbackActions[index]
      if (action.type === 'descentTurns')
        return `${phrase}, leaving now ${radioLeavingAltitude(plane.altitude, plane)}`
      if (
        plane.descentRecovery &&
        ['approach', 'procedure', 'confirm'].includes(action.type)
      )
        return descentRecoveryRequest(plane.descentRecovery)
      if (
        plane.turnQuestion &&
        (action.type === 'approach' || action.type === 'procedure')
      )
        return `${plane.turnQuestion}?`
      if (
        action.type !== 'altitude' ||
        plane.grounded ||
        action.feet === plane.altitude
      )
        return phrase
      return `${action.feet > plane.altitude ? 'Climbing' : 'Descending'} to ${radioAltitude(action.feet, plane, true)}, leaving now ${plane.transitionAltitudeFeet !== undefined ? radioLeavingAltitude(plane.altitude, plane, true) : Math.round(plane.altitude / 100)}`
    }
  )
  return phrases.length ? `${phrases.join('; ')}, ${plane.callsign}.` : ''
}
