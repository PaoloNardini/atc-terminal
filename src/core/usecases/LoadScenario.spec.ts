import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { createApplication } from '../../start'
import {
  makeScenarioGateway,
  parseScenery,
} from '../../infrastructure/navdata/plainTextGateway/Scenario'
import { parseProcedures } from '../../infrastructure/navdata/plainTextGateway/ProceduresLoader'
import { parseWaypoints } from '../../infrastructure/navdata/plainTextGateway/NavaidsLoader'
import { Coordinate } from '../valueObjects'
import { createUseCase } from './LoadScenario'
import { Coordinator } from '../../application/Coordinator'
import { scenarioSnapshot } from '../snapshots'

const files: Record<string, string> = {
  'scenery.txt': 'SCENERY,TEST,0,0,2,2\nAIRP,TEST\nRWY,TEST,09,ARRDEP\n',
  '1712/Airports.txt':
    'A,TEST,Test airport,1,1\nR,09,90,5000,100,0,0,0,1,1\nR,27,270,5000,100,0,0,0,1,1.02\n',
  '1712/Waypoints.txt': 'FIX,1.1,1.1,XX\n',
  '1712/Navaids.txt': 'VOR,VOR,110,0,0,0,1.2,1.2,0,XX,0\n',
  '1712/ATS.txt': 'A,A1,1\nS,FIX,1.1,1.1,END,1.3,1.3,0,90,2\n',
  '1712/PROC/TEST.txt':
    'STAR,ARR1,09,1\nIF,FIX,1.1,1.1,VOR,0,0,2,3000,0,0,0,0\nTF,END,1.3,1.3,2,VOR,90,2,90,2,1,2000,0,1,180,0\n',
}
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'atc-scenario-'))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), text)
  }
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('loads fixtures without a context, retains source units, and never duplicates on repeated loads', async () => {
  const gateway = makeScenarioGateway(root)
  const first = await gateway.loadScenarioByName('TEST')
  expect(scenarioSnapshot(await gateway.loadScenarioByName('TEST'))).toEqual(
    scenarioSnapshot(first)
  )
  expect(first.runways).toHaveLength(2)
  expect(first.atsRoutes).toHaveLength(2)
  expect(first.atsRoutes[0].legs.map((l) => l.identifier)).toEqual([
    'FIX',
    'END',
  ])
  expect(first.atsRoutes[1].legs[1]).toMatchObject({
    type: 'TF',
    altitude_1: 2000,
    speed_1: 180,
    turn_direction: 'R',
  })
  expect(first.runways[0].coordinate2).toBe(first.runways[1].coordinate1)
  expect((await gateway.loadScenarioByAirportCode('TEST')).name).toBe('TEST')
})

it.each(['1712/PROC/TEST.txt', '1712/Waypoints.txt'])(
  'fails required missing data without altering the installed scenario or aircraft: %s',
  async (file) => {
    const app = createApplication()
    const load = createUseCase(
      { scenarioGateway: makeScenarioGateway(root) },
      app.simulation,
      new Coordinator()
    )
    try {
      await load({ context: app.context, useCases: app.useCases, name: 'TEST' })
      const plane = app.simulation.createPlane()
      app.simulation.tick(2)
      const previous = app.simulation.snapshot()
      await rm(join(root, file))
      await expect(
        load({ context: app.context, useCases: app.useCases, name: 'TEST' })
      ).rejects.toThrow()
      expect(app.simulation.snapshot()).toEqual(previous)
      expect(app.context.planes[0]).toBe(plane)
      expect(plane.actor.getSnapshot().status).toBe('active')
    } finally {
      await app.close()
    }
  }
)

it('rejects malformed numbers, references, and bounds before installation', async () => {
  const gateway = makeScenarioGateway(root)
  await writeFile(
    join(root, '1712/PROC/TEST.txt'),
    files['1712/PROC/TEST.txt'].replace('VOR,0,0', 'MISSING,0,0')
  )
  await expect(gateway.loadScenarioByName('TEST')).rejects.toThrow(
    'Unknown navaid'
  )
  await writeFile(
    join(root, '1712/PROC/TEST.txt'),
    files['1712/PROC/TEST.txt'].replace('3000', 'NaN')
  )
  await expect(gateway.loadScenarioByName('TEST')).rejects.toThrow('numeric')
  await writeFile(
    join(root, 'scenery.txt'),
    files['scenery.txt'].replace('0,0,2,2', '2,0,0,2')
  )
  await expect(gateway.loadScenarioByName('TEST')).rejects.toThrow()
  expect(() => parseScenery('SCENERY,OTHER,0,0,1,1', 'TEST')).toThrow(
    'Unknown scenario'
  )
})

it('retains unsupported source leg types and rejects unknown encodings', () => {
  const routes = parseProcedures(
    'APPTR,TEST,FIX\nFC,FIX,1,1,0, ,0,0,90,2,0,0,0,0,0,0',
    'TEST',
    [],
    {}
  )
  expect(routes[0].legs[0]).toMatchObject({
    type: 'FC',
    sourceFields: expect.any(Array),
  })
  expect(() =>
    parseProcedures('APPTR,TEST,FIX\nZZ,FIX,1,1', 'TEST', [], {})
  ).toThrow('Unknown leg')
})

it('loads bundled ROME with valid references, stable route counts, and publishes a full replacement', async () => {
  const app = createApplication({ scenarioGateway: makeScenarioGateway() })
  const dispatch = jest.spyOn(app.useCases, 'dispatch')
  try {
    const plane = app.simulation.createPlane()
    app.simulation.tick(2)
    app.simulation.setPaused(true)
    await app.useCases.loadScenario({
      context: app.context,
      useCases: app.useCases,
      name: 'ROME',
    })
    const first = scenarioSnapshot(app.context.scenario)
    expect(first.airports.map((a) => a.icao)).toEqual(['LIRF', 'LIRA', 'LIRE'])
    expect(first.runways).toHaveLength(12)
    expect(app.context.planes).toEqual([])
    expect(plane.actor.getSnapshot().status).toBe('stopped')
    expect(app.context.elapsedSeconds).toBe(0)
    expect(app.context.paused).toBe(false)
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ payload: { type: 'SNAPSHOT' } })
    )
    await app.useCases.loadScenario({
      context: app.context,
      useCases: app.useCases,
      name: 'ROME',
    })
    const reloaded = scenarioSnapshot(app.context.scenario)
    // Navigation is stable; synthetic weather and operational runway selection regenerate on load.
    expect({ ...reloaded, weather: [], runways: [] }).toEqual({
      ...first,
      weather: [],
      runways: [],
    })
    expect(
      reloaded.runways.map(
        ({ active, takeoff, landing, status, ...runway }) => runway
      )
    ).toEqual(
      first.runways.map(
        ({ active, takeoff, landing, status, ...runway }) => runway
      )
    )
    expect(app.context.generation).toBe(2)
  } finally {
    await app.close()
  }
}, 20000)

it('serializes loads in request order while leaving the coordinator free during disk work, and recovers after failure', async () => {
  const app = createApplication()
  const coordinator = new Coordinator()
  const candidate = await makeScenarioGateway(root).loadScenarioByName('TEST')
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls: string[] = []
  const load = createUseCase(
    {
      scenarioGateway: {
        loadScenarioByName: async (name) => {
          calls.push(name)
          if (name === 'FIRST') {
            await wait
            throw new Error('missing file')
          }
          return candidate
        },
        loadScenarioByAirportCode: async () => candidate,
      },
    },
    app.simulation,
    coordinator
  )
  try {
    const first = load({
      context: app.context,
      useCases: app.useCases,
      name: 'FIRST',
    })
    const rejected = expect(first).rejects.toThrow('missing file')
    const second = load({
      context: app.context,
      useCases: app.useCases,
      name: 'SECOND',
    })
    await coordinator.run(async () => {
      app.simulation.createPlane()
      app.simulation.tick(2)
    })
    expect(app.context.elapsedSeconds).toBe(2)
    expect(calls).toEqual(['FIRST'])
    release()
    await rejected
    await second
    expect(calls).toEqual(['FIRST', 'SECOND'])
    expect(app.context.scenario.name).toBe('TEST')
  } finally {
    release()
    await load.drain()
    await app.close()
  }
})

it('preserves reused terminal identifiers at distinct coordinates instead of overwriting fixes', () => {
  const fixes = parseWaypoints('FIX,0,0,XX\nFIX,1,1,XX', {
    minCoordinates: new Coordinate(-1, -1),
    maxCoordinates: new Coordinate(2, 2),
  })
  expect(
    Object.values(fixes).map((w) => [w.label, w.latitude, w.longitude])
  ).toEqual([
    ['FIX', 0, 0],
    ['FIX', 1, 1],
  ])
  expect(Object.keys(fixes)).toEqual(['FIX', 'FIX@1,1'])
})
