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
import { normalizeHeading, headingDifference } from '../motion'
import { assignProcedure, directTo } from '../navigation/guidance'
import { aircraftProfile } from '../aircraft-types'
export {
  planeInterceptRadial,
  planeHoldingPattern,
} from '../navigation/guidance'

type AircraftClock = NonNullable<ActorOptions<typeof machine>['clock']>

/** Identity/metadata facade; numeric state is owned exclusively by the actor. */
export class Plane {
  readonly voiceIndex: number
  readonly id: string
  readonly actor: ActorRefFrom<typeof machine>
  private readonly clock: AircraftClock
  get flightSeconds() {
    return this.motion.flightSeconds
  }
  get navigation() {
    return freezeView(this.motion.navigation)
  }
  get pilotRadio() {
    return freezeView(this.motion.pilotRadio)
  }
  get operations() {
    return freezeView(this.motion.operations)
  }
  execute(operation: import('../fsm/plane/draft').AircraftOperation) {
    this.actor.send({ type: 'Aircraft operation', operation })
    if (this.motion.lastError) throw Error(this.motion.lastError)
  }
  updateRadio(
    patch: Partial<ReturnType<typeof import('../pilot-radio').newPilotRadio>>
  ) {
    this.actor.send({ type: 'Radio state', patch })
  }
  scheduleId?: string
  get schedule() {
    return this.motion.schedule
  }
  set schedule(value: ScheduledFlight | undefined) {
    this.actor.send({ type: 'Configure aircraft', schedule: value })
  }
  label = ''
  airline?: Airline
  callsign?: string
  completeCallsign = 'NONE'
  get aircraft() {
    return this.motion.aircraftType
  }
  get category() {
    return aircraftProfile(this.aircraft).category
  }
  vfr = false
  airp_dep?: string
  get airp_dest() {
    return this.motion.destination
  }
  set airp_dest(value: string | undefined) {
    this.actor.send({ type: 'Configure aircraft', destination: value })
  }
  get control() {
    return this.motion.operations.control
  }
  set control(value: 'local' | 'tower' | 'enroute') {
    this.actor.send({ type: 'Configure aircraft', control: value })
  }
  get identifying() {
    return this.motion.identifiedUntil !== undefined
  }
  get squack() {
    return this.motion.squawk
  }
  get squack_assigned() {
    return this.motion.squawk
  }
  get runway() {
    return this.motion.runway
  }
  set runway(value: Runway | undefined) {
    this.actor.send({ type: 'Configure aircraft', runway: value })
  }
  slot?: Slot

  constructor(
    options: {
      id?: string
      voiceIndex?: number
      random?: () => number
      clock?: SimulationClock
      aircraft?: import('../aircraft-types').AircraftType
    } = {}
  ) {
    this.id = options.id ?? randomUUID()
    this.voiceIndex = options.voiceIndex ?? 0
    this.clock = options.clock ?? {
      setTimeout: (callback, delay) => setTimeout(callback, delay),
      clearTimeout: (id) => clearTimeout(id),
    }
    const type = aircraftProfile(options.aircraft ?? 'B738').type
    this.actor = createActor(machine, {
      clock: this.clock,
      input: { aircraftType: type },
    }).start()
  }
  get motion(): Readonly<AirplaneContext> {
    const c = this.actor.getSnapshot().context
    return Object.freeze({
      ...c,
      landingProfile: freezeView(c.landingProfile),
      navigation: freezeView(c.navigation),
      pilotRadio: freezeView(c.pilotRadio),
      operations: freezeView(c.operations),
    })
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
  identify() {
    this.actor.send({ type: 'Identify', now: this.flightSeconds })
  }
  dispose() {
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
  setGroundContact(
    grounded: boolean,
    elevation = this.runway?.elevationFeet ?? 0
  ) {
    this.actor.send({ type: 'Ground contact', grounded, elevation })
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
    this.execute({ type: 'vector', heading, direction })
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
    if (!this.status.includes(status))
      this.actor.send({ type: 'Update Status', status: this.status + status })
  }
  removeStatus = (status: string) => {
    this.actor.send({
      type: 'Update Status',
      status: this.status.replace(status, ''),
    })
  }

  hasStatus = (status: string): boolean => {
    return this.status.indexOf(status) != -1
  }
}

export const planeMove = (plane: Plane, elapsedSeconds: number): void => {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)
    throw Error('Elapsed seconds must be finite and nonnegative')
  if (!elapsedSeconds) return
  plane.actor.send({
    type: 'Simulation step',
    seconds: elapsedSeconds,
    now: plane.flightSeconds + elapsedSeconds,
    runwayAvailable: plane.runway?.landing ?? true,
  })
  if (plane.motion.lastError) throw Error(plane.motion.lastError)
}
function freezeView<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    // Shared runway references belong to the simulation; only owned state is projected here.
    for (const entry of Object.values(value))
      if (entry && typeof entry === 'object') freezeView(entry)
    Object.freeze(value)
  }
  return value
}
