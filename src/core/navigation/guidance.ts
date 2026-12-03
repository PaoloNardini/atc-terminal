import type { Plane } from '../entities/Plane'
import type { AtsRoute } from '../entities/AtsRoute'
import type { Waypoint } from '../entities/Waypoint'
export { newNavigation, prepareProcedure } from '../fsm/plane/navigation'
export type { NavigationState } from '../fsm/plane/navigation'
export const assignProcedure = (
  plane: Plane,
  route: AtsRoute,
  waypoints: Readonly<Record<string, Waypoint>> = {}
) => plane.execute({ type: 'route', route, waypoints })
export const directTo = (plane: Plane, fix: Waypoint) =>
  plane.execute({ type: 'direct', fix })
export const planeInterceptRadial = (
  plane: Plane,
  waypoint?: Waypoint,
  radial = 0,
  inbound = true
) => plane.execute({ type: 'radial', waypoint, radial, inbound })
export const planeHoldingPattern = (
  plane: Plane,
  fix: Waypoint,
  radial: number,
  legNm: number,
  direction: string
) => plane.execute({ type: 'hold', fix, radial, legNm, direction })
export const planeAdvance2NextStep = (plane: Plane) =>
  plane.execute({ type: 'guidance' })
export const updateGuidance = (plane: Plane) =>
  plane.execute({ type: 'guidance' })
