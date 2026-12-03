import type { Scenario } from './entities/Scenario'
import { resolveFlightPlan } from './flight-plan'
import type { FlightPlan, HoldAuthority } from './fsm/plane/contracts'
import { Plane } from './entities/Plane'
import { AtsRoute, RouteType } from './entities/AtsRoute'
import { LatLon } from '../helpers/latlon'
import type { ScheduledFlight } from '../shared/protocol'
import {
  compatibleAircraftTypes,
  aircraftProfile,
  type AircraftType,
} from './aircraft-types'

export const SLOT_INTERVALS = [360, 240, 180, 120, 60] as const
export const PREVIEW_SECONDS = 180
export const routeKey = (r: AtsRoute) =>
  [r.icao, r.type, r.name, r.name2, r.type_number].join('/')
export type FlightOption = {
  airport: string
  remote: string
  direction: 'arrival' | 'departure'
  runway: string
  route: AtsRoute
  plan?: FlightPlan
  fallback?: HoldAuthority
  aircraftTypes: AircraftType[]
}
const difference = (a: number, b: number) =>
  Math.abs(((a - b + 540) % 360) - 180)

export const flightOptions = (scenario: Scenario): FlightOption[] => {
  const probe = new Plane()
  const executable = scenario.atsRoutes.filter((route) => {
    if (route.type !== RouteType.SID && route.type !== RouteType.STAR)
      return false
    if (route.legs.some((s) => ['VM', 'FM'].includes(s.type ?? '')))
      return false
    try {
      probe.followProcedure(route, scenario.waypoints)
      return true
    } catch {
      return false
    }
  })
  probe.dispose()
  const options: FlightOption[] = []
  for (const runway of scenario.runways) {
    const airport = scenario.airports.find((a) => a.icao === runway.icao)
    if (!airport?.coordinate || !runway.name) continue
    const origin = new LatLon(
      airport.coordinate.getLatitude(),
      airport.coordinate.getLongitude()
    )
    for (const direction of ['departure', 'arrival'] as const) {
      if (!(direction === 'departure' ? runway.takeoff : runway.landing))
        continue
      const aircraftTypes = compatibleAircraftTypes(
        runway,
        direction === 'arrival' ? 'landing' : 'takeoff'
      )
      if (!aircraftTypes.length) continue
      const routes = executable.filter(
        (r) =>
          r.icao === airport.icao &&
          r.type ===
            (direction === 'departure' ? RouteType.SID : RouteType.STAR) &&
          (!r.runwayName ||
            r.runwayName === 'ALL' ||
            r.runwayName === runway.name)
      )
      for (const {
        icao: remote,
        latitude,
        longitude,
      } of scenario.remoteAirports) {
        if (scenario.airports.some((a) => a.icao === remote)) continue
        const bearing = origin.bearingTo(new LatLon(latitude, longitude))
        const candidates = routes
          .flatMap((route) => {
            const legs =
              direction === 'departure' ? [...route.legs].reverse() : route.legs
            const point = legs.find((s) => s.coordinate)?.coordinate
            if (
              !point ||
              origin.distanceTo(
                new LatLon(point.getLatitude(), point.getLongitude())
              ) < 1852
            )
              return []
            const error = difference(
              bearing,
              origin.bearingTo(
                new LatLon(point.getLatitude(), point.getLongitude())
              )
            )
            return error <= 90 ? [{ route, error }] : []
          })
          .sort(
            (a, b) =>
              a.error - b.error ||
              routeKey(a.route).localeCompare(routeKey(b.route))
          )
        for (const candidate of candidates) {
          const route = candidate.route
          const last = [...route.legs].reverse().find((s) => s.coordinate)
          const fallback = last
            ? scenario.publishedHolds.find(
                (h) =>
                  h.fix === last.identifier &&
                  new LatLon(
                    h.coordinate.getLatitude(),
                    h.coordinate.getLongitude()
                  ).distanceTo(
                    new LatLon(
                      last.coordinate!.getLatitude(),
                      last.coordinate!.getLongitude()
                    )
                  ) < 185.2
              )
            : undefined
          const plan = resolveFlightPlan(
            direction === 'departure' ? airport.icao! : remote,
            direction === 'arrival' ? airport.icao! : remote,
            route,
            scenario.remoteTerminals[remote],
            scenario.airwayNetwork
          )
          if (
            scenario.airwayNetwork &&
            (!plan.complete ||
              !fallback ||
              (fallback.maximumAltitude !== undefined &&
                fallback.altitude > fallback.maximumAltitude))
          )
            continue
          options.push({
            airport: airport.icao!,
            remote,
            direction,
            runway: runway.name,
            route,
            plan,
            fallback,
            aircraftTypes,
          })
          break
        }
      }
    }
  }
  return options
}
export const makeFlight = (
  option: FlightOption,
  sequence: number,
  generation: number,
  slot: number,
  complexity: number,
  random: () => number
): ScheduledFlight => {
  const delaySeconds = Math.round(
    (random() * 2 - 1) * [30, 45, 60, 90, 120][complexity - 1]
  )
  const departure =
    option.direction === 'departure' ? option.airport : option.remote
  const destination =
    option.direction === 'arrival' ? option.airport : option.remote
  const aircraft = option.aircraftTypes[sequence % option.aircraftTypes.length]
  if (!aircraft) throw Error('No compatible aircraft for scheduled runway')
  return {
    id: `flight-${generation}-${sequence}`,
    callsign: `${['AZA', 'DLH', 'BAW', 'AFR', 'KLM'][sequence % 5]}${100 + sequence}`,
    aircraft,
    category: aircraftProfile(aircraft).category,
    direction: option.direction,
    airport: option.airport,
    departure,
    destination,
    runway: option.runway,
    procedure: option.route.name,
    routeKey: routeKey(option.route),
    scheduledSeconds: slot,
    estimatedSeconds: Math.max(0, slot + delaySeconds),
    delaySeconds,
    handoffSeconds: Math.max(
      0,
      slot + delaySeconds - (option.direction === 'arrival' ? 600 : 120)
    ),
    status: 'scheduled',
    groundDurationSeconds: 60 + Math.round(random() * 120),
    stand: `${option.direction === 'arrival' ? 'GATE' : 'STAND'} ${1 + (sequence % 80)}`,
  }
}
