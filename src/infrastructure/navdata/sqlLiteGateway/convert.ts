import {
  AtsRoute,
  RouteType,
  Step,
  StepType,
} from '../../../core/entities/AtsRoute'
import { Scenario } from '../../../core/entities/Scenario'
import { Waypoint } from '../../../core/entities/Waypoint'
import { Coordinate } from '../../../core/valueObjects/Coordinate'
import { normalizeHeading } from '../../../core/motion'

/** Navigraph DFD v1: https://developers.navigraph.com/docs/navigation-data/dfd-data-format */
export type Row = Record<string, string | number | null>
export const text = (value: Row[string]) =>
  value == null ? '' : String(value).trim()
export const number = (value: Row[string]) =>
  value == null || value === '' ? undefined : Number(value)
export const coordinate = (lat: Row[string], lon: Row[string]) =>
  number(lat) === undefined || number(lon) === undefined
    ? undefined
    : new Coordinate(Number(lat), Number(lon))
export const runwayName = (value: Row[string]) => text(value).replace(/^RW/, '')
export const addFix = (
  s: Scenario,
  label: string,
  c: Coordinate,
  id?: string
) => {
  const key = id || `${label}@${c.getLatitude()},${c.getLongitude()}`
  const existing =
    s.waypoints[key] ??
    Object.values(s.waypoints).find(
      (w) =>
        w.label === label &&
        Math.abs(w.latitude - c.getLatitude()) < 0.0000001 &&
        Math.abs(w.longitude - c.getLongitude()) < 0.0000001
    )
  if (
    existing &&
    (Math.abs(existing.latitude - c.getLatitude()) > 0.0001 ||
      Math.abs(existing.longitude - c.getLongitude()) > 0.0001)
  )
    throw Error(`Conflicting coordinates for ${label}`)
  const w =
    existing ??
    Object.assign(new Waypoint(), {
      name: key,
      label,
      latitude: c.getLatitude(),
      longitude: c.getLongitude(),
      coordinate: c,
    })
  s.waypoints[w.name] = w
  return w
}
export const decodeAltitude = (row: Row) => {
  const code = text(row.altitude_description),
    a = number(row.altitude1),
    b = number(row.altitude2)
  const constraints: Record<string, number> = {
    '': 1,
    '@': 1,
    '+': 2,
    '-': 3,
    B: 4,
    C: 2,
    G: 1,
    H: 2,
    I: 1,
    J: 2,
    V: 2,
    X: 1,
    Y: 3,
  }
  if (!(code in constraints))
    throw Error(`Unknown altitude description ${code}`)
  return {
    altitude_constraint:
      (code === 'C' ? b : a) === undefined ? 0 : constraints[code],
    altitude_1: code === 'C' ? b : a,
    altitude_2: code === 'B' ? b : undefined,
    glideAltitude: ['G', 'H', 'I', 'J', 'V', 'X', 'Y'].includes(code)
      ? b
      : undefined,
  }
}
const convertStep = (r: Row, scenario: Scenario, variation: number): Step => {
  if (!Object.values(StepType).includes(text(r.path_termination) as StepType))
    throw Error(`Unknown termination ${r.path_termination}`)
  const c = coordinate(r.waypoint_latitude, r.waypoint_longitude)
  const label = text(r.waypoint_identifier)
  const description = String(r.waypoint_description_code ?? '') // positions/spaces are significant
  if (c && label) {
    const w = addFix(scenario, label, c, text(r.id))
    w.isFix = w.isRouteFix = true
    w.useCounter++
  }
  const course = number(r.magnetic_course)
  const speed = number(r.speed_limit)
  const distance = number(r.route_distance_holding_distance_time)
  return Object.assign(new Step(), {
    type: text(r.path_termination),
    identifier: label,
    coordinate: c,
    source: {
      sequence: Number(r.seqno),
      reference: text(r.id),
      description,
      magneticCourse: course,
    },
    heading:
      course === undefined ? undefined : normalizeHeading(course + variation),
    navaid_id: text(r.recommanded_navaid) || undefined,
    navaidCoordinate: coordinate(
      r.recommanded_navaid_latitude,
      r.recommanded_navaid_longitude
    ),
    center: coordinate(r.center_waypoint_latitude, r.center_waypoint_longitude),
    arcRadius: number(r.arc_radius),
    track_distance: number(r.rho),
    track_bearing:
      number(r.theta) === undefined
        ? undefined
        : normalizeHeading(Number(r.theta) + variation),
    distance: text(r.distance_time) === 'T' ? undefined : distance,
    leg_distance: text(r.distance_time) === 'T' ? undefined : distance,
    legMinutes: text(r.distance_time) === 'T' ? distance : undefined,
    turn_direction: text(r.turn_direction) || undefined,
    verticalAngle: number(r.vertical_angle),
    flyOver: description[1] === 'Y',
    ...decodeAltitude(r),
    speed_constraint:
      speed === undefined
        ? 0
        : text(r.speed_limit_description) === '+'
          ? 2
          : text(r.speed_limit_description) === '-'
            ? 3
            : 1,
    speed_1: speed,
  })
}
const applicability = (transition: string, scenario: Scenario) => {
  if (!transition.startsWith('RW')) return []
  const name = runwayName(transition)
  if (name.endsWith('B'))
    return scenario.runways
      .filter((r) => r.name?.startsWith(name.slice(0, -1)))
      .map((r) => r.name!)
  if (name === 'ALL') return scenario.runways.map((r) => r.name!)
  return [name]
}
const joined = (segments: Step[][]) => {
  const result: Step[] = []
  for (const segment of segments) {
    for (let i = 0; i < segment.length; i++) {
      const step = segment[i],
        previous = result[result.length - 1]
      if (
        i === 0 &&
        step.type === StepType.IF &&
        previous?.coordinate &&
        step.coordinate &&
        previous.identifier === step.identifier &&
        Math.abs(
          previous.coordinate.getLatitude() - step.coordinate.getLatitude()
        ) < 0.0001 &&
        Math.abs(
          previous.coordinate.getLongitude() - step.coordinate.getLongitude()
        ) < 0.0001
      ) {
        result[result.length - 1] = Object.assign(new Step(), previous, step)
      } else result.push(step)
    }
  }
  return result
}
export const convertProcedures = (
  rows: Row[],
  table: string,
  scenario: Scenario,
  variation: number
): AtsRoute[] => {
  const groups = new Map<
    string,
    {
      name: string
      type: string
      transition: string
      steps: Step[]
      issue?: string
    }
  >()
  for (const r of rows) {
    const name = text(r.procedure_identifier),
      type = text(r.route_type),
      transition = text(r.transition_identifier)
    const key = [name, type, transition].join('/')
    let g = groups.get(key)
    if (!g) {
      g = { name, type, transition, steps: [] }
      groups.set(key, g)
    }
    if (g.steps.some((s) => s.source?.sequence === Number(r.seqno)))
      g.issue = `Ambiguous duplicate source sequence ${key}/${r.seqno}`
    g.steps.push(convertStep(r, scenario, variation))
  }
  for (const g of groups.values())
    g.steps.sort((a, b) => a.source!.sequence - b.source!.sequence)
  const routes: AtsRoute[] = []
  const airport = scenario.airports[0].icao!
  const make = (
    name: string,
    type: RouteType,
    segments: typeof groups extends Map<string, infer G> ? G[] : never,
    runway?: string
  ) => {
    const transitions = segments.map((s) => s.transition).filter(Boolean)
    const route = Object.assign(new AtsRoute(), {
      icao: airport,
      name,
      type,
      runwayName: runway,
      name2:
        [runway, ...transitions.filter((t) => !t.startsWith('RW'))]
          .filter(Boolean)
          .join('-') || 'ALL',
      type_number: segments.map((s) => s.type).join('-'),
      source: { table, routeTypes: segments.map((s) => s.type), transitions },
      legs: joined(segments.map((s) => s.steps)),
      issue: segments.find((s) => s.issue)?.issue,
    })
    routes.push(route)
    return route
  }
  for (const name of new Set([...groups.values()].map((g) => g.name))) {
    const gs = [...groups.values()].filter((g) => g.name === name)
    if (table === 'tbl_iaps') {
      for (const g of gs.filter((g) => g.type !== 'A' && g.type !== 'Z')) {
        const map = g.steps.findIndex((s) => s.source?.description[3] === 'M')
        const runwayStep = g.steps.find((s) =>
          s.source?.reference?.startsWith('tbl_runways|')
        )
        const fromName = name.match(/^[A-Z](\d{2}[LRCT]?)/)?.[1]
        const runway = runwayStep
          ? runwayName(runwayStep.identifier)
          : fromName && scenario.runways.some((r) => r.name === fromName)
            ? fromName
            : undefined
        const missed = gs.find((s) => s.type === 'Z')
        const route = make(
          name,
          RouteType.FINAL,
          missed ? [g, missed] : [g],
          runway
        )
        route.name2 = [runway || 'CIRCLING', g.transition]
          .filter(Boolean)
          .join('-')
        route.approachKind =
          g.type === 'I'
            ? 'ILS'
            : ['R', 'P', 'F', 'J'].includes(g.type)
              ? 'RNAV'
              : 'CONVENTIONAL'
        route.type_number = g.type === 'R' ? 'G' : g.type
        route.fafIndex = g.steps.findIndex(
          (s) => s.source?.description[3] === 'F'
        )
        route.mapFixPos = map < 0 ? undefined : map + 1
        route.mapFixName = map < 0 ? undefined : g.steps[map].identifier
        route.glideAngle =
          Math.abs(g.steps.find((s) => s.verticalAngle)?.verticalAngle ?? 0) ||
          undefined
        for (const t of gs.filter((g) => g.type === 'A')) {
          const tr = make(name, RouteType.APPTR, [t], runway)
          tr.type_number = t.transition
        }
      }
      continue
    }
    const sid = table === 'tbl_sids'
    const families = sid
      ? [
          ['1', '2', '3'],
          ['4', '5', '6'],
          ['F', 'M', 'S'],
          ['T', '', 'V'],
          ['', '0', ''],
        ]
      : [
          ['1', '2', '3'],
          ['4', '5', '6'],
          ['7', '8', '9'],
          ['F', 'M', 'S'],
        ]
    for (const [first, common, last] of families) {
      const left = gs.filter((g) => g.type === first),
        middle = gs.filter((g) => g.type === common),
        right = gs.filter((g) => g.type === last)
      if (!left.length && !middle.length && !right.length) continue
      for (const l of left.length ? left : [undefined])
        for (const m of middle.length ? middle : [undefined])
          for (const r of right.length ? right : [undefined]) {
            const selected = [l, m, r].filter(
              (g): g is NonNullable<typeof g> => !!g
            )
            const runwayTransitions = selected
              .filter((g) => g.transition.startsWith('RW'))
              .map((g) => applicability(g.transition, scenario))
            const runways = runwayTransitions.length
              ? runwayTransitions.reduce((a, b) =>
                  a.filter((v) => b.includes(v))
                )
              : [undefined]
            for (const runway of runways)
              make(name, sid ? RouteType.SID : RouteType.STAR, selected, runway)
          }
    }
  }
  // Shared approach transitions can be repeated for distinct source final variants.
  return [
    ...new Map(
      routes.map((r) => [
        [r.icao, r.type, r.name, r.name2, r.type_number, r.runwayName].join(
          '/'
        ),
        r,
      ])
    ).values(),
  ]
}
