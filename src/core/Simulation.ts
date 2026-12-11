import {
  runwayOccupied,
  arrivalWithinFiveMiles,
  runwaysConflict,
} from './runway-occupancy'
import { arrivalReleaseAltitude } from './arrival-release'
import {
  AIRCRAFT_TYPES,
  aircraftProfile,
  runwaySuitabilityIssue,
  type AircraftType,
} from './aircraft-types'
import { resolveFlightPlan } from './flight-plan'
import { pilotRadioMessages, reserveRadioConversation } from './pilot-radio'
import {
  flightOptions,
  selectFlightOption,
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
import { Plane } from './entities/Plane'
import { Coordinate } from './valueObjects/Coordinate'
import { SimulationClock } from './SimulationClock'
import { simulationSnapshot } from './snapshots'
import type { Communication, Subscription } from '../shared/protocol'
import type { CoordinationRequest } from '../shared/protocol'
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
    this.context.utcStartMillis = options.utcStart ?? 0
  }
  get utcNow() {
    return this.context.utcStartMillis + this.context.elapsedSeconds * 1000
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
  setRate(rate: 1 | 2 | 3 | 5) {
    this.assertActive()
    if (![1, 2, 3, 5].includes(rate))
      throw new Error('Simulation rate must be 1, 2, 3 or 5')
    this.context.rate = rate
    this.context.parameters.speedX2 = rate === 2
  }
  createPlane(aircraft?: AircraftType): Plane {
    this.assertActive()
    const context = this.context
    const airport = context.scenario.airports[0]?.icao
    const runways = context.scenario.runways.filter(
      (r) => !airport || r.icao === airport
    )
    const hasAirport =
      !!context.scenario.name ||
      !!context.scenario.airports.length ||
      !!runways.length
    const eligible = hasAirport
      ? AIRCRAFT_TYPES.filter((type) =>
          runways.some(
            (runway) =>
              !runwaySuitabilityIssue(
                aircraftProfile(type),
                runway,
                'landing'
              ) &&
              !runwaySuitabilityIssue(aircraftProfile(type), runway, 'takeoff')
          )
        )
      : ['B738' as const]
    const type = aircraft ?? eligible[this.aircraftSequence % eligible.length]
    if (!type || (hasAirport && !eligible.includes(type)))
      throw Error(
        `${aircraft ?? 'Supported aircraft'}: no suitable landing/takeoff runway at ${airport ?? context.scenario.name}; select another type or airport`
      )
    const plane = new Plane({
      id: `${context.simulationId}:${context.generation}:${this.aircraftSequence++}`,
      clock: this.clock,
      random: this.random,
      voiceIndex: this.voiceSequence++,
      aircraft: type,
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
      plane.callsign = `TST${context.planes.length}`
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
    if (
      ['takeoff', 'lineup', 'land'].includes(action.type) &&
      runwayOccupied(plane, this.context.planes)
    )
      throw Error('Runway is occupied')
    if (
      ['lineup', 'takeoff'].includes(action.type) &&
      arrivalWithinFiveMiles(plane, this.context.planes)
    )
      throw Error('Landing traffic within 5 NM; hold at the holding point')
    plane.execute({
      type: 'command',
      action,
      scenario: this.context.scenario,
      now: this.context.elapsedSeconds,
    })
    if (action.type === 'takeoff') {
      for (const arrival of this.context.planes) {
        if (
          arrival.id !== plane.id &&
          !arrival.motion.GROUND &&
          arrival.operations.clearance.permissions.landing &&
          arrival.navigation.approach &&
          arrival.navigation.approach.phase !== 'missed' &&
          runwaysConflict(plane.runway, arrival.runway)
        )
          arrival.execute({ type: 'goaround', reason: 'traffic on runway' })
      }
    }
    reserveRadioConversation(this.context, plane)
    if (this.context.radioChannel.waitingFor === plane.id)
      this.context.radioChannel = { until: 0 }
    return plane
  }
  coordinateFlight(request: CoordinationRequest) {
    this.assertActive()
    if (request.generation !== this.context.generation)
      throw Error('Simulation changed; refresh the strip')
    const plane = this.context.planes.find((p) => p.id === request.planeId)
    if (!plane) throw Error('Aircraft not found')
    const route = request.routeKey
      ? this.context.scenario.atsRoutes.find(
          (r) => routeKey(r) === request.routeKey
        )
      : undefined
    if (request.routeKey && !route)
      throw Error('Procedure variant no longer exists')
    const hold = request.hold
    const matches = hold
      ? Object.values(this.context.scenario.waypoints).filter(
          (w) => w.name === hold.fix || w.label === hold.fix
        )
      : []
    const fix = hold
      ? (this.context.scenario.waypoints[hold.fix] ??
        (matches.length === 1 ? matches[0] : undefined))
      : undefined
    if (
      hold &&
      (!fix ||
        !(Number(hold.legMinutes) > 0 || Number(hold.legNm) > 0) ||
        hold.inbound < 0 ||
        hold.inbound >= 360)
    )
      throw Error('Provide a complete holding fallback with an unambiguous fix')
    plane.execute({
      type: 'coordinate',
      now: this.context.elapsedSeconds,
      scenario: this.context.scenario,
      amendment: {
        expectedRevision: request.expectedRevision,
        route,
        runway: request.runway,
        fix: request.fix,
        altitude: request.altitude,
        speed: request.speed,
        fallback:
          hold && fix
            ? {
                fix: fix.label,
                coordinate: new Coordinate(fix.latitude, fix.longitude),
                inbound: hold.inbound,
                direction: hold.direction,
                altitude: hold.altitude,
                legMinutes: hold.legMinutes,
                legNm: hold.legNm,
              }
            : undefined,
      },
    })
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
        plane.actor.send({
          type: 'Simulation step',
          seconds: milliseconds / 1000,
          now: (this.clock.now + milliseconds) / 1000,
          runwayAvailable:
            !!plane.runway?.landing &&
            !runwayOccupied(plane, this.context.planes),
        })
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
    const utcNow = this.utcNow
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
    this.context.utcStartMillis = utcNow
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
        'No executable SID/STAR with compatible runway; arrivals require a continuous IFR plan and published fallback hold'
      )
    const parameters = this.context.parameters,
      paused = this.context.paused,
      rate = this.context.rate
    this.reset()
    this.context.scenario = scenario
    this.context.parameters = parameters
    this.context.paused = paused
    this.context.rate = rate
    this.context.parameters.mainTimer = this.context.parameters.lastTimer = 0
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
      (f) =>
        (!!f.planeId &&
          this.context.planes.some(
            (p) => p.id === f.planeId && p.motion.PHASE !== 'Completed'
          )) ||
        f.status === 'scheduled' ||
        f.handoffSeconds >= now - 900
    )
    if (this.options.length && this.nextSlot < now) this.nextSlot = now
    while (this.options.length && this.nextSlot <= now + 3600) {
      const option = selectFlightOption(
        this.options,
        this.flightSequence,
        this.random
      )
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
      const actor = this.context.planes.find((p) => p.id === flight.planeId)
      if (
        actor &&
        actor.motion.PHASE !== 'Completed' &&
        !actor.motion.isDeparting &&
        actor.operations.responsibility === 'transferred' &&
        actor.operations.plan?.complete &&
        (actor.navigation.completed ||
          actor.operations.clearance.status === 'holding')
      )
        actor.execute({
          type: 'background',
          expectedRevision: actor.operations.clearance.revision,
          now,
          scenario: this.context.scenario,
        })
      if (actor) {
        flight.lifecycle = actor.motion.PHASE
        flight.controller = actor.control
        flight.clearanceRevision = actor.operations.clearance.revision
        flight.issue = actor.operations.issue
        flight.status = actor.control === 'local' ? 'active' : 'scheduled'
        if (
          actor.control === 'local' &&
          flight.actualHandoffSeconds === undefined
        )
          flight.actualHandoffSeconds = now
      }
    }
    for (const flight of traffic.flights) {
      if (
        flight.status !== 'scheduled' ||
        flight.planeId ||
        Math.min(
          flight.handoffSeconds - (flight.groundDurationSeconds ?? 180),
          flight.direction === 'arrival' && flight.releaseRequested
            ? (flight.releaseRequestedAt ?? now)
            : Infinity
        ) > now
      )
        continue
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
        aircraft: aircraftProfile(flight.aircraft).type,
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
        const entry = route.legs.find((s) => s.coordinate)?.coordinate
        if (!entry) throw Error('Procedure has no entry geometry')
        const routePoint = new LatLon(entry.getLatitude(), entry.getLongitude())
        const next = route.legs.find(
          (s) => s.coordinate && s.coordinate !== entry
        )?.coordinate
        const heading = next
          ? routePoint.bearingTo(
              new LatLon(next.getLatitude(), next.getLongitude())
            )
          : runway.heading!.degrees!
        const speed = route.legs.find((s) => s.speed_1)?.speed_1 ?? 240
        const initialAltitude =
          route.legs.find((s) => s.altitude_1 !== undefined)?.altitude_1 ??
          (runway.elevationFeet ?? 0) + 5000
        const position =
          flight.direction === 'departure'
            ? runway.coordinate1
            : routePoint.destinationPoint(
                ((speed * Math.max(0, flight.handoffSeconds - now)) / 3600) *
                  1852,
                (heading + 180) % 360
              )
        const limit = [...route.legs].reverse().find((s) => s.coordinate)
        const hold = limit
          ? this.context.scenario.publishedHolds.find(
              (h) =>
                h.fix === limit.identifier &&
                (flight.direction !== 'departure' ||
                  h.maximumAltitude === undefined ||
                  Math.max(initialAltitude, h.altitude) <= h.maximumAltitude) &&
                new LatLon(
                  h.coordinate.getLatitude(),
                  h.coordinate.getLongitude()
                ).distanceTo(
                  new LatLon(
                    limit.coordinate!.getLatitude(),
                    limit.coordinate!.getLongitude()
                  )
                ) < 185.2
            )
          : undefined
        const release =
          flight.direction === 'arrival'
            ? arrivalReleaseAltitude(
                this.context.scenario.airports.find(
                  (airport) => airport.icao === flight.airport
                ),
                route.legs.find((step) => step.coordinate),
                runway.elevationFeet
              )
            : undefined
        const altitude =
          release?.altitude ??
          (hold ? Math.max(initialAltitude, hold.altitude) : initialAltitude)
        plane.execute({
          type: 'flight',
          flight: {
            direction: flight.direction,
            origin: flight.departure,
            destination: flight.destination,
            route,
            runway,
            now,
            groundDuration: flight.groundDurationSeconds ?? 180,
            altitude,
            speed,
            position:
              position instanceof Coordinate
                ? position
                : new Coordinate(position.lat, position.lon),
            heading,
            plan: resolveFlightPlan(
              flight.departure,
              flight.destination,
              route,
              this.context.scenario.remoteTerminals[
                flight.direction === 'departure'
                  ? flight.destination
                  : flight.departure
              ],
              this.context.scenario.airwayNetwork
            ),
            handoffMinimumAltitude: release?.minimum,
            handoffMaximumAltitude: Number.isFinite(release?.maximum)
              ? release?.maximum
              : undefined,
            handoffFix:
              flight.direction === 'arrival'
                ? route.legs.find((s) => s.coordinate)?.identifier
                : undefined,
            fallback: hold
              ? {
                  ...hold,
                  altitude:
                    flight.direction === 'arrival'
                      ? hold.altitude
                      : Math.max(altitude, hold.altitude),
                }
              : flight.direction === 'departure' && limit?.coordinate
                ? {
                    fix: limit.identifier,
                    coordinate: limit.coordinate,
                    inbound: heading,
                    direction: 'R',
                    altitude,
                    legMinutes: 1,
                  }
                : undefined,
          },
        })
        if (flight.releaseRequested)
          plane.execute({
            type: 'command',
            action: { type: 'release' },
            scenario: this.context.scenario,
            now: flight.releaseRequestedAt ?? now,
          })
        flight.planeId = plane.id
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
