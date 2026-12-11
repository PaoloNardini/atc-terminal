import { Coordinate } from './valueObjects/Coordinate'
import { Simulation } from './Simulation'
import { parseRadio } from './commands'
import { planeSnapshot } from './snapshots'
import { Waypoint } from './entities/Waypoint'
import { createApplication } from '../start'
import { SocketMsgType } from './entities/SocketMsgType'

it('hands aircraft away without losing guidance, requires REL, and preserves clearances on CAI', () => {
  const simulation = new Simulation()
  const plane = simulation.createPlane()
  try {
    const targets = [plane.heading_target, plane.speed_target, plane.fl_target]
    const nav = plane.navigation
    simulation.applyCommand({ planeId: plane.id, action: { type: 'continue' } })
    expect(plane.navigation).toEqual(nav)
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'handoff', station: 'TWR' },
    })
    expect(planeSnapshot(plane).control).toBe('tower')
    expect(plane.navigation).toEqual(nav)
    expect(() =>
      simulation.applyCommand({
        planeId: plane.id,
        action: { type: 'heading', heading: 200 },
      })
    ).toThrow('REL')
    expect([plane.heading_target, plane.speed_target, plane.fl_target]).toEqual(
      targets
    )
    simulation.applyCommand({ planeId: plane.id, action: { type: 'release' } })
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'heading', heading: 200 },
    })
    expect(plane.heading_target).toBe(200)
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'handoff', station: 'ATC' },
    })
    expect(plane.control).toBe('enroute')
  } finally {
    simulation.dispose()
  }
})
it('preserves octal squawk leading zeroes and times IDENT using paused/scaled simulation time', () => {
  const simulation = new Simulation()
  const plane = simulation.createPlane()
  try {
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'squawk', code: '0042' },
    })
    expect(planeSnapshot(plane).squack).toBe('0042')
    expect(() =>
      simulation.applyCommand({
        planeId: plane.id,
        action: { type: 'squawk', code: '8888' },
      })
    ).toThrow('octal')
    expect(plane.squack).toBe('0042')
    simulation.applyCommand({ planeId: plane.id, action: { type: 'identify' } })
    simulation.setPaused(true)
    simulation.tick(100)
    expect(plane.identifying).toBe(true)
    simulation.setPaused(false)
    simulation.setRate(2)
    simulation.tick(8)
    expect(plane.identifying).toBe(true)
    simulation.applyCommand({ planeId: plane.id, action: { type: 'identify' } })
    simulation.tick(1)
    expect(plane.identifying).toBe(true)
    simulation.tick(8)
    expect(plane.identifying).toBe(false)
    plane.actor.send({
      type: 'Initialize navigation',
      navigation: { ...plane.navigation, completed: true },
    })
    expect(() =>
      simulation.applyCommand({
        planeId: plane.id,
        action: { type: 'continue' },
      })
    ).toThrow('clearance')
  } finally {
    simulation.dispose()
  }
})
it('supports C fix / C TO aliases but rejects unavailable approach and go-around without changing clearance', () => {
  const simulation = new Simulation()
  const plane = simulation.createPlane()
  const fix = Object.assign(new Waypoint(), {
    name: 'FIX',
    label: 'FIX',
    latitude: 42,
    longitude: 12,
  })
  simulation.context.scenario.waypoints.FIX = fix
  simulation.context.scenario.publishedHolds = [
    {
      fix: 'FIX',
      coordinate: new Coordinate(42, 12),
      inbound: 90,
      direction: 'R',
      altitude: 3000,
      legMinutes: 1,
    },
  ]
  try {
    const direct = parseRadio(`${plane.callsign} C FIX`)
    if (direct.type !== 'aircraft') throw Error('Expected aircraft command')
    simulation.applyCommand({
      planeId: plane.id,
      action: direct.actions[0].action,
    })
    expect(plane.navigation.mode).toBe('direct')
    const nav = plane.navigation
    for (const action of [
      { type: 'approach', runway: '16L' },
      { type: 'goaround' },
    ] as const) {
      expect(() =>
        simulation.applyCommand({ planeId: plane.id, action })
      ).toThrow(/destination|active final/)
      expect(plane.navigation).toEqual(nav)
    }
    plane.setCurrentAltitudeFeet(0)
    plane.setCurrentSpeedKts(0)
    plane.actor.send({ type: 'Schedule Departure' })
    plane.runway = {
      takeoff: true,
      coordinate1: new Coordinate(42, 12),
      heading: { degrees: 90 },
      strip_length: 10000,
      strip_width: 148,
    } as typeof plane.runway
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 5000 },
    })
    const takeoff = parseRadio(`${plane.callsign} C TO`)
    if (takeoff.type !== 'aircraft') throw Error('Expected aircraft command')
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'squawk', code: '1000' },
    })
    simulation.applyCommand({
      planeId: plane.id,
      action: takeoff.actions[0].action,
    })
    expect(plane.motion.PHASE).toBe('Take-Off-Run')
  } finally {
    simulation.dispose()
  }
})
it('reports partial application when a combined command crosses a frequency handoff', async () => {
  const app = createApplication()
  const plane = app.simulation.createPlane()
  try {
    const { result } = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: `${plane.callsign} SQ 0042 CH ATC H180`,
    })
    expect(result.status).toBe('partial')
    expect(result.appliedActions).toEqual(['SQ 0042', 'CH ATC'])
    expect(plane.control).toBe('enroute')
  } finally {
    await app.close()
  }
})

it('accepts early REL for a planned strip once and keeps identity fencing', async () => {
  const { makeScenarioGateway } =
    await import('../infrastructure/navdata/plainTextGateway/Scenario')
  const app = createApplication()
  try {
    app.simulation.installScenario(
      await makeScenarioGateway().loadScenarioByName('ROME')
    )
    app.simulation.startTraffic(1)
    const flight = app.context.traffic.flights.find(
      (f) => !f.planeId && f.direction === 'arrival'
    )!
    expect(flight).toBeDefined()
    const command = (planeId?: string) =>
      app.useCases.handleCommand({
        context: app.context,
        useCases: app.useCases,
        msgType: SocketMsgType.MSG_TALK,
        msgPayload: `${flight.callsign} REL`,
        planeId,
      })
    expect((await command('stale-plane')).result.status).toBe('error')
    expect(flight.releaseRequested).toBeUndefined()
    expect((await command()).result.status).toBe('success')
    expect(flight.releaseRequestedAt).toBe(0)
    app.context.elapsedSeconds = 10
    expect((await command()).result.status).toBe('success')
    expect(flight.releaseRequestedAt).toBe(0)
    app.simulation.tick(1)
    const plane = app.context.planes.find((p) => p.scheduleId === flight.id)!
    expect(plane.control).toBe('enroute')
    expect(plane.operations.handoff?.readyAt).toBe(120)
  } finally {
    await app.close()
  }
})
