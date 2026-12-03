import type { WeatherReport } from '../../shared/protocol'
import { Airport, Plane } from '.'
import { Coordinate } from '../valueObjects'
import { AtsRoute } from './AtsRoute'
import { Runway } from './Runway'
import { Waypoint } from './Waypoint'

export class Scenario {
  airwayNetwork?: import('../flight-plan').AirwayNetwork
  remoteTerminals: Record<string, import('../flight-plan').TerminalData> = {}
  publishedHolds: import('../fsm/plane/contracts').HoldAuthority[] = []
  source?: { cycle: string; version: string }
  diagnostics: string[] = []
  remoteAirports: { icao: string; latitude: number; longitude: number }[] = []
  weather: WeatherReport[] = []
  name: string = ''
  minCoordinates?: Coordinate
  maxCoordinates?: Coordinate
  airports: Airport[] = []
  runways: Runway[] = []
  procedures: AtsRoute[] = []
  atsRoutes: AtsRoute[] = []
  waypoints: Record<string, Waypoint> = {}
  initialPlanes: Plane[] = [] // Initial planes situation at scenario startup
  latitudeCenter: number = 0
  longitudeCenter: number = 0
}
