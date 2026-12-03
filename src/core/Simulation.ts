import { pilotRadioMessages, reserveRadioConversation } from './pilot-radio'
import { clearApproach, goAround } from './navigation/approach'
import {
  flightOptions,
  makeFlight,
  routeKey,
  SLOT_INTERVALS,
  type FlightOption,
} from './traffic'
import { LatLon } from '../helpers/latlon'
import { generateWeather, selectRunways } from './weather'
import { Context } from './entities/Context'
import { validateScenario } from './scenario'
import { Parameters } from './entities/Parameters'
import { Scenario } from './entities/Scenario'
import {
  Plane,
  planeMove,
  planeHoldingPattern,
  planeInterceptRadial,
} from './entities/Plane'
import { Coordinate } from './valueObjects/Coordinate'
import { SimulationClock } from './SimulationClock'
import { simulationSnapshot } from './snapshots'
import type { Communication, Subscription } from '../shared/protocol'
import type { AircraftCommand } from './commands'

export const MAX_CATCH_UP_SECONDS = 10
export const MAX_STEP_SECONDS = 2

export interface TickResult {
  planes: Plane[]
  communications: Communication[]
  advancedSeconds: number
  discardedSeconds: number
}

/** Owns simulation state and time. No configuration, filesystem, or transport dependency. */
export class Simulation {
  readonly context: Context
  readonly clock = new SimulationClock()
  private readonly utcStart: number
  private readonly random: () => number
  private disposed = false
  private voiceSequence = 0
  private aircraftSequence = 0
  private flightSequence = 0
  private nextSlot = 600
  private options: FlightOption[] = []

  constructor(
    options: {
      simulationId?: string
      random?: () => number
      utcStart?: number
    } = {}
  ) {
    this.context = new Context(options.simulationId)
    this.random = options.random ?? Math.random
    this.utcStart = options.utcStart ?? 0
  }
  get utcNow() {
    return this.utcStart + this.context.elapsedSeconds * 1000
  }
  private assertActive() {
    if (this.disposed) throw new Error('Simulation is disposed')
  }
  snapshot(subscriptions?: Subscription[]) {
    return simulationSnapshot(this.context, subscriptions)
  }
  setPaused(paused: boolean) {
    this.assertActive()
    this.context.paused = paused
  }
  setRate(rate: 1 | 2) {
    this.assertActive()
    if (rate !== 1 && rate !== 2)
      throw new Error('Simulation rate must be 1 or 2')
    this.context.rate = rate
    this.context.parameters.speedX2 = rate === 2
  }
  createPlane(): Plane {
    this.assertActive()
    const context = this.context
    const plane = new Plane({
      id: `${context.simulationId}:${context.generation}:${this.aircraftSequence++}`,
      clock: this.clock,
      random: this.random,
      voiceIndex: this.voiceSequence++,
    })
    try {
      plane.setCoordinate(
        new Coordinate(
          Math.max(
            -89.999,
            Math.min(
              89.999,
              context.parameters.latitudeCenter + this.random() - 0.5
            )
          ),
          ((context.parameters.longitudeCenter + this.random() - 0.5 + 540) %
            360) -
            180
        )
      )
      plane.airp_dest = context.scenario.airports[0]?.icao ?? ''
      plane.callsign = `PLANE${context.planes.length}`
      plane.completeCallsign = plane.callsign
      plane.setCurrentHeadingDegrees(this.random() * 360)
      plane.setCurrentSpeedKts(this.random() * 300 + 150)
      plane.setCurrentAltitudeFeet(this.random() * 42000 + 1000)
      this.random() // retain the legacy seeded profile draw order; its climb draw was immediately overwritten
      plane.setCurrentHeadingDegrees(90)
      plane.turnToHeading(270, 'R')
      plane.setSpeedKts(plane.speed + 50)
      plane.setTargetAltitudeFeet(plane.fl + 5500)
      context.planes.push(plane)
      return plane
    } catch (error) {
      plane.dispose()
      throw error
    }
  }
  applyCommand({ planeId, action }: AircraftCommand): Plane {
    this.assertActive()
    const plane = this.context.planes.find((p) => p.id === planeId)
    if (!plane) throw new Error('Aircraft not found')
    const number = (n: number, max: number) => {
      if (!Number.isFinite(n) || n < 0 || n > max)
        throw new Error(`Value must be between 0 and ${max}`)
      return n
    }
    const waypoint = (name: string) => {
      const matches = Object.values(this.context.scenario.waypoints).filter(
        (w) => w.label === name || w.name === name
      )
      if (matches.length > 1) throw new Error(`Waypoint ${name} is ambiguous`)
      const fix = this.context.findWaypointByName(name)
      if (!fix) throw new Error(`Waypoint ${name} not found`)
      return fix
    }
    const previousApproach = plane.navigation.approach
    const holding = plane.actor
      .getSnapshot()
      .matches({ FlightPhase: 'ScheduledHold' })
    if (plane.control !== 'local' && action.type !== 'release')
      throw Error(
        'Aircraft is on another frequency; accept release with REL before issuing instructions'
      )
    const administrative = [
      'release',
      'handoff',
      'squawk',
      'identify',
      'continue',
    ].includes(action.type)
    if (holding && action.type !== 'takeoff' && !administrative)
      throw Error(
        'Aircraft is at the holding point; issue TAKEOFF before flight instructions'
      )
    switch (action.type) {
      case 'confirm': {
        const pending = plane.pilotRadio.pendingApproach
        if (!pending) throw Error('No approach turn awaiting confirmation')
        clearApproach(plane, this.context.scenario, pending, true)
        break
      }
      case 'correction':
        plane.pilotRadio.pendingApproach = undefined
        plane.pilotRadio.turnQuestion = undefined
        break
      case 'release':
        plane.control = 'local'
        break
      case 'handoff':
        if (!['TWR', 'ATC'].includes(action.station))
          throw Error('Use CH TWR or CH ATC')
        plane.control = action.station === 'TWR' ? 'tower' : 'enroute'
        break
      case 'squawk':
        if (!/^[0-7]{4}$/.test(action.code))
          throw Error('Squawk must be four octal digits (0–7)')
        plane.squack = plane.squack_assigned = action.code
        break
      case 'identify':
        plane.identify()
        break
      case 'continue':
        if (plane.navigation.issue || plane.navigation.completed)
          throw Error(
            'No executable remaining clearance; issue new instructions'
          )
        // CAI acknowledges the current clearance without resetting route progress or targets.
        break
      case 'approach':
        clearApproach(plane, this.context.scenario, action)
        break
      case 'goaround':
        goAround(plane)
        break
      case 'takeoff': {
        if (!holding || !plane.runway?.takeoff)
          throw Error(
            'Aircraft is not awaiting takeoff on an available departure runway'
          )
        plane.actor.send({
          type: 'Clear to Take-Off',
          TARGET_KTS: plane.motion.V2,
        })
        plane.setSpeedKts(180)
        plane.setTargetAltitudeFeet(5000)
        break
      }
      case 'heading':
        plane.vectorToHeading(
          number(action.heading, 360) % 360,
          action.direction
        )
        break
      case 'speed':
        plane.setSpeedKts(number(action.knots, 999))
        break
      case 'altitude':
        plane.setTargetAltitudeFeet(number(action.feet, 99900))
        if (
          plane.navigation.approach &&
          plane.navigation.approach.phase !== 'missed'
        ) {
          plane.navigation.approach.verticalOverride = true
          plane.navigation.approach.verticalCaptured = false
          plane.navigation.approach.reason =
            'ATC altitude overrides approach vertical guidance'
        }
        break
      case 'direct':
        plane.goToFix(waypoint(action.waypoint))
        break
      case 'procedure': {
        const routes = this.context.scenario.atsRoutes.filter(
          (r) =>
            r.type !== 'APPTR' &&
            r.type !== 'ATS' &&
            r.name === action.name &&
            (!action.variant || r.name2 === action.variant)
        )
        if (routes.length !== 1)
          throw new Error(
            routes.length
              ? `Procedure ${action.name} is ambiguous`
              : `Procedure ${action.name} not found`
          )
        if (routes[0].type === 'FINAL')
          clearApproach(plane, this.context.scenario, {
            runway: routes[0].runwayName ?? plane.runway?.name ?? '',
            procedure: routes[0].name,
          })
        else plane.followProcedure(routes[0], this.context.scenario.waypoints)
        break
      }
      case 'radial': {
        const radial = number(action.radial, 360) % 360
        const fix = waypoint(action.waypoint)
        planeInterceptRadial(plane, fix, radial, action.inbound)
        break
      }
      case 'hold': {
        const radial = number(action.radial, 360) % 360
        planeHoldingPattern(plane, waypoint(action.waypoint), radial, 10, 'R')
        break
      }
      default:
        throw new Error('Unsupported aircraft instruction')
    }
    if (previousApproach && !plane.navigation.approach) {
      if (
        previousApproach.verticalCaptured &&
        !previousApproach.verticalOverride
      )
        plane.setTargetAltitudeFeet(plane.fl)
      plane.actor.send({ type: 'Approach Cancelled' })
    }
    reserveRadioConversation(this.context, plane)
    plane.pilotRadio.awaitingReply = undefined
    if (this.context.radioChannel.waitingFor === plane.id)
      this.context.radioChannel = { until: 0 }
    plane.pilotRadio.lastCommand = this.context.elapsedSeconds
    plane.pilotRadio.awaitingCheckIn = false
    return plane
  }
  tick(elapsedSeconds: number): TickResult {
    this.assertActive()
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)
      throw new Error('Elapsed time must be finite and nonnegative')
    if (this.context.paused || elapsedSeconds === 0)
      return {
        planes: [],
        communications: [],
        advancedSeconds: 0,
        discardedSeconds: 0,
      }
    const discardedSeconds = Math.max(0, elapsedSeconds - MAX_CATCH_UP_SECONDS)
    let remainingMs =
      Math.min(elapsedSeconds, MAX_CATCH_UP_SECONDS) * this.context.rate * 1000
    const advancedSeconds = remainingMs / 1000
    const communications: Communication[] = []
    while (remainingMs > 0) {
      this.clock.advance(0)
      const milliseconds = Math.min(
        remainingMs,
        MAX_STEP_SECONDS * 1000,
        this.clock.nextDue - this.clock.now
      )
      for (const plane of this.context.planes)
        planeMove(plane, milliseconds / 1000)
      this.clock.advance(milliseconds)
      this.context.elapsedSeconds = this.clock.now / 1000
      this.advanceTraffic()
      communications.push(...pilotRadioMessages(this.context, this.utcNow))
      remainingMs -= milliseconds
    }
    this.context.elapsedSeconds = this.clock.now / 1000
    this.context.discardedSeconds += discardedSeconds
    this.context.parameters.lastTimer = this.context.parameters.mainTimer
    this.context.parameters.mainTimer = this.context.elapsedSeconds
    return {
      planes: [...this.context.planes],
      communications,
      advancedSeconds,
      discardedSeconds,
    }
  }
  reset() {
    this.assertActive()
    for (const plane of this.context.planes) plane.dispose()
    this.context.planes = []
    this.context.communications = []
    this.context.radioChannel = { until: 0 }
    this.context.radioConversation = { until: 0 }
    this.voiceSequence = 0
    this.context.traffic = {
      running: false,
      complexity: 1,
      previewSeconds: 180,
      flights: [],
      issues: [],
    }
    this.options = []
    this.flightSequence = 0
    this.nextSlot = 600
    this.context.scenario = new Scenario()
    this.context.parameters = new Parameters()
    this.context.mainTimer = this.context.lastTimer = 0
    this.context.elapsedSeconds = this.context.discardedSeconds = 0
    this.context.paused = false
    this.context.rate = 1
    this.context.generation++
    this.aircraftSequence = 0
    this.clock.reset()
  }
  cycleRunway(icao: string, name: string) {
    this.assertActive()
    const runway = this.context.scenario.runways.find(
      (r) => r.icao === icao && r.name === name
    )
    if (!runway) throw Error('Runway not found')
    const next = runway.takeoff
      ? runway.landing
        ? 0
        : 2
      : runway.landing
        ? 3
        : 1
    runway.takeoff = next === 1 || next === 3
    runway.landing = next === 2 || next === 3
    runway.active = next !== 0
    runway.status = ['CLOSED', 'DEPARTURE', 'ARRIVAL', 'ARRDEP'][next]
    if (this.context.traffic.running) {
      this.options = flightOptions(this.context.scenario)
      this.context.traffic.issues = this.options.length
        ? []
        : ['No compatible runway/procedure available for new scheduled flights']
    }
  }
  startTraffic(complexity: number) {
    this.assertActive()
    if (!Number.isInteger(complexity) || complexity < 1 || complexity > 5)
      throw Error('Complexity must be an integer from 1 to 5')
    if (!this.context.scenario.name)
      throw Error('Load a scenario before starting scheduled traffic')
    const scenario = this.context.scenario
    const options = flightOptions(scenario)
    if (!options.length)
      throw Error(
        'No executable SID/STAR with compatible runway, wind and remote direction; load another scenario'
      )
    this.reset()
    this.context.scenario = scenario
    Object.assign(this.context.parameters, {
      minCoordinates: scenario.minCoordinates,
      maxCoordinates: scenario.maxCoordinates,
      latitudeCenter: scenario.latitudeCenter,
      longitudeCenter: scenario.longitudeCenter,
    })
    this.options = options
    this.context.traffic.running = true
    this.context.traffic.complexity = complexity
    for (const airport of scenario.airports)
      for (const direction of ['arrival', 'departure'] as const)
        if (
          !options.some(
            (o) => o.airport === airport.icao && o.direction === direction
          )
        )
          this.context.traffic.issues.push(
            `${airport.icao}: no compatible executable ${direction === 'arrival' ? 'STAR/ARR' : 'SID/DEP'}; flights omitted`
          )
    this.advanceTraffic()
  }
  private advanceTraffic() {
    const traffic = this.context.traffic
    if (!traffic.running) return
    const now = this.context.elapsedSeconds
    // Keep the upcoming hour plus a bounded recent history. Aircraft remain owned by the simulation.
    traffic.flights = traffic.flights.filter(
      (f) => f.status === 'scheduled' || f.handoffSeconds >= now - 900
    )
    if (this.options.length && this.nextSlot < now) this.nextSlot = now
    while (this.options.length && this.nextSlot <= now + 3600) {
      const option =
        this.options[
          Math.min(
            this.options.length - 1,
            Math.floor(this.random() * this.options.length)
          )
        ]
      traffic.flights.push(
        makeFlight(
          option,
          this.flightSequence++,
          this.context.generation,
          this.nextSlot,
          traffic.complexity,
          this.random
        )
      )
      this.nextSlot += SLOT_INTERVALS[traffic.complexity - 1]
    }
    for (const flight of traffic.flights) {
      if (flight.status !== 'scheduled' || flight.handoffSeconds > now) continue
      const runway = this.context.scenario.runways.find(
        (r) => r.icao === flight.airport && r.name === flight.runway
      )
      const route = this.context.scenario.atsRoutes.find(
        (r) => routeKey(r) === flight.routeKey
      )
      const plane = new Plane({
        id: `${this.context.simulationId}:${this.context.generation}:scheduled:${flight.id}`,
        clock: this.clock,
        random: this.random,
        voiceIndex: this.voiceSequence++,
      })
      try {
        if (!runway?.coordinate1 || !route)
          throw Error('Assigned runway/procedure unavailable')
        plane.callsign = plane.completeCallsign = flight.callsign
        plane.scheduleId = flight.id
        plane.schedule = flight
        plane.airp_dep = flight.departure
        plane.airp_dest = flight.destination
        plane.runway = runway
        plane.followProcedure(route, this.context.scenario.waypoints)
        if (flight.direction === 'departure') {
          if (!runway.takeoff) throw Error('Departure runway closed')
          // Synthetic holding point 0.1 NM behind the threshold; not a modeled taxiway.
          const point = new LatLon(
            runway.coordinate1.getLatitude(),
            runway.coordinate1.getLongitude()
          ).destinationPoint(185.2, (runway.heading!.degrees! + 180) % 360)
          plane.setCoordinate(new Coordinate(point.lat, point.lon))
          plane.setCurrentHeadingDegrees(runway.heading!.degrees!)
          plane.setCurrentSpeedKts(0)
          plane.setCurrentAltitudeFeet(0)
          plane.actor.send({ type: 'Schedule Departure' })
        } else {
          if (!runway.landing) throw Error('Arrival runway closed')
          const entry = plane.navigation.steps.find(
            (step) => step.coordinate
          )?.coordinate
          if (!entry) throw Error('STAR has no entry geometry')
          plane.setCoordinate(
            new Coordinate(entry.getLatitude(), entry.getLongitude())
          )
          plane.setCurrentAltitudeFeet(12000)
          plane.setCurrentSpeedKts(240)
          plane.setCurrentHeadingDegrees(
            new LatLon(entry.getLatitude(), entry.getLongitude()).bearingTo(
              new LatLon(
                runway.coordinate1.getLatitude(),
                runway.coordinate1.getLongitude()
              )
            )
          )
          plane.actor.send({ type: 'Schedule Arrival' })
        }
        flight.planeId = plane.id
        flight.actualHandoffSeconds = now
        flight.status = 'active'
        plane.pilotRadio.awaitingCheckIn = true
        this.context.planes.push(plane)
      } catch (error) {
        plane.dispose()
        flight.status = 'blocked'
        flight.issue =
          error instanceof Error ? error.message : 'Handoff unavailable'
      }
    }
  }
  installScenario(scenario: Scenario) {
    this.assertActive()
    validateScenario(scenario)
    this.reset()
    scenario.weather = generateWeather(scenario, this.random)
    selectRunways(scenario, scenario.weather)
    this.context.scenario = scenario
    Object.assign(this.context.parameters, {
      minCoordinates: scenario.minCoordinates,
      maxCoordinates: scenario.maxCoordinates,
      latitudeCenter: scenario.latitudeCenter,
      longitudeCenter: scenario.longitudeCenter,
    })
  }
  dispose() {
    if (this.disposed) return
    for (const plane of this.context.planes) plane.dispose()
    this.clock.reset()
    this.disposed = true
  }
}
