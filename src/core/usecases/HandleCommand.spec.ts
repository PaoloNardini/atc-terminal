import { createApplication } from '../../start'
import { Plane } from '../entities/Plane'
import { SocketMsgType } from '../entities/SocketMsgType'

it('decodes compact and spaced instructions without changing other aircraft', async () => {
  const app = createApplication()
  const plane = new Plane()
  plane.setGroundContact(false)
  const other = new Plane()
  plane.callsign = 'PLANE0'
  other.callsign = 'PLANE1'
  app.context.planes.push(plane, other)
  try {
    await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: 'PLANE0 H270 S 250 F120',
    })
    expect(plane.heading_target).toBe(270)
    expect(plane.speed_target).toBe(250)
    expect(plane.actor.getSnapshot().context.TARGET_FL).toBe(12000)
    expect(other.actor.getSnapshot().context.TARGET_FL).toBe(0)
  } finally {
    await app.close()
  }
})

it.each([
  'H361',
  'F1000',
  'S1000',
  'H-10',
  'TO UNKNOWN',
  'RAD 999 TO UNKNOWN',
  'BOGUS',
])('rejects %s without changing aircraft targets', async (instruction) => {
  const app = createApplication()
  const plane = new Plane()
  plane.setGroundContact(false)
  plane.callsign = 'PLANE0'
  app.context.planes.push(plane)
  try {
    const { result } = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: `PLANE0 ${instruction}`,
    })
    expect(result.status).toBe('error')
    expect(result.appliedActions).toEqual([])
    expect(plane.heading_target).toBe(0)
  } finally {
    await app.close()
  }
})

it('reports applied actions when a later instruction fails', async () => {
  const app = createApplication()
  const plane = new Plane()
  plane.setGroundContact(false)
  plane.callsign = 'PLANE0'
  app.context.planes.push(plane)
  try {
    const { result } = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: 'PLANE0 H90 TO UNKNOWN S250',
    })
    expect(result.status).toBe('partial')
    expect(result.appliedActions).toEqual(['H90'])
    expect(plane.heading_target).toBe(90)
    expect(plane.speed_target).toBe(0)
  } finally {
    await app.close()
  }
})

it('awaits scenario completion and reports loading failure as an error', async () => {
  const app = createApplication()
  let finish!: () => void
  const load = jest.spyOn(app.useCases, 'loadScenario').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ context: app.context })
      })
  )
  try {
    let resolved = false
    const request = app.useCases
      .handleCommand({
        context: app.context,
        useCases: app.useCases,
        msgType: SocketMsgType.MSG_TALK,
        msgPayload: '!LS',
      })
      .then((output) => {
        resolved = true
        return output
      })
    await Promise.resolve()
    expect(resolved).toBe(false)
    finish()
    expect((await request).result.status).toBe('success')
    load.mockRejectedValue(new Error('private file error'))
    const output = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: '!LS',
    })
    expect(output.result.status).toBe('error')
    expect(output.result.message).not.toContain('private file')
  } finally {
    await app.close()
  }
})

it('rejects ambiguous callsign prefixes and converts high flight levels to feet', async () => {
  const app = createApplication()
  const a = new Plane()
  a.setGroundContact(false)
  const b = new Plane()
  a.callsign = 'PLANE0'
  b.callsign = 'PLANE1'
  app.context.planes.push(a, b)
  try {
    const ambiguous = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: 'PLANE H90',
    })
    expect(ambiguous.result.status).toBe('error')
    expect(a.heading_target).toBe(0)
    expect(b.heading_target).toBe(0)
    const valid = await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: 'PLANE0 FL500',
    })
    expect(valid.result.status).toBe('success')
    expect(a.actor.getSnapshot().context.TARGET_FL).toBe(50000)
  } finally {
    await app.close()
  }
})

it('adds explicit or Auto compatible types and rejects incompatible or unknown types', async () => {
  const app = createApplication()
  const { Scenario } = await import('../entities/Scenario')
  const { Runway } = await import('../entities/Runway')
  const { Coordinate } = await import('../valueObjects/Coordinate')
  const scenario = new Scenario()
  scenario.name = 'TEST'
  scenario.runways = [
    Object.assign(new Runway(), {
      icao: 'TEST',
      name: '09',
      coordinate1: new Coordinate(0, 0),
      heading: { degrees: 90 },
      strip_length: 5118,
      strip_width: 148,
      thresholdCrossingFeet: 50,
    }),
  ]
  app.context.scenario = scenario
  const command = (msgPayload: string) =>
    app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload,
    })
  try {
    for (const text of ['!P+ A319', '!ADDPLANE AUTO'])
      expect((await command(text)).result.status).toBe('success')
    expect(app.context.planes.map((p) => p.aircraft)).toEqual(['A319', 'A319'])
    for (const text of ['!P+ B787', '!P+ B738', '!P+ UNKNOWN']) {
      expect((await command(text)).result.status).toBe('error')
      expect(app.context.planes).toHaveLength(2)
    }
  } finally {
    await app.close()
  }
})
