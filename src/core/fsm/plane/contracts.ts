import type { AtsRoute, Step } from '../../entities/AtsRoute'
import type { Coordinate } from '../../valueObjects/Coordinate'

export type Controller = 'local' | 'tower' | 'enroute'
export type HoldAuthority = {
  fix: string
  coordinate: Coordinate
  inbound: number
  direction: 'L' | 'R'
  altitude: number
  legNm?: number
  legMinutes?: number
  minimumAltitude?: number
  maximumAltitude?: number
  maximumSpeed?: number
}
export type FlightPlan = {
  revision: number
  rules: 'IFR'
  origin: string
  destination: string
  segments: AtsRoute[]
  activeSegment?: number
  complete: boolean
  issue?: string
}
export type Clearance = {
  revision: number
  issuer: Controller
  issuedAt: number
  route?: AtsRoute
  altitude?: number
  speed?: number
  limit?: string
  fallback?: HoldAuthority
  permissions: {
    lineup: boolean
    takeoff: boolean
    approach: boolean
    landing: boolean
  }
  status: 'awaiting' | 'executing' | 'requesting' | 'holding' | 'unable'
}
export type FlightOperations = {
  control: Controller
  responsibility:
    | 'background'
    | 'incoming'
    | 'local'
    | 'outgoing'
    | 'transferred'
  clearance: Clearance
  filedPlan?: FlightPlan
  plan?: FlightPlan
  groundDeadline?: number
  handoff?: {
    revision: number
    fix?: string
    altitude?: number
    speed?: number
    minimumAltitude?: number
    maximumAltitude?: number
    readyRequested?: boolean
    readyAt?: number
    offeredAt?: number
    offered: boolean
    accepted: boolean
  }
  events: { at: number; revision: number; kind: string; message: string }[]
  issue?: string
}
export const newOperations = (): FlightOperations => ({
  control: 'local',
  responsibility: 'local',
  clearance: {
    revision: 0,
    issuer: 'local',
    issuedAt: 0,
    permissions: {
      lineup: false,
      takeoff: false,
      approach: false,
      landing: false,
    },
    status: 'awaiting',
  },
  events: [],
})
export type Coordination = {
  expectedRevision: number
  route?: AtsRoute
  runway?: string
  fix?: string
  altitude?: number
  speed?: number
  fallback?: HoldAuthority
}
export const routeLimit = (steps: readonly Step[]) =>
  [...steps].reverse().find((s) => s.coordinate)?.identifier
export type FlightInitialization = {
  direction: 'arrival' | 'departure'
  origin: string
  destination: string
  route: AtsRoute
  runway: import('../../entities/Runway').Runway
  now: number
  groundDuration: number
  altitude: number
  speed: number
  fallback?: HoldAuthority
  handoffFix?: string
  handoffMinimumAltitude?: number
  handoffMaximumAltitude?: number
  position: Coordinate
  heading: number
  plan?: FlightPlan
}
