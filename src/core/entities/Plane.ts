import { newPilotRadio } from '../pilot-radio'
import { updateApproach, approachAltitude } from '../navigation/approach'
import type { ScheduledFlight } from '../../shared/protocol'
import { randomUUID } from 'crypto'
import { createActor, type ActorOptions, type ActorRefFrom } from 'xstate'
import type { Airline } from './Airline'
import type { Runway } from './Runway'
import type { Slot } from './Slot'
import { AtsRoute, type Step } from './AtsRoute'
import type { Waypoint } from './Waypoint'
import { Coordinate } from '../valueObjects/Coordinate'
import { LatLon } from '../../helpers/latlon'
import * as constants from '../constants'
import { machine, type AirplaneContext } from '../fsm/plane'
import type { SimulationClock } from '../SimulationClock'
import { integrateMotion, normalizeHeading, headingDifference } from '../motion'
import {
  assignProcedure,
  directTo,
  newNavigation,
  updateGuidance,
  planeAdvance2NextStep,
} from '../navigation/guidance'
export {
  planeAdvance2NextStep,
  planeInterceptRadial,
  planeHoldingPattern,
} from '../navigation/guidance'

type AircraftClock = NonNullable<ActorOptions<typeof machine>['clock']>

/** Identity/metadata facade; numeric state is owned exclusively by the actor. */
export class Plane {
  readonly voiceIndex: number
  readonly id: string
  readonly actor: ActorRefFrom<typeof machine>
  private readonly random: () => number
  private readonly clock: AircraftClock
  private readonly delayed = new Set<unknown>()
  flightSeconds = 0
  pilotRadio = newPilotRadio()
  navigation = newNavigation()
  scheduleId?: string
  schedule?: ScheduledFlight
  label = ''
  airline?: Airline
  callsign?: string
  completeCallsign = 'NONE'
  aircraft = 'B738'
  vfr = false
  airp_dep?: string
  airp_dest?: string
  control: 'local' | 'tower' | 'enroute' = 'local'
  identifying = false
  private identification = 0
  squack?: string
  squack_assigned?: string
  runway?: Runway
  slot?: Slot

  constructor(
    options: {
      id?: string
      voiceIndex?: number
      random?: () => number
      clock?: SimulationClock
    } = {}
  ) {
    this.id = options.id ?? randomUUID()
    this.voiceIndex = options.voiceIndex ?? 0
    this.random = options.random ?? Math.random
    this.clock = options.clock ?? {
      setTimeout: (callback, delay) => setTimeout(callback, delay),
      clearTimeout: (id) => clearTimeout(id),
    }
    this.actor = createActor(machine, { clock: this.clock }).start()
  }
  get motion(): Readonly<AirplaneContext> {
    return this.actor.getSnapshot().context
  }
  get latitude() {
    return this.motion.latitude
  }
  get longitude() {
    return this.motion.longitude
  }
  get heading() {
    return this.motion.HDG
  }
  get heading_target() {
    return this.motion.TARGET_HDG
  }
  get speed() {
    return this.motion.KTS
  }
  get speed_target() {
    return this.motion.TARGET_KTS
  }
  get fl() {
    return this.motion.FL
  }
  get fl_target() {
    return this.motion.TARGET_FL
  }
  get fl_cleared() {
    return this.motion.TARGET_FL
  }
  get fl_initial() {
    return this.motion.INITIAL_FL ?? -1
  }
  get fl_final() {
    return this.motion.FINAL_FL ?? -1
  }
  get climb() {
    return this.motion.ROC
  }
  get turn() {
    return this.motion.ROT
  }
  get status() {
    return this.motion.legacyStatus ?? ''
  }
  get steps(): readonly Step[] {
    return this.navigation.steps
  }
  get step_current() {
    return this.navigation.index
  }
  get intercept() {
    return this.navigation.intercept
  }
  get holding() {
    return this.navigation.holding
  }
  get arrival() {
    return (
      this.navigation.route?.type === 'STAR' ||
      this.navigation.route?.type === 'FINAL' ||
      this.navigation.route?.type === 'APPTR'
    )
  }
  get departure() {
    return this.navigation.route?.type === 'SID'
  }
  get transit() {
    return this.navigation.route?.type === 'ATS'
  }
  private delay(callback: () => void, milliseconds: number) {
    const id = this.clock.setTimeout(() => {
      this.delayed.delete(id)
      callback()
    }, milliseconds)
    this.delayed.add(id)
  }
  identify() {
    const identification = ++this.identification
    this.identifying = true
    this.delay(() => {
      if (this.identification === identification) this.identifying = false
    }, 18000)
  }
  dispose() {
    for (const id of this.delayed) this.clock.clearTimeout(id)
    this.delayed.clear()
    this.actor.stop()
  }
  getCoordinate = () => new Coordinate(this.latitude, this.longitude)
  getLatLon = () => new LatLon(this.latitude, this.longitude)
  setCoordinate(coordinate: Coordinate) {
    this.actor.send({
      type: 'Update Position',
      latitude: coordinate.getLatitude(),
      longitude: coordinate.getLongitude(),
    })
  }
  getHeading = () => this.heading
  setCurrentHeadingDegrees = (heading: number) => {
    if (!Number.isFinite(heading)) throw new Error('Heading must be finite')
    this.actor.send({ type: 'Stop Turn', HDG: normalizeHeading(heading) })
  }
  turnToHeading = (heading: number, direction?: string) => {
    if (!Number.isFinite(heading)) throw new Error('Heading must be finite')
    heading = normalizeHeading(heading)
    if (Math.abs(headingDifference(this.heading, heading)) < 1e-9) {
      this.actor.send({ type: 'Stop Turn', HDG: heading })
      return
    }
    const right =
      direction === 'R' ||
      (direction !== 'L' && headingDifference(this.heading, heading) >= 0)
    this.actor.send({
      type: right ? 'Turn Right' : 'Turn Left',
      ROT: constants.PLANE_TURN_RATIO * (right ? 1 : -1),
      TARGET_HDG: heading,
    })
  }
  vectorToHeading = (heading: number, direction?: string) => {
    this.turnToHeading(heading, direction)
    this.navigation = newNavigation()
  }
  getSpeedKts = () => this.speed
  setCurrentSpeedKts = (knots: number) => {
    if (!Number.isFinite(knots) || knots < 0)
      throw new Error('Speed must be finite and nonnegative')
    this.actor.send({ type: 'Maintain Speed', TARGET_KTS: knots })
    this.actor.send({ type: 'Update Speed', KTS: knots })
  }
  setSpeedKts = (knots: number) => {
    if (!Number.isFinite(knots) || knots < 0)
      throw new Error('Speed must be finite and nonnegative')
    this.actor.send({
      type:
        knots > this.speed
          ? 'Increase Speed'
          : knots < this.speed
            ? 'Decrease Speed'
            : 'Maintain Speed',
      TARGET_KTS: knots,
    })
  }
  setCurrentAltitudeFeet = (feet: number) => {
    if (!Number.isFinite(feet) || feet < -2000)
      throw new Error('Altitude must be finite and at least -2000 feet')
    this.actor.send({ type: 'Level' })
    this.actor.send({ type: 'Update Altitude', FL: feet })
  }
  setTargetAltitudeFeet = (feet: number) => {
    if (!Number.isFinite(feet) || feet < -2000)
      throw new Error('Altitude must be finite and at least -2000 feet')
    if (feet === this.fl) {
      this.actor.send({ type: 'Level' })
      return
    }
    this.actor.send(
      feet > this.fl
        ? { type: 'Climb', ROC: constants.PLANE_CLIMB_RATIO, TARGET_FL: feet }
        : {
            type: 'Descent',
            ROC: constants.PLANE_DESCENT_RATIO,
            TARGET_FL: feet,
          }
    )
  }
  goToFix = (fix: Waypoint) => directTo(this, fix)
  goToCoords = (latitude: number, longitude: number, direction?: string) => {
    new Coordinate(latitude, longitude)
    this.turnToHeading(
      this.getLatLon().bearingTo(new LatLon(latitude, longitude)),
      direction
    )
  }
  checkDistanceToPoint = (latitude: number, longitude: number) =>
    this.getLatLon().distanceTo(new LatLon(latitude, longitude)) / 1852
  followProcedure = (
    route: AtsRoute,
    waypoints: Readonly<Record<string, Waypoint>> = {}
  ) => assignProcedure(this, route, waypoints)
  assignRouteBySteps = (steps: Step[]) => {
    const route = new AtsRoute()
    route.legs = steps
    assignProcedure(this, route)
  }

  addStatus = (status: string) => {
    var that = this
    if (this.status.indexOf(status) == -1) {
      this.actor.send({ type: 'Update Status', status: this.status + status })
    }
    switch (status) {
      case constants.STATUS_CLEARED_TAKEOFF:
        this.delay(
          function () {
            that.removeStatus(constants.STATUS_CLEARED_TAKEOFF)
            that.addStatus(constants.STATUS_TAKEOFF)
          },
          10000 + this.random() * 15000
        )
        break
      case constants.STATUS_TAKEOFF:
        this.actor.send({ type: 'Level' })
        // this.setLevelCleared(this.fl_initial)
        this.navigation.index = -1

        // this.advance2NextStep()
        this.delay(
          function () {
            that.removeStatus(constants.STATUS_RADIO_CONTACT_TWR)
            that.addStatus(constants.STATUS_RADIO_CONTACT_YOU)
            // that.setAtcPhase(PLANE_ATC_ACTIVE)
          },
          20000 + this.random() * 20000
        )
        break
      case constants.STATUS_RADIO_CONTACT_YOU:
        this.removeStatus(constants.STATUS_RADIO_CONTACT_ATC)
        this.removeStatus(constants.STATUS_RADIO_CONTACT_TWR)

        break
      case constants.STATUS_RADIO_CONTACT_ATC:
        this.removeStatus(constants.STATUS_RADIO_CONTACT_YOU)
        this.removeStatus(constants.STATUS_RADIO_CONTACT_TWR)
        break
      case constants.STATUS_RADIO_CONTACT_TWR:
        this.removeStatus(constants.STATUS_RADIO_CONTACT_ATC)
        this.removeStatus(constants.STATUS_RADIO_CONTACT_YOU)
        break
      case constants.STATUS_APPROACH:
        this.removeStatus(constants.STATUS_LANDING)
        this.removeStatus(constants.STATUS_FINAL)
        this.removeStatus(constants.STATUS_FINAL_APPROACH)
        this.removeStatus(constants.STATUS_MISSED_APPROACH)
        break
      case constants.STATUS_FINAL:
        this.removeStatus(constants.STATUS_APPROACH)
        this.removeStatus(constants.STATUS_FINAL_APPROACH)
        break
      case constants.STATUS_LANDING:
        this.removeStatus(constants.STATUS_FINAL)
        this.removeStatus(constants.STATUS_APPROACH)
        this.removeStatus(constants.STATUS_FINAL_APPROACH)
        break
      case constants.STATUS_LANDED:
        this.removeStatus(constants.STATUS_LANDING)
        this.removeStatus(constants.STATUS_FINAL)
        this.removeStatus(constants.STATUS_APPROACH)
        this.removeStatus(constants.STATUS_FINAL_APPROACH)
        break
      case constants.STATUS_MISSED_APPROACH:
        this.removeStatus(constants.STATUS_LANDING)
        this.removeStatus(constants.STATUS_FINAL)
        this.removeStatus(constants.STATUS_APPROACH)
        this.removeStatus(constants.STATUS_FINAL_APPROACH)
        break
    }
  }

  removeStatus = (status: string) => {
    var pos = this.status.indexOf(status)
    if (pos != -1) {
      this.actor.send({
        type: 'Update Status',
        status:
          this.status.substr(0, pos) + this.status.substr(pos + status.length),
      })
    }
  }

  hasStatus = (status: string): boolean => {
    return this.status.indexOf(status) != -1
  }
}

export const planeMove = (plane: Plane, elapsedSeconds: number): void => {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)
    throw new Error('Elapsed seconds must be finite and nonnegative')
  if (elapsedSeconds === 0) return
  if (plane.actor.getSnapshot().matches({ FlightPhase: 'ScheduledHold' }))
    return
  plane.flightSeconds += elapsedSeconds
  planeAdvance2NextStep(plane)
  updateGuidance(plane)
  updateApproach(plane)
  const previous = plane.getLatLon()
  const motion = integrateMotion(plane.motion, elapsedSeconds)
  motion.FL = approachAltitude(plane, motion, elapsedSeconds)
  plane.actor.send({
    type: 'Update Motion',
    ...motion,
  })
  updateGuidance(plane, previous)
  planeAdvance2NextStep(plane)
  updateGuidance(plane)
  updateApproach(plane)
}
