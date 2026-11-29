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
import type { Subscription } from '../shared/protocol'
import type { AircraftCommand } from './commands'

export const MAX_CATCH_UP_SECONDS = 10
export const MAX_STEP_SECONDS = 2

export interface TickResult {
  planes: Plane[]
  advancedSeconds: number
  discardedSeconds: number
}

/** Owns simulation state and time. No configuration, filesystem, or transport dependency. */
export class Simulation {
  readonly context: Context
  readonly clock = new SimulationClock()
  private readonly random: () => number
  private disposed = false
  private aircraftSequence = 0

  constructor(options: { simulationId?: string; random?: () => number } = {}) {
    this.context = new Context(options.simulationId)
    this.random = options.random ?? Math.random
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
    })
    try {
      plane.setCoordinate(
        new Coordinate(
          context.parameters.latitudeCenter + this.random() - 0.5,
          context.parameters.longitudeCenter + this.random() - 0.5
        )
      )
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
    switch (action.type) {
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
        break
      case 'direct':
        plane.goToFix(waypoint(action.waypoint))
        break
      case 'procedure': {
        const routes = this.context.scenario.atsRoutes.filter(
          (r) => r.name === action.name
        )
        if (routes.length !== 1)
          throw new Error(
            routes.length
              ? `Procedure ${action.name} is ambiguous`
              : `Procedure ${action.name} not found`
          )
        plane.followProcedure(routes[0], this.context.scenario.waypoints)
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
    return plane
  }
  tick(elapsedSeconds: number): TickResult {
    this.assertActive()
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)
      throw new Error('Elapsed time must be finite and nonnegative')
    if (this.context.paused || elapsedSeconds === 0)
      return { planes: [], advancedSeconds: 0, discardedSeconds: 0 }
    const discardedSeconds = Math.max(0, elapsedSeconds - MAX_CATCH_UP_SECONDS)
    let remainingMs =
      Math.min(elapsedSeconds, MAX_CATCH_UP_SECONDS) * this.context.rate * 1000
    const advancedSeconds = remainingMs / 1000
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
      remainingMs -= milliseconds
    }
    this.context.elapsedSeconds = this.clock.now / 1000
    this.context.discardedSeconds += discardedSeconds
    this.context.parameters.lastTimer = this.context.parameters.mainTimer
    this.context.parameters.mainTimer = this.context.elapsedSeconds
    return {
      planes: [...this.context.planes],
      advancedSeconds,
      discardedSeconds,
    }
  }
  reset() {
    this.assertActive()
    for (const plane of this.context.planes) plane.dispose()
    this.context.planes = []
    this.context.communications = []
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
  installScenario(scenario: Scenario) {
    this.assertActive()
    validateScenario(scenario)
    this.reset()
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
