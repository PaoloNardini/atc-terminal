import type { AircraftAction } from './commands'
import type { CommandResult } from '../shared/protocol'
const heading = (degrees: number) => String(degrees % 360).padStart(3, '0')
/** Acknowledges only applied instructions; never reports maneuver completion. */
export const pilotReadback = (
  plane: { callsign: string; runway?: string; altitude: number },
  actions: AircraftAction[],
  result: CommandResult
): string => {
  const phrases = actions.map((action) => {
    switch (action.type) {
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
  if (result.status !== 'success')
    phrases.push(
      `unable${result.status === 'partial' ? ' to comply with remaining instructions' : ''}: ${result.message}. Request revised instructions`
    )
  return `${plane.callsign}, ${phrases.join('; ')}.`
}
