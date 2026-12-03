import type { Plane } from '../entities/Plane'
import type { Scenario } from '../entities/Scenario'
export { approachAvailability } from '../fsm/plane/approach'
export type { ApproachState } from '../fsm/plane/approach'
export const clearApproach = (
  plane: Plane,
  scenario: Scenario,
  request: { runway: string; procedure?: string; transition?: string },
  confirmed = false
) => plane.execute({ type: 'approach', scenario, request, confirmed })
export const goAround = (plane: Plane, reason = 'ATC go-around') =>
  plane.execute({ type: 'goaround', reason })
