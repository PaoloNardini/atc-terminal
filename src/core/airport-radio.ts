import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
export const radioAirport = (context: Context, plane?: Plane) => {
  const departure = plane?.schedule
    ? plane.schedule.direction === 'departure'
    : plane?.arrival
      ? false
      : plane?.departure || plane?.motion.isDeparting
  const icao =
    plane?.schedule?.airport ??
    plane?.runway?.icao ??
    (departure ? plane?.airp_dep : plane?.airp_dest)
  return (
    context.scenario.airports.find((airport) => airport.icao === icao) ??
    context.scenario.airports[0]
  )
}
const facilityNames: Record<string, string> = {
  APP: 'Approach',
  RDR: 'Radar',
  TWR: 'Tower',
  GND: 'Ground',
}
export const stationName = (
  context: Context,
  plane?: Plane,
  facility?: string
) => {
  const airport = radioAirport(context, plane)
  const departure = plane?.schedule
    ? plane.schedule.direction === 'departure'
    : plane?.arrival
      ? false
      : plane?.departure || plane?.motion.isDeparting
  const preferred = facility ?? (departure ? 'RDR' : 'APP')
  for (const type of [preferred, 'APP', 'RDR', 'TWR', 'GND']) {
    const record = airport?.communications?.find(
      (record) => record.type === type && record.callsign
    )
    if (!record) continue
    const name = record.callsign
      .replace(/\s+(APPROACH|RADAR|TOWER|GROUND)$/i, '')
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    return `${name} ${facilityNames[type]}`
  }
  return context.scenario.name ? `${context.scenario.name} control` : 'Control'
}
