import type {
  CoordinateSnapshot,
  PlaneSnapshot,
  ScenarioSnapshot,
  ScheduledFlight,
} from './protocol'
import type * as t from 'io-ts'
export type RoutePoint = t.TypeOf<typeof CoordinateSnapshot>
export type PreviewTarget = { planeId?: string; flightId?: string }

/** Break at non-geographic legs; never draw an invented link across a vector/altitude/hold leg. */
export const procedureSegments = (
  steps: { type?: string; coordinate?: RoutePoint }[]
): RoutePoint[][] => {
  const segments: RoutePoint[][] = []
  let current: RoutePoint[] = []
  for (const step of steps) {
    if (step.coordinate && ['IF', 'TF', 'DF', 'CF'].includes(step.type ?? '')) {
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
): { callsign: string; segments: RoutePoint[][] } | undefined => {
  if (!target) return
  const flight = target.flightId
    ? flights.find((f) => f.id === target.flightId)
    : undefined
  const plane = planes.get(target.planeId ?? flight?.planeId ?? '')
  if (plane)
    return {
      callsign: plane.callsign,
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
    segments: route ? procedureSegments(route.legs) : [],
  }
}
