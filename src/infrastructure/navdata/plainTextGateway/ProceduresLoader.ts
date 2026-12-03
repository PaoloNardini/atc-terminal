import {
  AtsRoute,
  RouteType,
  Runway,
  Step,
  StepType,
  Waypoint,
} from '../../../core/entities'
import { STATUS_FINAL } from '../../../core/constants'
import { addWaypoint, coordinates, numeric, rows } from './parse'

/** Source feet, knots, degrees and nautical miles are retained. Unsupported leg kinds remain identifiable. */
export const parseProcedures = (
  text: string,
  icao: string,
  runways: Runway[],
  waypoints: Record<string, Waypoint>
): AtsRoute[] => {
  const routes: AtsRoute[] = []
  let route: AtsRoute | undefined
  for (const w of rows(text)) {
    if (['SID', 'STAR', 'APPTR', 'FINAL'].includes(w[0])) {
      if (w.length < 3 || !w[1])
        throw new Error(`Malformed procedure header for ${icao}`)
      route = Object.assign(new AtsRoute(), {
        icao,
        name: w[1],
        name2: w[2],
        type: w[0] as RouteType,
        type_number: w[3],
      })
      if (w[0] === 'FINAL') {
        route.finalFixName = w[2]
        route.mapFixPos = numeric(w[4])
      }
      if (w[2] === 'ALL' || runways.some((r) => r.name === w[2]))
        route.runwayName = w[2]
      // SID/STAR name2 can be a named transition rather than a runway.
      if (/^\d{2}[LRC]?$/.test(w[2]) && !route.runwayName)
        throw new Error(`Unknown procedure runway ${icao}/${w[2]}`)
      routes.push(route)
      continue
    }
    if (!route || !/^[A-Z]{1,2}$/.test(w[0]))
      throw new Error(`Malformed procedure leg for ${icao}`)
    if (!Object.values(StepType).includes(w[0] as StepType))
      throw new Error(`Unknown leg encoding ${w[0]}`)
    const step = Object.assign(new Step(), {
      type: w[0] as StepType,
      sourceFields: [...w],
    })
    const assign = (fields: [keyof Step, number][]) => {
      for (const [key, index] of fields)
        Object.assign(step, { [key]: numeric(w[index]) })
    }
    const constraints = (index: number) =>
      assign([
        ['altitude_constraint', index],
        ['altitude_1', index + 1],
        ['altitude_2', index + 2],
        ['speed_constraint', index + 3],
        ['speed_1', index + 4],
        ['speed_2', index + 5],
      ])
    const direction = (index: number) => {
      const n = numeric(w[index])
      if (![0, 1, 2].includes(n)) throw new Error('Invalid turn direction')
      step.turn_direction = n === 0 ? undefined : n === 1 ? 'L' : 'R'
    }
    if (
      [
        'IF',
        'TF',
        'CF',
        'DF',
        'FD',
        'FA',
        'HA',
        'HF',
        'HM',
        'AF',
        'RF',
        'FC',
        'FM',
      ].includes(w[0])
    ) {
      step.identifier = w[1]
      step.coordinate = coordinates(w[2], w[3])
      const fix = addWaypoint(waypoints, step.identifier, step.coordinate)
      fix.isRouteFix = true
      fix.isWaypoint = true
      fix.useCounter++
      if (w[0] === 'IF') {
        fix.isFix = true
        fix.isWaypoint = false
      }
    }
    switch (w[0]) {
      case 'IF':
        step.navaid_id = w[4]
        assign([
          ['track_bearing', 5],
          ['track_distance', 6],
        ])
        constraints(7)
        break
      case 'FC':
      case 'TF':
      case 'CF':
      case 'FD':
      case 'HA':
      case 'HF':
      case 'HM':
        direction(4)
        step.navaid_id = w[5]
        assign([
          ['track_bearing', 6],
          ['track_distance', 7],
          ['heading', 8],
        ])
        assign([
          [['HA', 'HF', 'HM'].includes(w[0]) ? 'leg_distance' : 'distance', 9],
        ])
        constraints(10)
        break
      case 'DF':
        direction(4)
        step.navaid_id = w[5]
        assign([
          ['track_bearing', 6],
          ['track_distance', 7],
        ])
        constraints(8)
        break
      case 'CA':
      case 'VA':
        direction(1)
        assign([
          ['heading', 2],
          ['altitude_constraint', 3],
          ['altitude_1', 4],
          ['altitude_2', 5],
        ])
        break
      case 'CD':
        step.navaid_id = w[5]
        assign([
          ['heading', 8],
          ['track_distance', 9],
        ])
        constraints(10)
        break
      case 'CI':
      case 'VI':
      case 'VM':
      case 'V':
        direction(1)
        assign([['heading', 4]])
        if (w.length >= 11) constraints(5)
        break
      case 'FA':
        assign([['heading', 8]])
        constraints(9)
        break
      case 'AF':
        direction(4)
        step.navaid_id = w[5]
        assign([
          ['track_bearing', 6],
          ['track_distance', 7],
          ['heading', 8],
        ])
        constraints(9)
        break
      case 'CR':
        direction(1)
        step.navaid_id = w[2]
        assign([
          ['track_bearing', 3],
          ['heading', 4],
        ])
        constraints(5)
        break
      // RF/FM are preserved for later guidance implementation, never silently recast as another type.
      default:
        break
    }
    if (step.navaid_id && !waypoints[step.navaid_id])
      throw new Error(`Unknown navaid ${icao}/${step.navaid_id}`)
    if (route.type === RouteType.FINAL) step.change_flight_status = STATUS_FINAL
    route.addLeg(step)
  }
  for (const procedure of routes) {
    if (procedure.type !== RouteType.FINAL) continue
    procedure.fafIndex = procedure.legs.findIndex(
      (leg) => leg.sourceFields?.[leg.sourceFields.length - 2] === '2'
    )
    if (procedure.fafIndex < 0) procedure.fafIndex = undefined
    const map = procedure.mapFixPos
    if (map && Number.isInteger(map) && map > 0 && map <= procedure.legs.length)
      procedure.mapFixName = procedure.legs[map - 1].identifier
  }
  return routes
}
