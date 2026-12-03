import type { AirplaneContext, AirplaneEvents } from './index'
import type { Scenario } from '../../entities/Scenario'
import type { Runway } from '../../entities/Runway'
import type { ScheduledFlight } from '../../../shared/protocol'
import { Coordinate } from '../../valueObjects/Coordinate'
import { LatLon } from '../../../helpers/latlon'
import { headingDifference, normalizeHeading } from '../../motion'
import { newNavigation } from './navigation'
import { aircraftProfile } from '../../aircraft-types'

/** Private, transaction-local action view. It is never exposed by the Plane facade. */
export class AircraftDraft {
  constructor(public state: AirplaneContext) {}
  get profile() {
    return aircraftProfile(this.state.aircraftType)
  }
  get motion() {
    return this.state
  }
  get navigation() {
    return this.state.navigation
  }
  set navigation(value) {
    this.state.navigation = value
  }
  get pilotRadio() {
    return this.state.pilotRadio
  }
  get runway(): Runway | undefined {
    return this.state.runway
  }
  set runway(value: Runway | undefined) {
    this.state.runway = value
    this.state.groundElevation = value?.elevationFeet ?? 0
  }
  get airp_dest() {
    return this.state.destination
  }
  get schedule(): ScheduledFlight | undefined {
    return this.state.schedule
  }
  get latitude() {
    return this.state.latitude
  }
  get longitude() {
    return this.state.longitude
  }
  get heading() {
    return this.state.HDG
  }
  get speed() {
    return this.state.KTS
  }
  get speed_target() {
    return this.state.TARGET_KTS
  }
  get fl_cleared() {
    return this.state.TARGET_FL
  }
  get fl_final() {
    return this.state.FINAL_FL ?? -1
  }
  get arrival() {
    return ['STAR', 'FINAL', 'APPTR'].includes(
      this.navigation.route?.type ?? ''
    )
  }
  get departure() {
    return this.navigation.route?.type === 'SID'
  }
  get fl() {
    return this.state.FL
  }
  get climb() {
    return this.state.ROC
  }
  get flightSeconds() {
    return this.state.flightSeconds
  }
  get actor() {
    return { send: (event: AirplaneEvents) => this.send(event) }
  }
  getLatLon() {
    return new LatLon(this.latitude, this.longitude)
  }
  send(event: AirplaneEvents) {
    switch (event.type) {
      case 'Climb':
      case 'Descent':
        this.state.ROC = event.ROC
        this.state.TARGET_FL = event.TARGET_FL
        break
      case 'Level':
        this.state.ROC = 0
        this.state.TARGET_FL = this.fl
        break
      case 'Approach Cleared':
        this.state.PHASE = 'App'
        break
      case 'Approach Final':
        this.state.PHASE = 'Final'
        break
      case 'Go Around':
        this.state.PHASE = 'Missed'
        break
      case 'Approach Cancelled':
        this.state.PHASE =
          this.navigation.route?.type === 'SID'
            ? 'SID'
            : this.navigation.route?.type === 'STAR'
              ? 'STAR'
              : 'Cruise'
        break
    }
  }
  turnToHeading(heading: number, direction?: string) {
    if (!Number.isFinite(heading)) throw Error('Heading must be finite')
    heading = normalizeHeading(heading)
    this.state.TARGET_HDG = heading
    this.state.ROT =
      Math.abs(headingDifference(this.heading, heading)) < 1e-9
        ? 0
        : direction === 'R' ||
            (direction !== 'L' && headingDifference(this.heading, heading) >= 0)
          ? 3
          : -3
  }
  setTargetAltitudeFeet(feet: number) {
    if (!Number.isFinite(feet) || feet < -2000) throw Error('Invalid altitude')
    this.state.TARGET_FL = feet
    this.state.ROC = Math.sign(feet - this.fl) * 2000
  }
  setSpeedKts(knots: number) {
    if (!Number.isFinite(knots) || knots < 0) throw Error('Invalid speed')
    this.state.TARGET_KTS = knots
  }
  vectorToHeading(heading: number, direction?: string) {
    this.turnToHeading(heading, direction)
    this.navigation = newNavigation()
  }
  getCoordinate() {
    return new Coordinate(this.latitude, this.longitude)
  }
}
export type AircraftOperation =
  | {
      type: 'background'
      expectedRevision: number
      now: number
      scenario: Scenario
    }
  | { type: 'vector'; heading: number; direction?: string }
  | { type: 'radioPoll'; scenario: Scenario }
  | { type: 'flight'; flight: import('./contracts').FlightInitialization }
  | {
      type: 'route'
      route: import('../../entities/AtsRoute').AtsRoute
      waypoints: Readonly<
        Record<string, import('../../entities/Waypoint').Waypoint>
      >
    }
  | { type: 'direct'; fix: import('../../entities/Waypoint').Waypoint }
  | {
      type: 'radial'
      waypoint?: import('../../entities/Waypoint').Waypoint
      radial: number
      inbound: boolean
    }
  | {
      type: 'hold'
      fix: import('../../entities/Waypoint').Waypoint
      radial: number
      legNm: number
      direction: string
    }
  | {
      type: 'approach'
      scenario: Scenario
      request: { runway: string; procedure?: string; transition?: string }
      confirmed: boolean
    }
  | { type: 'goaround'; reason: string }
  | { type: 'guidance' }
  | {
      type: 'command'
      action: import('../../commands').AircraftAction
      scenario: Scenario
      now: number
    }
  | {
      type: 'coordinate'
      amendment: import('./contracts').Coordination
      now: number
      scenario: Scenario
    }
