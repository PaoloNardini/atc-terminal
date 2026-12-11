import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
import { stationName, radioAirport } from './airport-radio'
import { timeGreeting } from './phraseology'
import { radioAltitude } from '../shared/altitude-units'
import { LatLon } from '../helpers/latlon'

/** One position/route/level report for both immediate and pre-accepted transfers. */
export const checkInMessage = (
  context: Context,
  plane: Plane,
  utcMillis: number
) => {
  const here = new LatLon(plane.latitude, plane.longitude)
  const fixes = plane.navigation.steps.filter(
    (step) => step.coordinate && step.identifier
  )
  const closest = [...fixes].sort(
    (a, b) =>
      here.distanceTo(
        new LatLon(a.coordinate!.getLatitude(), a.coordinate!.getLongitude())
      ) -
      here.distanceTo(
        new LatLon(b.coordinate!.getLatitude(), b.coordinate!.getLongitude())
      )
  )[0]
  const next =
    plane.navigation.steps[Math.max(0, plane.navigation.index)]?.identifier
  let position = 'position unavailable'
  if (plane.motion.GROUND)
    position = `holding point runway ${plane.runway?.name ?? 'unassigned'}`
  else if (closest) {
    const fix = new LatLon(
      closest.coordinate!.getLatitude(),
      closest.coordinate!.getLongitude()
    )
    const miles = Math.round(fix.distanceTo(here) / 1852)
    const direction = [
      'north',
      'northeast',
      'east',
      'southeast',
      'south',
      'southwest',
      'west',
      'northwest',
    ][Math.round(fix.bearingTo(here) / 45) % 8]
    position =
      miles < 1
        ? `over ${closest.identifier}`
        : `${miles} ${miles === 1 ? 'mile' : 'miles'} ${direction} of ${closest.identifier}`
  }
  const airport = radioAirport(context, plane)
  const units = { transitionAltitudeFeet: airport?.transitionAltitudeFeet }
  const level =
    Math.abs(plane.fl - plane.fl_cleared) < 100
      ? `maintaining ${radioAltitude(plane.fl, units)}`
      : `crossing ${radioAltitude(plane.fl, units)}, ${plane.fl_cleared < plane.fl ? 'descending' : 'climbing'} to ${radioAltitude(plane.fl_cleared, units)}`
  return `${stationName(context, plane)}, ${plane.callsign}, with you, good ${timeGreeting(utcMillis)}, ${position}${!plane.motion.GROUND && next ? ` inbound to ${next}` : ''}${plane.motion.GROUND ? '' : `, ${level}`}.`
}
