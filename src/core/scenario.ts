import { Scenario } from './entities/Scenario'
import { Coordinate } from './valueObjects'

/** Validation before any simulation mutation; geographical bounds may exclude en-route legs. */
export const validateScenario = (scenario: Scenario): void => {
  if (
    !scenario.name.trim() ||
    !scenario.minCoordinates ||
    !scenario.maxCoordinates
  )
    throw new Error('Scenario name and bounds are required')
  const min = scenario.minCoordinates,
    max = scenario.maxCoordinates
  if (
    min.getLatitude() >= max.getLatitude() ||
    min.getLongitude() >= max.getLongitude()
  )
    throw new Error('Scenario bounds must be ordered')
  const coordinate = (c?: Coordinate) => {
    if (!c || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude))
      throw new Error('Missing coordinates')
    new Coordinate(c.getLatitude(), c.getLongitude())
  }
  coordinate(min)
  coordinate(max)
  if (
    !Number.isFinite(scenario.latitudeCenter) ||
    !Number.isFinite(scenario.longitudeCenter) ||
    scenario.latitudeCenter < min.getLatitude() ||
    scenario.latitudeCenter > max.getLatitude() ||
    scenario.longitudeCenter < min.getLongitude() ||
    scenario.longitudeCenter > max.getLongitude()
  )
    throw new Error('Invalid scenario center')
  const unique = (names: string[]) => {
    if (new Set(names).size !== names.length || names.some((n) => !n.trim()))
      throw new Error('Duplicate or empty scenario identifier')
  }
  unique(scenario.airports.map((a) => a.icao ?? ''))
  if (!scenario.airports.length)
    throw new Error('Scenario must contain an airport')
  unique(scenario.runways.map((r) => `${r.icao}/${r.name}`))
  for (const a of scenario.airports) {
    coordinate(a.coordinate)
    if (
      a.coordinate!.getLatitude() < min.getLatitude() ||
      a.coordinate!.getLatitude() > max.getLatitude() ||
      a.coordinate!.getLongitude() < min.getLongitude() ||
      a.coordinate!.getLongitude() > max.getLongitude()
    )
      throw new Error(`Airport outside bounds ${a.icao}`)
    if (!scenario.source && !a.runways?.length)
      throw new Error(`No runways for ${a.icao}`)
  }
  for (const r of scenario.runways) {
    if (
      !scenario.airports.some((a) => a.icao === r.icao) ||
      !r.name ||
      !Number.isFinite(r.heading?.degrees) ||
      (!scenario.source &&
        (!(Number(r.strip_length) > 0) || !(Number(r.strip_width) > 0)))
    )
      throw new Error(`Invalid runway ${r.icao}/${r.name}`)
    coordinate(r.coordinate1)
    if (r.coordinate2) coordinate(r.coordinate2)
  }
  const fixes = new Map<string, (typeof scenario.waypoints)[string][]>()
  for (const [name, w] of Object.entries(scenario.waypoints)) {
    if (name !== w.name) throw new Error(`Waypoint key mismatch ${name}`)
    new Coordinate(w.latitude, w.longitude)
    fixes.set(w.label, [...(fixes.get(w.label) ?? []), w])
  }
  unique(
    scenario.atsRoutes.map(
      (r) =>
        `${r.icao ?? ''}/${r.type}/${r.name}/${r.name2}/${r.type_number ?? ''}/${r.runwayName ?? ''}`
    )
  )
  for (const route of scenario.atsRoutes) {
    if (
      !route.name ||
      !route.legs.length ||
      (route.icao && !scenario.airports.some((a) => a.icao === route.icao))
    )
      throw new Error(`Invalid route ${route.name}`)
    if (
      route.runwayName &&
      route.runwayName !== 'ALL' &&
      !scenario.runways.some(
        (r) => r.icao === route.icao && r.name === route.runwayName
      )
    )
      throw new Error(`Invalid route runway ${route.name}`)
    for (const leg of route.legs) {
      if (!leg.type) throw new Error(`Missing leg type ${route.name}`)
      if (leg.coordinate) {
        coordinate(leg.coordinate)
        if (
          !fixes
            .get(leg.identifier)
            ?.some(
              (fix) =>
                Math.abs(fix.latitude - leg.coordinate!.getLatitude()) <=
                  0.05 &&
                Math.abs(fix.longitude - leg.coordinate!.getLongitude()) <= 0.05
            )
        )
          throw new Error(`Unknown fix ${leg.identifier}`)
      }
      for (const value of Object.values(leg))
        if (typeof value === 'number' && !Number.isFinite(value))
          throw new Error(`Invalid leg number ${route.name}`)
      for (const constraint of [leg.altitude_constraint, leg.speed_constraint])
        if (
          constraint !== undefined &&
          (!Number.isInteger(constraint) || constraint < 0 || constraint > 4)
        )
          throw new Error(`Invalid constraint ${route.name}`)
      for (const value of [
        ...(!scenario.source ? [leg.altitude_1, leg.altitude_2] : []),
        leg.speed_1,
        leg.speed_2,
        leg.distance,
        leg.track_distance,
        leg.leg_distance,
      ])
        if (value !== undefined && value < 0)
          throw new Error(`Negative constraint or distance ${route.name}`)
    }
  }
}
