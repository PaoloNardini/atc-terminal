import type { PlaneSnapshot, ScenarioSnapshot } from '../../src/shared/protocol'
export interface RadarDisplay {
  replaceState(scenario: ScenarioSnapshot | null, planes: PlaneSnapshot[]): void
  upsertPlane(plane: PlaneSnapshot): void
}
