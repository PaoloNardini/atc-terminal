import type { Communication, TrafficSnapshot } from '../../shared/protocol'
import { randomUUID } from 'crypto'
import { AtsRoute } from './AtsRoute'
import { Parameters } from './Parameters'
import { Plane } from './Plane'
import { Runway } from './Runway'
import { Scenario } from './Scenario'
import { Waypoint } from './Waypoint'

export class Context {
  readonly simulationId: string
  utcStartMillis = 0
  elapsedSeconds = 0
  discardedSeconds = 0
  paused = false
  rate: 1 | 2 | 3 | 5 = 1
  constructor(simulationId: string = randomUUID()) {
    this.simulationId = simulationId
  }
  traffic: TrafficSnapshot = {
    running: false,
    complexity: 1,
    previewSeconds: 180,
    flights: [],
    issues: [],
  }
  radioChannel: { waitingFor?: string; until: number } = { until: 0 }
  radioConversation: { planeId?: string; until: number } = { until: 0 }
  communications: Communication[] = []
  generation = 0
  revision = 0

  mainTimer: number = 0
  lastTimer: number = 0
  scenario: Scenario = new Scenario()
  parameters: Parameters = new Parameters()
  planes: Plane[] = []
  // waypoints: Record<string, Waypoint> = {}
  // atsRoutes: AtsRoute[] = []

  findPlaneByCallsign(callsign: string): Plane | undefined {
    return this.planes.find((plane) => {
      return plane.callsign?.substring(0, callsign.length) == callsign
    })
  }

  findWaypointByName(wpName: string): Waypoint | undefined {
    if (this.scenario.waypoints[wpName]) {
      return this.scenario.waypoints[wpName]
    }
    const matches = Object.values(this.scenario.waypoints).filter(
      (w) => w.label === wpName
    )
    return matches.length === 1 ? matches[0] : undefined
  }

  findRunwayByName(icao?: string, name?: string): Runway | undefined {
    return this.scenario.runways.find((rwy) => {
      return rwy.icao == icao && rwy.label1 == name
    })
  }

  findAtsRoute(name: string, name2?: string): AtsRoute | undefined {
    return this.scenario.atsRoutes.find((route) => {
      return name == route.name && (!name2 || name2 == route.name2)
    })
  }
}
