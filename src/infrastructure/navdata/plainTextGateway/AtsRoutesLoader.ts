import {
  AtsRoute,
  RouteType,
  Step,
  StepType,
  Waypoint,
} from '../../../core/entities'
import {
  addWaypoint,
  Bounds,
  coordinates,
  inside,
  numeric,
  rows,
} from './parse'

export const parseAtsRoutes = (
  text: string,
  bounds: Bounds,
  waypoints: Record<string, Waypoint>
): AtsRoute[] => {
  const routes: AtsRoute[] = []
  let route: AtsRoute | undefined
  const finish = () => {
    if (
      route?.legs.some(
        (leg) => leg.coordinate && inside(leg.coordinate, bounds)
      )
    ) {
      route.name2 = `${route.legs[0].identifier}-${route.legs[route.legs.length - 1].identifier}`
      routes.push(route)
      for (const leg of route.legs)
        if (leg.coordinate) {
          const fix = addWaypoint(waypoints, leg.identifier, leg.coordinate)
          fix.isAts = true
          fix.useCounter++
        }
    }
  }
  for (const w of rows(text)) {
    if (w[0] === 'A' && w.length === 3) {
      finish()
      route = Object.assign(new AtsRoute(), { name: w[1], type: RouteType.ATS })
    } else if (w[0] === 'S' && route && w.length >= 10) {
      const start = Object.assign(new Step(), {
        type: StepType.DF,
        identifier: w[1],
        coordinate: coordinates(w[2], w[3]),
        heading: numeric(w[8]),
        distance: numeric(w[9]),
      })
      route.addLeg(start)
      // ATS rows describe segments: keep their final endpoint as well as starts.
      const end = Object.assign(new Step(), {
        type: StepType.DF,
        identifier: w[4],
        coordinate: coordinates(w[5], w[6]),
      })
      if (
        route.legs.length > 1 &&
        route.legs[route.legs.length - 2].identifier === start.identifier
      )
        route.legs.splice(route.legs.length - 2, 1)
      route.addLeg(end)
    } else throw new Error('Malformed ATS row')
  }
  finish()
  return routes
}
