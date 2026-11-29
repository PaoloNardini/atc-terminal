import { NavaidType, Waypoint } from '../../../core/entities/Waypoint'
import {
  addWaypoint,
  Bounds,
  coordinates,
  inside,
  numeric,
  rows,
} from './parse'

export const parseWaypoints = (
  text: string,
  bounds: Bounds
): Record<string, Waypoint> => {
  const result: Record<string, Waypoint> = {}
  for (const w of rows(text)) {
    if (w.length < 3) throw new Error('Malformed waypoint row')
    const c = coordinates(w[1], w[2])
    if (inside(c, bounds)) {
      const fix = addWaypoint(result, w[0].toUpperCase(), c)
      fix.isWaypoint = true
      fix.useCounter++
    }
  }
  return result
}
export const parseNavaids = (
  text: string,
  bounds: Bounds,
  waypoints: Record<string, Waypoint>
): void => {
  for (const w of rows(text)) {
    if (w.length < 10) throw new Error('Malformed navaid row')
    const c = coordinates(w[6], w[7])
    if (!inside(c, bounds)) continue
    const n = addWaypoint(waypoints, w[0].toUpperCase(), c)
    n.freq = numeric(w[2])
    n.isNavaid = true
    n.useCounter++
    if (w[1].includes('ILS/CAT III'))
      n.navaidType = NavaidType.NAVAID_TYPE_ILS_CAT_3
    else if (w[1].includes('ILS/CAT II'))
      n.navaidType = NavaidType.NAVAID_TYPE_ILS_CAT_2
    else if (/ILS|LDA/.test(w[1]))
      n.navaidType = NavaidType.NAVAID_TYPE_ILS_CAT_1
    else if (n.freq >= 108 && n.freq <= 118)
      n.navaidType =
        n.navaidType === NavaidType.NAVAID_TYPE_NDB
          ? NavaidType.NAVAID_TYPE_VORDMENDB
          : NavaidType.NAVAID_TYPE_VORDME
    else if (n.freq >= 200 && n.freq <= 500)
      n.navaidType =
        n.navaidType === NavaidType.NAVAID_TYPE_VORDME
          ? NavaidType.NAVAID_TYPE_VORDMENDB
          : NavaidType.NAVAID_TYPE_NDB
  }
}
