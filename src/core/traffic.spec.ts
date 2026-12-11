import { Simulation } from './Simulation'
import { seededRandom } from './SimulationClock'
import { makeScenarioGateway } from '../infrastructure/navdata/plainTextGateway/Scenario'
import { generateWeather, selectRunways } from './weather'
import {
  flightOptions,
  makeFlight,
  SLOT_INTERVALS,
  selectFlightOption,
  type FlightOption,
} from './traffic'
import { DisplayState } from '../shared/display-state'
import { SimulationSnapshot, TimeMessage } from '../shared/protocol'
import { stateHeader, trafficSnapshot } from './snapshots'
import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import { Coordinate } from './valueObjects/Coordinate'
import { Waypoint } from './entities/Waypoint'
import { LatLon } from '../helpers/latlon'
import { makeAirwayNetwork } from './flight-plan'

jest.setTimeout(20000)
const advance = (simulation: Simulation, seconds: number) => {
  for (let time = 0; time < seconds; time += 2)
    simulation.tick(Math.min(2, seconds - time))
}
it('generates bounded reproducible weather and selects headwind/crosswind runways and replaces scenery operation flags', async () => {
  const scenario = await makeScenarioGateway().loadScenarioByName('ROME')
  expect(generateWeather(scenario, seededRandom(9))).toEqual(
    generateWeather(scenario, seededRandom(9))
  )
  const originallyClosed = new Set(
    scenario.runways.filter((r) => r.status === 'CLOSED')
  )
  let reopened = false
  for (let direction = 0; direction < 360; direction += 10) {
    const weather = generateWeather(scenario, () => direction / 360)
    for (const w of weather) {
      w.windDirection = direction
      w.windSpeed = 25
    }
    selectRunways(scenario, weather)
    for (const r of scenario.runways.filter((r) => r.active)) {
      if (originallyClosed.has(r)) reopened = true
      expect(r.status).not.toBe('CLOSED')
      const angle = ((r.heading!.degrees! - direction) * Math.PI) / 180
      expect(25 * Math.cos(angle)).toBeGreaterThanOrEqual(-0.01)
      expect(Math.abs(25 * Math.sin(angle))).toBeLessThanOrEqual(15)
      if (r.status === 'ARRIVAL') expect(r.takeoff).toBe(false)
      if (r.status === 'DEPARTURE') expect(r.landing).toBe(false)
    }
    expect(weather.every((w) => w.windSpeed >= 0 && w.windSpeed <= 25)).toBe(
      true
    )
  }
  expect(reopened).toBe(true)
})
it('starts a rolling deterministic schedule, releases each handoff once, pauses, and preserves scenario weather on restart', async () => {
  const simulation = new Simulation({
    simulationId: 'schedule',
    random: seededRandom(42),
  })
  try {
    simulation.installScenario(
      await makeScenarioGateway().loadScenarioByName('ROME')
    )
    // Ensure the ROME south-facing, configured open runway set is usable for both directions.
    for (const weather of simulation.context.scenario.weather) {
      weather.windDirection = 180
      weather.windSpeed = 5
    }
    selectRunways(
      simulation.context.scenario,
      simulation.context.scenario.weather
    )
    expect(
      flightOptions(simulation.context.scenario).some(
        (o) => o.direction === 'arrival'
      )
    ).toBe(true)
    expect(
      flightOptions(simulation.context.scenario).some(
        (o) => o.direction === 'departure'
      )
    ).toBe(true)
    simulation.startTraffic(5)
    const { traffic } = simulation.context
    expect(traffic.flights.length).toBeGreaterThan(40)
    expect(
      traffic.flights[1].scheduledSeconds - traffic.flights[0].scheduledSeconds
    ).toBe(SLOT_INTERVALS[4])
    const pending = traffic.flights.find(
      (f) => f.direction === 'arrival' && f.handoffSeconds > 180
    )!
    const previewTime = Math.max(0, pending.handoffSeconds - 100)
    simulation.context.elapsedSeconds = previewTime
    const track = trafficSnapshot(simulation.context).pendingTracks.find(
      (t) => t.flightId === pending.id
    )
    expect(track).toBeDefined()
    expect(
      trafficSnapshot(simulation.context).pendingTracks.every(
        (t) =>
          traffic.flights.find((f) => f.id === t.flightId)?.direction ===
          'arrival'
      )
    ).toBe(true)
    expect(simulation.context.planes.every((p) => p.control !== 'local')).toBe(
      true
    )
    simulation.context.elapsedSeconds = pending.handoffSeconds - 50
    const closer = trafficSnapshot(simulation.context).pendingTracks.find(
      (t) => t.flightId === pending.id
    )!
    expect([closer.latitude, closer.longitude]).not.toEqual([
      track!.latitude,
      track!.longitude,
    ])
    simulation.context.elapsedSeconds = pending.handoffSeconds
    expect(
      trafficSnapshot(simulation.context).pendingTracks.some(
        (t) => t.flightId === pending.id
      )
    ).toBe(false)
    simulation.context.elapsedSeconds = 0
    const before = JSON.stringify(traffic)
    simulation.setPaused(true)
    advance(simulation, 60)
    expect(JSON.stringify(traffic)).toBe(before)
    simulation.setPaused(false)
    advance(simulation, 1200)
    expect(simulation.context.planes.length).toBeGreaterThan(0)
    expect(simulation.context.planes.every((p) => p.control !== 'local')).toBe(
      true
    )
    expect(new Set(simulation.context.planes.map((p) => p.id)).size).toBe(
      simulation.context.planes.length
    )
    expect(
      Math.max(...traffic.flights.map((f) => f.scheduledSeconds))
    ).toBeGreaterThan(3600)
    const departure = simulation.context.planes.find(
      (p) => p.motion.PHASE === 'Hold'
    )!
    expect(departure).toBeDefined()
    const position = [departure.latitude, departure.longitude]
    advance(simulation, 120)
    expect([departure.latitude, departure.longitude]).toEqual(position)
    expect(departure.speed).toBe(0)
    expect(() =>
      simulation.applyCommand({
        planeId: departure.id,
        action: { type: 'speed', knots: 250 },
      })
    ).toThrow('another frequency')
    simulation.applyCommand({
      planeId: departure.id,
      action: { type: 'release' },
    })
    simulation.applyCommand({
      planeId: departure.id,
      action: { type: 'takeoff' },
    })
    advance(simulation, 20)
    expect(departure.speed).toBeGreaterThan(0)
    expect(departure.navigation.route?.type).toBe('SID')
    const snapshot = simulation.snapshot()
    expect(SimulationSnapshot.is(JSON.parse(JSON.stringify(snapshot)))).toBe(
      true
    )
    const display = new DisplayState()
    display.apply(snapshot)
    const update = {
      ...stateHeader(simulation.context),
      revision: snapshot.revision + 1,
      type: 'TIME' as const,
      traffic: trafficSnapshot(simulation.context),
    }
    expect(TimeMessage.is(update)).toBe(true)
    display.apply(update)
    expect(display.traffic).toEqual(trafficSnapshot(simulation.context))
    const weather = simulation.context.scenario.weather
    const oldId = departure.id
    const scenario = simulation.context.scenario
    const runways = JSON.stringify(scenario.runways)
    const utc = simulation.utcNow
    simulation.setPaused(true)
    simulation.setRate(2)
    simulation.startTraffic(1)
    expect(simulation.context.scenario).toBe(scenario)
    expect(JSON.stringify(scenario.runways)).toBe(runways)
    expect(simulation.utcNow).toBe(utc)
    expect(stateHeader(simulation.context).time.utcTime).toBe(
      new Date(utc).toISOString()
    )
    expect(simulation.context.paused).toBe(true)
    expect(simulation.context.rate).toBe(2)
    expect(simulation.context.scenario.weather).toEqual(weather)
    expect(simulation.context.planes.some((p) => p.id === oldId)).toBe(false)
    expect(simulation.context.elapsedSeconds).toBe(0)
    expect(() => simulation.startTraffic(6)).toThrow('Complexity')
  } finally {
    simulation.dispose()
  }
})
it('does not invent procedures or clear a running scenario when no compatible traffic can be generated', async () => {
  const simulation = new Simulation({ random: () => 0.5 })
  try {
    simulation.installScenario(
      await makeScenarioGateway().loadScenarioByName('ROME')
    )
    simulation.context.scenario.atsRoutes = []
    simulation.createPlane()
    const before = simulation.snapshot()
    expect(() => simulation.startTraffic(3)).toThrow('No executable')
    expect(simulation.snapshot()).toEqual(before)
  } finally {
    simulation.dispose()
  }
})

it('uses five decreasing slot intervals with increasing signed timing variation', async () => {
  const simulation = new Simulation({ random: () => 0.5 })
  try {
    simulation.installScenario(
      await makeScenarioGateway().loadScenarioByName('ROME')
    )
    const counts: number[] = []
    for (let complexity = 1; complexity <= 5; complexity++) {
      simulation.startTraffic(complexity)
      const flights = simulation.context.traffic.flights
      counts.push(flights.length)
      expect(flights[1].scheduledSeconds - flights[0].scheduledSeconds).toBe(
        SLOT_INTERVALS[complexity - 1]
      )
      const option = flightOptions(simulation.context.scenario)[0]
      const early = makeFlight(option, 0, 1, 600, complexity, () => 0)
      const late = makeFlight(option, 0, 1, 600, complexity, () => 1)
      expect(early.delaySeconds).toBe(-[30, 45, 60, 90, 120][complexity - 1])
      expect(late.delaySeconds).toBe([30, 45, 60, 90, 120][complexity - 1])
      expect(early.estimatedSeconds).toBe(
        early.scheduledSeconds + early.delaySeconds
      )
    }
    expect(
      counts.every((n, index) => index === 0 || n > counts[index - 1])
    ).toBe(true)
  } finally {
    simulation.dispose()
  }
})

it('schedules a departure with an airport-adjacent SID endpoint without a published hold or remote IFR plan', async () => {
  const simulation = new Simulation({ random: seededRandom(42) })
  try {
    const scenario = await makeScenarioGateway().loadScenarioByName('ROME')
    const runway = scenario.runways.find(
      (r) => r.icao === 'LIRF' && r.name === '16R'
    )!
    const airport = scenario.airports.find((a) => a.icao === 'LIRF')!
    const position = airport.coordinate!
    scenario.atsRoutes = [
      Object.assign(new AtsRoute(), {
        name: 'LOCAL1',
        type: RouteType.SID,
        icao: 'LIRF',
        runwayName: runway.name,
        legs: [
          Object.assign(new Step(), {
            identifier: 'NEAR',
            type: StepType.TF,
            coordinate: new Coordinate(
              position.getLatitude(),
              position.getLongitude() + 0.001
            ),
            altitude_1: 5000,
          }),
        ],
      }),
    ]
    scenario.waypoints.NEAR = Object.assign(new Waypoint(), {
      name: 'NEAR',
      label: 'NEAR',
      latitude: position.getLatitude(),
      longitude: position.getLongitude() + 0.001,
    })
    scenario.publishedHolds = []
    scenario.remoteTerminals = {}
    scenario.airwayNetwork = makeAirwayNetwork()
    simulation.installScenario(scenario)
    for (const r of scenario.runways) {
      r.takeoff = r === runway
      r.landing = false
    }
    const options = flightOptions(scenario)
    expect(options.length).toBeGreaterThan(0)
    expect(
      options.every((o) => o.direction === 'departure' && o.runway === '16R')
    ).toBe(true)
    expect(options.every((o) => !o.plan?.complete && !o.fallback)).toBe(true)
    simulation.startTraffic(5)
    expect(
      simulation.context.traffic.flights.some(
        (f) => f.direction === 'departure'
      )
    ).toBe(true)
    advance(simulation, 600)
    const departure = simulation.context.planes.find(
      (p) => p.motion.PHASE === 'Hold'
    )!
    expect(departure).toBeDefined()
    expect(departure.operations.clearance.fallback).toMatchObject({
      fix: 'NEAR',
      legMinutes: 1,
    })
    expect(departure.operations.plan?.complete).toBe(false)
    expect(
      simulation.context.traffic.flights.some((f) => f.status === 'blocked')
    ).toBe(false)
  } finally {
    simulation.dispose()
  }
})

it('retains the published fallback and continuous route requirements for database arrivals', async () => {
  const scenario = await makeScenarioGateway().loadScenarioByName('ROME')
  scenario.airwayNetwork = makeAirwayNetwork()
  scenario.remoteTerminals = {}
  scenario.publishedHolds = []
  for (const runway of scenario.runways) {
    runway.takeoff = false
    runway.landing = true
  }
  expect(flightOptions(scenario)).toEqual([])
})

it('spawns an arrival near FL150 at 50 NM and holds its release level until ATC accepts, independently of the STAR-end hold level', async () => {
  const sim = new Simulation({ random: seededRandom(42) })
  try {
    const scenario = await makeScenarioGateway().loadScenarioByName('ROME')
    const airport = scenario.airports.find((a) => a.icao === 'LIRF')!
    const runway = scenario.runways.find(
      (r) => r.icao === 'LIRF' && r.name === '16R'
    )!
    airport.minimumSectorAltitudeFeet = 8800
    const origin = new LatLon(
      airport.coordinate!.getLatitude(),
      airport.coordinate!.getLongitude()
    )
    const coordinates = [50, 30].map((nm) =>
      origin.destinationPoint(nm * 1852, 0)
    )
    const steps = coordinates.map((point, index) => {
      const identifier = index ? 'HOLDEND' : 'ENTRY50'
      scenario.waypoints[identifier] = Object.assign(new Waypoint(), {
        name: identifier,
        label: identifier,
        latitude: point.lat,
        longitude: point.lon,
      })
      return Object.assign(new Step(), {
        identifier,
        type: index ? StepType.TF : StepType.IF,
        coordinate: new Coordinate(point.lat, point.lon),
        altitude_constraint: 2,
        altitude_1: index ? 5000 : 12000,
        speed_1: 180,
      })
    })
    scenario.atsRoutes = [
      Object.assign(new AtsRoute(), {
        name: 'TESTSTAR',
        icao: 'LIRF',
        type: RouteType.STAR,
        runwayName: runway.name,
        legs: steps,
      }),
    ]
    const remote = origin.destinationPoint(100 * 1852, 0)
    scenario.remoteAirports = [
      { icao: 'REMOTE', latitude: remote.lat, longitude: remote.lon },
    ]
    scenario.airwayNetwork = undefined
    scenario.publishedHolds = [
      {
        fix: 'HOLDEND',
        coordinate: steps[1].coordinate!,
        inbound: 180,
        direction: 'R',
        altitude: 5000,
        maximumAltitude: 7000,
        legMinutes: 1,
      },
    ]
    sim.installScenario(scenario)
    for (const r of scenario.runways) {
      r.takeoff = false
      r.landing = r === runway
    }
    sim.startTraffic(5)
    const arrival = sim.context.planes[0]
    expect(arrival).toBeDefined()
    expect(arrival.fl).toBe(15000)
    expect(arrival.operations.handoff).toMatchObject({
      altitude: 15000,
      minimumAltitude: 12000,
      fix: 'ENTRY50',
    })
    expect(arrival.operations.clearance.fallback?.altitude).toBe(5000)
    for (
      let seconds = 0;
      seconds < 180 && !arrival.operations.handoff?.offered;
      seconds += 2
    ) {
      sim.tick(2)
      expect(arrival.fl).toBe(15000)
    }
    expect(arrival.operations.handoff?.offered).toBe(true)
    sim.applyCommand({ planeId: arrival.id, action: { type: 'release' } })
    expect(arrival.control).toBe('local')
    advance(sim, 120)
    expect(arrival.fl).toBeLessThan(15000)
    expect(
      sim.context.traffic.flights.some((f) => f.status === 'blocked')
    ).toBe(false)
  } finally {
    sim.dispose()
  }
})

it.each([0, 0.99])(
  'keeps arrivals present when departures have far more route choices (random %s)',
  (sample) => {
    const base: FlightOption = {
      airport: 'LIRQ',
      remote: 'REMOTE',
      direction: 'departure',
      runway: '23',
      route: new AtsRoute(),
      aircraftTypes: ['A319'],
    }
    const options = [
      ...Array.from({ length: 128 }, (_, i) => ({
        ...base,
        remote: `DEP${i}`,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        ...base,
        direction: 'arrival' as const,
        runway: '05',
        remote: `ARR${i}`,
      })),
    ]
    const slots = Array.from({ length: 60 }, (_, i) =>
      selectFlightOption(options, i, () => sample)
    )
    expect(slots[0].direction).toBe('arrival')
    expect(slots.filter((o) => o.direction === 'arrival')).toHaveLength(30)
    expect(slots.filter((o) => o.direction === 'departure')).toHaveLength(30)
    expect(
      selectFlightOption(
        options.filter((o) => o.direction === 'departure'),
        0,
        () => sample
      ).direction
    ).toBe('departure')
  }
)

it('brings a planned arrival handoff forward after two minutes of early REL coordination', async () => {
  const simulation = new Simulation({ random: seededRandom(42) })
  try {
    simulation.installScenario(
      await makeScenarioGateway().loadScenarioByName('ROME')
    )
    simulation.startTraffic(1)
    const flight = simulation.context.traffic.flights.find(
      (f) => f.direction === 'arrival' && f.handoffSeconds > 400
    )!
    expect(flight).toBeDefined()
    flight.releaseRequested = true
    flight.releaseRequestedAt = simulation.context.elapsedSeconds
    simulation.tick(1)
    const plane = simulation.context.planes.find(
      (p) => p.scheduleId === flight.id
    )!
    expect(plane).toBeDefined()
    expect(plane.control).toBe('enroute')
    const fix = plane.operations.clearance.route!.legs.find(
      (leg) => leg.identifier === plane.operations.handoff!.fix
    )!.coordinate!
    const distance = () =>
      plane
        .getLatLon()
        .distanceTo(new LatLon(fix.getLatitude(), fix.getLongitude())) / 1852
    expect(distance()).toBeGreaterThan(1)
    advance(simulation, 118)
    expect(plane.control).toBe('enroute')
    simulation.tick(1)
    expect(plane.control).toBe('local')
    expect(distance()).toBeGreaterThan(1)
    expect(simulation.context.elapsedSeconds).toBeLessThan(
      flight.handoffSeconds
    )
    plane.control = 'enroute'
    simulation.tick(2)
    expect(plane.control).toBe('enroute')
  } finally {
    simulation.dispose()
  }
})
