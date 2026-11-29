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
