import type { AircraftAction } from './commands'
import type { CommandResult } from '../shared/protocol'
const heading = (degrees: number) => String(degrees % 360).padStart(3, '0')
/** Acknowledges only applied instructions; never reports maneuver completion. */
export const pilotReadback = (
  plane: {
    callsign: string
    runway?: string
    altitude: number
    approach?: string
  },
  actions: AircraftAction[],
  result: CommandResult
): string => {
  if (result.status === 'error' || !actions.length) return ''
  const phrases = actions.map((action) => {
    switch (action.type) {
      case 'release':
        return 'on your frequency, ready for instructions'
      case 'handoff':
        return `contact ${action.station === 'TWR' ? 'tower' : 'ATC'}`
      case 'squawk':
        return `squawk ${action.code}`
      case 'identify':
        return 'ident'
      case 'continue':
        return 'continuing as instructed'
      case 'approach':
        return `cleared approach runway ${action.runway}${(plane.approach ?? action.procedure) ? ` via ${plane.approach ?? action.procedure}` : ''}${action.transition ? ` transition ${action.transition}` : ''}`
      case 'goaround':
        return 'going around, published missed approach'
      case 'heading':
        return `${action.direction === 'L' ? 'turn left ' : action.direction === 'R' ? 'turn right ' : ''}heading ${heading(action.heading)}`
      case 'speed':
        return `maintain ${action.knots} knots`
      case 'altitude':
        return `${action.feet > plane.altitude ? 'climb to' : action.feet < plane.altitude ? 'descend to' : 'maintain'} flight level ${String(action.feet / 100).padStart(3, '0')}`
      case 'direct':
        return `direct ${action.waypoint}`
      case 'procedure':
        return `proceed via ${action.name}`
      case 'radial':
        return `intercept radial ${heading(action.radial)} ${action.inbound ? 'to' : 'from'} ${action.waypoint}`
      case 'hold':
        return `hold at ${action.waypoint}, inbound radial ${heading(action.radial)}`
      case 'takeoff':
        return `cleared for takeoff${plane.runway ? ` runway ${plane.runway}` : ''}`
    }
  })
  return `${plane.callsign}, ${phrases.join('; ')}.`
}
