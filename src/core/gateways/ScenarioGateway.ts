import { Scenario } from '../entities/Scenario'
import type {
  AirportSearch,
  AirportPreview,
} from '../../shared/airport-catalogue'
export interface ScenarioGateway {
  loadScenarioByName(name: string): Promise<Scenario>
  loadScenarioByAirportCode(icao: string): Promise<Scenario>
  searchAirports?(query: string, offset?: number): Promise<AirportSearch>
  previewAirport?(icao: string): Promise<AirportPreview>
  ready?(): Promise<void>
  close?(): Promise<void>
}
