import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import type { Runway } from './entities/Runway'
import { Coordinate } from './valueObjects/Coordinate'
import { LatLon } from '../helpers/latlon'
import type { FlightPlan } from './fsm/plane/contracts'
export type AirwayPoint = {
  id: string
  name: string
  latitude: number
  longitude: number
}
export type AirwayEdge = {
  to: string
  airway: string
  minimum?: number
  maximum?: number
  distance: number
}
export type AirwayNetwork = {
  points: Record<string, AirwayPoint>
  edges: Record<string, AirwayEdge[]>
}
export type TerminalData = {
  icao: string
  runways: Runway[]
  routes: AtsRoute[]
}
export const makeAirwayNetwork = (): AirwayNetwork => ({
  points: {},
  edges: {},
})
export const airwayPointKey = (
  name: string,
  latitude: number,
  longitude: number
) => `${name}@${latitude.toFixed(5)},${longitude.toFixed(5)}`
/** Geodesic A* on published, direction-aware airway edges. No invented off-airway joins. */
export const airwayRoute = (
  network: AirwayNetwork,
  start: Step,
  end: Step
): AtsRoute | undefined => {
  if (!start.coordinate || !end.coordinate) return
  const match = (s: Step) =>
    Object.values(network.points).find(
      (p) =>
        p.name === s.identifier &&
        new LatLon(p.latitude, p.longitude).distanceTo(
          new LatLon(s.coordinate!.getLatitude(), s.coordinate!.getLongitude())
        ) < 185.2
    )
  const from = match(start),
    to = match(end)
  if (!from || !to) return
  const goal = new LatLon(to.latitude, to.longitude),
    cost = new Map<string, number>([[from.id, 0]]),
    previous = new Map<string, { id: string; edge: AirwayEdge }>()
  const heap: { id: string; priority: number }[] = []
  const push = (id: string, priority: number) => {
    let i = heap.push({ id, priority }) - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heap[p].priority <= priority) break
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = () => {
    const result = heap[0],
      last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      while (true) {
        let k = i,
          l = i * 2 + 1,
          r = l + 1
        if (l < heap.length && heap[l].priority < heap[k].priority) k = l
        if (r < heap.length && heap[r].priority < heap[k].priority) k = r
        if (k === i) break
        ;[heap[k], heap[i]] = [heap[i], heap[k]]
        i = k
      }
    }
    return result
  }
  push(from.id, 0)
  const visited = new Set<string>()
  while (heap.length) {
    const current = pop().id
    if (visited.has(current)) continue
    if (current === to.id) break
    visited.add(current)
    for (const edge of network.edges[current] ?? []) {
      if (
        edge.minimum !== undefined &&
        edge.maximum !== undefined &&
        edge.minimum > edge.maximum
      )
        continue
      const distance = cost.get(current)! + edge.distance
      if (distance >= (cost.get(edge.to) ?? Infinity)) continue
      cost.set(edge.to, distance)
      previous.set(edge.to, { id: current, edge })
      const p = network.points[edge.to]
      push(
        edge.to,
        distance + new LatLon(p.latitude, p.longitude).distanceTo(goal)
      )
    }
  }
  if (from.id !== to.id && !previous.has(to.id)) return
  const nodes: { point: AirwayPoint; edge?: AirwayEdge }[] = [{ point: to }]
  let cursor = to.id
  while (cursor !== from.id) {
    const p = previous.get(cursor)!
    nodes[nodes.length - 1].edge = p.edge
    cursor = p.id
    nodes.push({ point: network.points[cursor] })
  }
  nodes.reverse()
  return Object.assign(new AtsRoute(), {
    name: 'ENROUTE',
    name2: `${start.identifier}-${end.identifier}`,
    type: RouteType.ATS,
    legs: nodes.map(({ point, edge }, i) =>
      Object.assign(new Step(), {
        identifier: point.name,
        coordinate: new Coordinate(point.latitude, point.longitude),
        type: i ? StepType.TF : StepType.IF,
        altitude_constraint:
          edge?.minimum !== undefined
            ? edge.maximum !== undefined
              ? 4
              : 2
            : edge?.maximum !== undefined
              ? 3
              : 0,
        altitude_1: edge?.minimum ?? edge?.maximum,
        altitude_2: edge?.minimum !== undefined ? edge.maximum : undefined,
      })
    ),
  })
}
const geographic = (route: AtsRoute) => route.legs.filter((s) => s.coordinate)
export const resolveFlightPlan = (
  origin: string,
  destination: string,
  local: AtsRoute,
  remote: TerminalData | undefined,
  network: AirwayNetwork | undefined
): FlightPlan => {
  const unavailable = (issue: string): FlightPlan => ({
    revision: 1,
    rules: 'IFR',
    origin,
    destination,
    segments: [local],
    complete: false,
    issue,
  })
  if (!network || !remote)
    return unavailable(
      'Full IFR route data is not available for the remote airport'
    )
  const departure = local.type === RouteType.SID
  const candidates = remote.routes.filter(
    (r) =>
      r.type === (departure ? RouteType.STAR : RouteType.SID) &&
      !r.issue &&
      !r.legs.some((s) => ['VM', 'FM'].includes(s.type ?? ''))
  )
  for (const terminal of candidates) {
    const a = departure ? local : terminal,
      b = departure ? terminal : local
    const first = geographic(a).slice(-1)[0],
      last = geographic(b)[0]
    if (!first || !last) continue
    const enroute = airwayRoute(network, first, last)
    if (enroute)
      return {
        revision: 1,
        rules: 'IFR',
        origin,
        destination,
        segments: [a, enroute, b],
        complete: true,
      }
  }
  return unavailable(
    'No continuous published airway connection between the selected departure and arrival procedures'
  )
}
