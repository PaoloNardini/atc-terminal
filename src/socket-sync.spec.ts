import { AddressInfo } from 'net'

// Match the browser command timeout while large fixture loads run alongside other suites.
jest.setTimeout(20000)
import { io, Socket } from 'socket.io-client'
import { makeScenarioGateway } from './infrastructure/navdata/plainTextGateway/Scenario'
import { createApplication } from './start'
import { PlaneMessage, SimulationSnapshot } from './shared/protocol'
import type { CommandResult } from './shared/protocol'
import { Coordinate } from './core/valueObjects/Coordinate'
import { Waypoint } from './core/entities/Waypoint'

const event = <T>(
  socket: Socket,
  name: string,
  predicate: (value: T) => boolean = () => true
): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, listener)
      reject(new Error(`Timed out waiting for ${name}`))
    }, 8000)
    const listener = (value: T) => {
      if (!predicate(value)) return
      clearTimeout(timer)
      socket.off(name, listener)
      resolve(value)
    }
    socket.on(name, listener)
  })
const request = (
  socket: Socket,
  name: string,
  payload: unknown
): Promise<CommandResult> =>
  new Promise((resolve, reject) => {
    socket
      .timeout(8000)
      .emit(name, payload, (error: Error | null, result: CommandResult) =>
        error ? reject(error) : resolve(result)
      )
  })

it.each(['report', 'check-in'] as const)(
  'acknowledges a pilot %s with manual ROGER without a readback loop',
  async (kind) => {
    const app = createApplication({ now: () => 0 })
    const address = (await app.listen(0)) as AddressInfo
    const plane = app.simulation.createPlane()
    plane.callsign = 'TST1'
    plane.setCoordinate(new Coordinate(0, -0.05))
    plane.setCurrentHeadingDegrees(90)
    plane.setCurrentSpeedKts(250)
    plane.setCurrentAltitudeFeet(7500)
    app.context.scenario.waypoints.GONGA = Object.assign(new Waypoint(), {
      name: 'GONGA',
      label: 'GONGA',
      latitude: 0,
      longitude: 0,
    })
    app.simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'hold', waypoint: 'GONGA', radial: 90 },
    })
    app.simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 7500 },
    })
    if (kind === 'check-in') plane.updateRadio({ awaitingCheckIn: true })
    const socket = io(`http://127.0.0.1:${address.port}`, {
      autoConnect: false,
      reconnection: false,
    })
    try {
      const ready = event(socket, 'GEN')
      socket.connect()
      await ready
      const reported = event<import('./shared/protocol').RadioMessage>(
        socket,
        'RADIO',
        (message) => message.entry.kind === kind
      )
      for (let i = 0; i < 15; i++)
        await app.useCases.timerTick({
          context: app.context,
          useCases: app.useCases,
          elapsedSeconds: 2,
        })
      expect((await reported).entry.speaker).toBe('pilot')
      const navigation = plane.navigation,
        clearance = plane.operations.clearance,
        pilotMessages = app.context.communications.filter(
          (entry) => entry.speaker === 'pilot'
        ).length
      const acknowledged = event<import('./shared/protocol').RadioMessage>(
        socket,
        'RADIO',
        (message) => message.entry.rawCommand === 'TST1 ROGER'
      )
      expect((await request(socket, 'TALK', 'TST1 ROGER')).status).toBe(
        'success'
      )
      expect((await acknowledged).entry.text).toBe('TST1, ROGER.')
      expect(
        app.context.communications.filter((entry) => entry.speaker === 'pilot')
      ).toHaveLength(pilotMessages)
      expect(plane.navigation).toEqual(navigation)
      expect(plane.operations.clearance).toEqual(clearance)
      expect(plane.pilotRadio.awaitingReply).toBeUndefined()
      expect(plane.pilotRadio.awaitingCheckIn).toBe(false)
      const maintained = event<import('./shared/protocol').RadioMessage>(
        socket,
        'RADIO',
        (message) => message.entry.rawCommand === 'TST1 MAINTAIN'
      )
      expect((await request(socket, 'TALK', 'TST1 MAINTAIN')).status).toBe(
        'success'
      )
      expect((await maintained).entry.text).toBe('TST1, Ok Maintain.')
    } finally {
      socket.disconnect()
      await app.close()
    }
  }
)

it('shares x3/x5 speed changes and settles elapsed time at the previous rate', async () => {
  let now = 0
  const app = createApplication({ now: () => now })
  const address = (await app.listen(0)) as AddressInfo
  const sockets = [0, 1].map(() =>
    io(`http://127.0.0.1:${address.port}`, {
      autoConnect: false,
      reconnection: false,
    })
  )
  try {
    const ready = sockets.map((socket) => event(socket, 'GEN'))
    sockets.forEach((socket) => socket.connect())
    await Promise.all(ready)
    for (const [rate, elapsed] of [
      [3, 1],
      [5, 4],
      [1, 9],
    ] as const) {
      const changed = event<SimulationSnapshot>(
        sockets[1],
        'GEN',
        (snapshot) => snapshot.time.rate === rate
      )
      now += 1000
      expect((await request(sockets[0], 'TALK', `!X${rate}`)).status).toBe(
        'success'
      )
      const snapshot = await changed
      expect(SimulationSnapshot.is(snapshot)).toBe(true)
      expect(snapshot.time.elapsedSeconds).toBe(elapsed)
      expect(app.context.rate).toBe(rate)
    }
  } finally {
    sockets.forEach((socket) => socket.disconnect())
    await app.close()
  }
})

it.each([
  [17000, 12000, 'Descending'],
  [12000, 17000, 'Climbing'],
] as const)(
  'combines the readback and leaving report when changing from %s to %s',
  async (from, to, verb) => {
    const app = createApplication({ now: () => 0 })
    const address = (await app.listen(0)) as AddressInfo
    const plane = app.simulation.createPlane()
    plane.callsign = 'PLANE123'
    plane.setCurrentAltitudeFeet(from)
    plane.setCurrentSpeedKts(200)
    const socket = io(`http://127.0.0.1:${address.port}`, {
      autoConnect: false,
      reconnection: false,
    })
    try {
      const ready = event(socket, 'GEN')
      socket.connect()
      await ready
      const readback = event<import('./shared/protocol').RadioMessage>(
        socket,
        'RADIO',
        (message) => message.entry.kind === 'readback'
      )
      const result = await request(socket, 'TALK', `PLANE123 FL${to / 100}`)
      expect(result.status).toBe('success')
      expect((await readback).entry.text).toBe(
        `${verb} to FL ${to / 100}, leaving now ${from / 100}, PLANE123.`
      )
      app.simulation.tick(2)
      expect(plane.fl).not.toBe(from)
      expect(plane.pilotRadio.descentReports).toEqual([])
      expect(
        app.context.communications.filter((entry) => entry.speaker === 'pilot')
      ).toHaveLength(1)
    } finally {
      socket.disconnect()
      await app.close()
    }
  }
)

it('synchronizes new/reconnected clients without resetting and broadcasts an explicit reset', async () => {
  const app = createApplication({ scenarioGateway: makeScenarioGateway() })
  const address = (await app.listen(0)) as AddressInfo
  const url = `http://127.0.0.1:${address.port}`
  const a = io(url, { autoConnect: false, reconnection: false })
  const b = io(url, { autoConnect: false, reconnection: false })
  try {
    const initial = event<SimulationSnapshot>(a, 'GEN')
    a.connect()
    expect(SimulationSnapshot.is(await initial)).toBe(true)
    const scenario = event<SimulationSnapshot>(
      a,
      'GEN',
      (p) => p.scenario?.name === 'ROME'
    )
    expect(
      (await request(a, 'TALK', { requestId: 'load', text: '!LS ROME' })).status
    ).toBe('success')
    expect(SimulationSnapshot.is(await scenario)).toBe(true)
    const added = event<PlaneMessage>(
      a,
      'PLANES',
      (p) => p.type === 'ADD_PLANE'
    )
    expect((await request(a, 'TALK', '!P+')).status).toBe('success')
    const addition = await added
    expect(PlaneMessage.is(addition)).toBe(true)
    const plane = addition.plane
    const joined = event<SimulationSnapshot>(b, 'GEN')
    b.connect()
    expect((await joined).planes[0].id).toBe(plane.id)
    const before = app.context.planes[0]
    const generationBeforeFailure = app.context.generation
    expect((await request(a, 'TALK', '!LS MISSING')).status).toBe('error')
    expect(app.context.planes[0]).toBe(before)
    expect(app.context.generation).toBe(generationBeforeFailure)
    expect((await request(a, 'TALK', '!LS ROME EXTRA')).status).toBe('error')
    b.disconnect()
    const rejoined = event<SimulationSnapshot>(b, 'GEN')
    b.connect()
    const state = await rejoined
    expect(state.planes[0].id).toBe(plane.id)
    expect(state.scenario?.runways.length).toBeGreaterThan(0)
    expect(app.context.planes[0]).toBe(before)
    const sync = event<SimulationSnapshot>(a, 'GEN')
    expect((await request(a, 'GEN', 'INIT')).status).toBe('success')
    expect((await sync).planes[0].id).toBe(plane.id)
    const stop = jest.spyOn(before.actor, 'stop')
    const resetA = event<SimulationSnapshot>(
      a,
      'GEN',
      (p) => p.generation === 2
    )
    const resetB = event<SimulationSnapshot>(
      b,
      'GEN',
      (p) => p.generation === 2
    )
    expect(
      (await request(a, 'GEN', { type: 'RESET', requestId: 'reset' })).status
    ).toBe('success')
    for (const snapshot of await Promise.all([resetA, resetB])) {
      expect(snapshot.planes.some((p) => p.id === plane.id)).toBe(false)
      expect(snapshot.scenario?.runways).toEqual(state.scenario?.runways)
      expect(snapshot.scenario?.weather).toEqual(state.scenario?.weather)
      expect(snapshot.traffic?.running).toBe(true)
      expect(snapshot.traffic?.flights.length).toBeGreaterThan(0)
    }
    expect(stop).toHaveBeenCalledTimes(1)
    expect(app.context.parameters.lastTimer).toBe(0)
  } finally {
    a.disconnect()
    b.disconnect()
    await app.close()
  }
})

it('validates requests, returns partial results only to the sender, and honors subscriptions', async () => {
  const app = createApplication({ scenarioGateway: makeScenarioGateway() })
  const address = (await app.listen(0)) as AddressInfo
  const url = `http://127.0.0.1:${address.port}`
  const a = io(url, { autoConnect: false, reconnection: false })
  const b = io(url, { autoConnect: false, reconnection: false })
  try {
    const connected = [event(a, 'GEN'), event(b, 'GEN')]
    a.connect()
    b.connect()
    await Promise.all(connected)
    const replies: unknown[] = []
    b.on('RESULT', (value) => replies.push(value))
    expect((await request(a, 'TALK', 17)).status).toBe('error')
    expect(
      (
        await request(a, 'GEN', {
          type: 'SYNC',
          clientId: 'b',
          subscriptions: ['private'],
        })
      ).status
    ).toBe('error')
    expect(
      (await request(a, 'MOUSE', { e: 'click', x: 'not a number', y: 0 }))
        .status
    ).toBe('error')
    const scoped = event<SimulationSnapshot>(b, 'GEN')
    await request(b, 'GEN', {
      type: 'SYNC',
      clientId: 'browser-b',
      panelId: 'strips',
      subscriptions: ['planes'],
    })
    expect((await scoped).scenario).toBeNull()
    let scenarios = 0
    b.on('SCENARIO', () => scenarios++)
    await request(a, 'TALK', '!LS ROME')
    const added = event<PlaneMessage>(
      b,
      'PLANES',
      (p) => p.type === 'ADD_PLANE'
    )
    await request(a, 'TALK', '!P+')
    expect(PlaneMessage.is(await added)).toBe(true)
    const result = await request(a, 'TALK', {
      requestId: 'partial',
      text: 'TST0 H90 TO UNKNOWN S250',
    })
    expect(result).toMatchObject({
      requestId: 'partial',
      status: 'partial',
      appliedActions: ['H90'],
    })
    const invalid = await request(a, 'TALK', 'TST0 H999')
    expect(invalid.status).toBe('error')
    await request(b, 'GEN', 'SYNC')
    expect(scenarios).toBe(0)
    expect(replies).toEqual([])
    const failed = jest
      .spyOn(app.useCases, 'loadScenario')
      .mockRejectedValueOnce(new Error('private path'))
    const failure = await request(a, 'TALK', '!LS ROME')
    expect(failure.status).toBe('error')
    expect(failure.message).not.toContain('private path')
    expect((await request(a, 'TALK', '!P+')).status).toBe('success')
    failed.mockRestore()
  } finally {
    a.disconnect()
    b.disconnect()
    await app.close()
  }
})

it('shares bounded communications and fences strip commands against stale aircraft identities', async () => {
  const app = createApplication({ scenarioGateway: makeScenarioGateway() })
  const address = (await app.listen(0)) as AddressInfo
  const a = io(`http://127.0.0.1:${address.port}`, {
    autoConnect: false,
    reconnection: false,
  })
  const b = io(`http://127.0.0.1:${address.port}`, {
    autoConnect: false,
    reconnection: false,
  })
  try {
    const ready = [event(a, 'GEN'), event(b, 'GEN')]
    a.connect()
    b.connect()
    await Promise.all(ready)
    await request(a, 'TALK', '!LS ROME')
    await request(a, 'TALK', '!P+')
    const old = app.context.planes[0]
    const radio = event<import('./shared/protocol').RadioMessage>(
      b,
      'RADIO',
      (m) => m.entry.rawCommand === 'TST0 H180 S240 F120'
    )
    const pilot = event<import('./shared/protocol').RadioMessage>(
      b,
      'RADIO',
      (m) => m.entry.speaker === 'pilot' && m.entry.planeId === old.id
    )
    const result = await request(a, 'TALK', {
      requestId: 'strip',
      panelId: 'strips-main',
      planeId: old.id,
      text: 'TST0 H180 S240 F120',
    })
    expect(result.status).toBe('success')
    expect((await radio).entry).toMatchObject({
      planeId: old.id,
      panelId: 'strips-main',
      rawCommand: 'TST0 H180 S240 F120',
      text: expect.stringMatching(/^TST0, heading 180/),
    })
    const readback = (await pilot).entry
    expect(Number.isFinite(Date.parse(readback.recordedAt!))).toBe(true)
    const pilotCount = app.context.communications.filter(
      (entry) => entry.kind === 'readback'
    ).length
    const invalid = await request(a, 'TALK', 'TST0 TO UNKNOWNFIX')
    expect(invalid.status).toBe('error')
    expect(
      app.context.communications.filter((entry) => entry.kind === 'readback')
    ).toHaveLength(pilotCount)
    expect(readback.speaker).toBe('pilot')
    expect(readback.callsign).toBe(old.callsign)
    expect(readback.text).toContain('heading 180; maintain 240 knots;')
    expect(readback.text).toContain('FL 120')
    expect(readback.text).toMatch(/, TST0\.$/)
    expect(readback.speechText).toContain('flight level one two zero')
    expect(readback.speechText).toContain('T S T zero')
    expect(
      app.context.communications.find((entry) => entry.id === readback.replyTo)
        ?.rawCommand
    ).toBe('TST0 H180 S240 F120')
    const handoff = await request(a, 'TALK', 'TST0 SQ 0042 ID CH TWR')
    expect(handoff.status).toBe('success')
    b.disconnect()
    const handoffSync = event<SimulationSnapshot>(b, 'GEN')
    b.connect()
    expect(
      (await handoffSync).planes.find((plane) => plane.id === old.id)
    ).toMatchObject({ squack: '0042', identifying: true, control: 'tower' })
    const offFrequency = await request(a, 'TALK', 'TST0 H270')
    expect(offFrequency.status).toBe('error')
    await request(a, 'TALK', 'TST0 REL')
    expect(old.control).toBe('local')
    await request(a, 'GEN', { type: 'RESET', requestId: 'clear-history-test' })
    await request(a, 'TALK', '!LS ROME')
    await request(a, 'TALK', '!P+')
    const replacement = app.context.planes[0]
    const before = replacement.heading_target
    const stale = await request(a, 'TALK', {
      requestId: 'stale',
      panelId: 'strips-main',
      planeId: old.id,
      text: 'TST0 H270',
    })
    expect(stale.status).toBe('error')
    expect(
      app.context.communications.some(
        (entry) => entry.kind === 'readback' && entry.planeId === old.id
      )
    ).toBe(false)
    expect(replacement.heading_target).toBe(before)
    for (let i = 0; i < 102; i++) await request(a, 'TALK', 'TST0 H180')
    expect(app.context.communications).toHaveLength(100)
    b.disconnect()
    const resync = event<SimulationSnapshot>(b, 'GEN')
    b.connect()
    expect((await resync).communications).toEqual(app.context.communications)
  } finally {
    a.disconnect()
    b.disconnect()
    await app.close()
  }
}, 20000)

it('transmits a high-profile refusal as a pilot request and accepts the full 360 descent clearance', async () => {
  const app = createApplication({
    now: () => 0,
    scenarioGateway: makeScenarioGateway(),
  })
  const address = (await app.listen(0)) as AddressInfo
  const socket = io(`http://127.0.0.1:${address.port}`, {
    autoConnect: false,
    reconnection: false,
  })
  try {
    const ready = event(socket, 'GEN')
    socket.connect()
    await ready
    expect((await request(socket, 'TALK', '!LS ROME')).status).toBe('success')
    const route = app.context.scenario.atsRoutes.find(
      (r) => r.type === 'FINAL' && r.name === 'I16RY'
    )!
    for (const runway of app.context.scenario.runways) runway.landing = true
    const plane = app.simulation.createPlane('B738')
    plane.callsign = plane.completeCallsign = 'TST1'
    plane.airp_dest = route.icao
    const fix = route.legs[0].coordinate!
    plane.setCoordinate(
      new Coordinate(fix.getLatitude() + 0.02, fix.getLongitude())
    )
    plane.setCurrentSpeedKts(180)
    plane.setSpeedKts(180)
    plane.setCurrentHeadingDegrees(180)
    plane.setCurrentAltitudeFeet(15000)
    plane.setTargetAltitudeFeet(15000)
    const reply = event<import('./shared/protocol').RadioMessage>(
      socket,
      'RADIO',
      (m) => m.entry.speaker === 'pilot'
    )
    const result = await request(socket, 'TALK', 'TST1 C 16R APP I16RY')
    expect(result.message).toContain('high on profile')
    const refusal = (await reply).entry
    expect(refusal.kind).toBe('request')
    expect(refusal.text).toBe(
      'TST1 UNABLE TO I16RY HIGH ON PROFILE, request holding to lose altitude or make some 360 turns.'
    )
    expect(plane.navigation.approach).toBeUndefined()
    const snapshot = app.simulation.snapshot()
    expect(SimulationSnapshot.is(snapshot)).toBe(true)
    expect(
      snapshot.planes.find((p) => p.id === plane.id)?.navigation
        ?.descentRecovery
    ).toMatchObject({ procedure: 'I16RY' })
    const ack = event<import('./shared/protocol').RadioMessage>(
      socket,
      'RADIO',
      (m) => m.entry.kind === 'readback'
    )
    const level = Math.floor(route.legs[0].altitude_1! / 100)
    expect(
      (
        await request(
          socket,
          'TALK',
          `TST1 CLEARED TO 360 UNTIL REACHING FL ${level}`
        )
      ).status
    ).toBe('success')
    expect((await ack).entry.text).toContain(
      `360 turns until reaching flight level ${level}`
    )
    expect(plane.navigation.mode).toBe('orbit')
    expect(plane.pilotRadio.awaitingReply).toBeUndefined()
  } finally {
    socket.disconnect()
    await app.close()
  }
})
