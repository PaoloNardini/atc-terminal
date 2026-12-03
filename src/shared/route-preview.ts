import { LatLon } from '../helpers/latlon'
import type {
  CoordinateSnapshot,
  PlaneSnapshot,
  ScenarioSnapshot,
  ScheduledFlight,
  RoutePreviewLeg,
} from './protocol'
import type * as t from 'io-ts'
export type RoutePoint = t.TypeOf<typeof CoordinateSnapshot>
export type PreviewTarget = { planeId?: string; flightId?: string }

/** Break at non-geographic legs; never draw an invented link across a vector/altitude/hold leg. */
export const procedureSegments = (
  steps: {
    type?: string
    coordinate?: RoutePoint
    center?: RoutePoint
    navaidCoordinate?: RoutePoint
    turn_direction?: string
  }[]
): RoutePoint[][] => {
  const segments: RoutePoint[][] = []
  let current: RoutePoint[] = []
  for (const step of steps) {
    const origin = current[current.length - 1],
      centre = step.center ?? step.navaidCoordinate
    if (
      ['RF', 'AF'].includes(step.type ?? '') &&
      origin &&
      centre &&
      step.coordinate
    ) {
      const center = new LatLon(centre.latitude, centre.longitude),
        start = new LatLon(origin.latitude, origin.longitude),
        end = new LatLon(step.coordinate.latitude, step.coordinate.longitude)
      const bearing = center.bearingTo(start),
        sign = step.turn_direction === 'L' ? -1 : 1
      const sweep =
        (((sign * (center.bearingTo(end) - bearing)) % 360) + 360) % 360
      const radius = center.distanceTo(end)
      for (let angle = 5; angle < sweep; angle += 5) {
        const p = center.destinationPoint(radius, bearing + sign * angle)
        current.push({ latitude: p.lat, longitude: p.lon })
      }
      current.push({ ...step.coordinate })
    } else if (
      step.coordinate &&
      ['IF', 'TF', 'DF', 'CF'].includes(step.type ?? '')
    ) {
      current.push({ ...step.coordinate })
    } else {
      if (current.length) segments.push(current)
      current = []
    }
  }
  if (current.length) segments.push(current)
  return segments
}
export const resolveRoutePreview = (
  target: PreviewTarget | undefined,
  planes: Map<string, PlaneSnapshot>,
  flights: ScheduledFlight[],
  scenario: ScenarioSnapshot | null
):
  | {
      callsign: string
      segments: RoutePoint[][]
      routeName: string
      legs: t.TypeOf<typeof RoutePreviewLeg>[]
      airport?: string
      runway?: string
      mode: string
    }
  | undefined => {
  if (!target) return
  const flight = target.flightId
    ? flights.find((f) => f.id === target.flightId)
    : undefined
  const plane =
    planes.get(target.planeId ?? flight?.planeId ?? '') ??
    (target.flightId
      ? [...planes.values()].find((p) => p.scheduleId === target.flightId)
      : undefined)
  if (plane)
    return {
      callsign: plane.callsign,
      routeName:
        plane.navigation?.mode === 'procedure'
          ? (plane.procedure ?? 'Procedure')
          : (plane.navigation?.mode ?? 'No assigned route'),
      legs: plane.navigation?.previewLegs ?? [],
      airport: plane.approach?.airport ?? plane.schedule?.airport,
      runway: plane.runway,
      mode: plane.approach
        ? `${plane.approach.kind} ${plane.approach.phase} · ${plane.approach.verticalMode}${plane.approach.reason ? ` · ${plane.approach.reason}` : ''}`
        : (plane.navigation?.mode ?? 'unassigned'),
      segments: plane.navigation?.previewSegments ?? [],
    }
  if (target.planeId || !flight || flight.status !== 'scheduled') return
  const route = scenario?.atsRoutes.find(
    (r) =>
      [r.icao, r.type, r.name, r.name2, r.type_number].join('/') ===
      flight.routeKey
  )
  return {
    callsign: flight.callsign,
    routeName: flight.procedure,
    legs: route?.legs ?? [],
    airport: flight.airport,
    runway: flight.runway,
    mode: 'scheduled procedure',
    segments: route ? procedureSegments(route.legs) : [],
  }
}

export const routeConstraintText = (
  kind: 'altitude' | 'speed',
  code?: number,
  first?: number,
  second?: number
) => {
  if (!code || first === undefined) return undefined
  const unit = kind === 'altitude' ? 'ft' : 'kt'
  const relation =
    code === 1
      ? 'at'
      : code === 2
        ? 'at or above'
        : code === 3
          ? 'at or below'
          : 'between'
  return `${kind} ${relation} ${first}${code === 4 && second !== undefined ? ` and ${second}` : ''} ${unit}`
}
