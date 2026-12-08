import sqlite3 from 'sqlite3'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeScenarioGateway, resolveDatabasePath } from './Scenario'
import { convertProcedures, decodeAltitude, Row } from './convert'
import { Scenario } from '../../../core/entities/Scenario'
import { Airport } from '../../../core/entities/Airport'
import { Runway } from '../../../core/entities/Runway'
import { Simulation } from '../../../core/Simulation'
import { Coordinate } from '../../../core/valueObjects/Coordinate'
import { prepareProcedure } from '../../../core/navigation/guidance'
import { approachAvailability } from '../../../core/navigation/approach'
import { scenarioSnapshot } from '../../../core/snapshots'
import { ScenarioSnapshot } from '../../../shared/protocol'
let root: string, file: string
const schema: Record<string, string> = {
  tbl_holdings:
    'waypoint_identifier,waypoint_latitude,waypoint_longitude,inbound_holding_course,turn_direction,minimum_altitude,leg_length,leg_time',
  tbl_header: 'version,current_airac',
  tbl_airports:
    'airport_identifier,airport_identifier_3letter,airport_name,airport_ref_latitude,airport_ref_longitude',
  tbl_runways:
    'id,airport_identifier,runway_identifier,runway_latitude,runway_longitude,runway_true_bearing,runway_magnetic_bearing,runway_length,runway_width,landing_threshold_elevation,threshold_crossing_height,llz_identifier',
  tbl_localizers_glideslopes:
    'airport_identifier,runway_identifier,llz_identifier,gs_angle,llz_frequency,llz_bearing',
  tbl_pathpoints: 'airport_identifier,approach_procedure_ident,glidepath_angle',
  tbl_enroute_waypoints:
    'id,waypoint_identifier,waypoint_latitude,waypoint_longitude',
  tbl_terminal_waypoints:
    'id,waypoint_identifier,waypoint_latitude,waypoint_longitude',
  tbl_vhfnavaids:
    'id,vor_identifier,vor_latitude,vor_longitude,vor_frequency,navaid_class',
  tbl_enroute_ndbnavaids:
    'id,ndb_identifier,ndb_latitude,ndb_longitude,ndb_frequency',
  tbl_terminal_ndbnavaids:
    'id,ndb_identifier,ndb_latitude,ndb_longitude,ndb_frequency',
  tbl_enroute_airways:
    'route_identifier,seqno,waypoint_identifier,waypoint_latitude,waypoint_longitude',
}
const legColumns =
  'airport_identifier,procedure_identifier,route_type,transition_identifier,seqno,waypoint_identifier,waypoint_latitude,waypoint_longitude,waypoint_description_code,path_termination,altitude_description,altitude1,altitude2,magnetic_course,id'
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'atc-sqlite-'))
  file = join(root, 'navigation.sqlite')
  const db = new sqlite3.Database(file)
  const run = (sql: string, params: unknown[] = []) =>
    new Promise<void>((resolve, reject) =>
      db.run(sql, params, (e) => (e ? reject(e) : resolve()))
    )
  for (const [table, cols] of Object.entries({
    ...schema,
    tbl_sids: legColumns,
    tbl_stars: legColumns,
    tbl_iaps: legColumns,
  }))
    await run(
      `CREATE TABLE ${table} (${cols
        .split(',')
        .map(
          (c) =>
            `${c} ${['seqno', 'altitude1', 'altitude2'].includes(c) ? 'NUMERIC' : ''}`
        )
        .join(',')})`
    )
  await run("INSERT INTO tbl_header VALUES ('1.15','9999')")
  await run(
    "INSERT INTO tbl_airports VALUES ('TEST','TST','Test international',0,179.8),('ZERO','','No procedures',-35,151),('REM1','','Remote',20,120)"
  )
  await run(
    "INSERT INTO tbl_runways VALUES ('TEST09','TEST','RW09',0,179.8,90,80,9000,150,10,50,'ILL'),('TEST27','TEST','RW27',0,179.82,270,260,9000,150,10,50,NULL)"
  )
  await run(
    "INSERT INTO tbl_localizers_glideslopes VALUES ('TEST','RW09','ILL',3,110.5,80)"
  )
  const insert = async (table: string, values: unknown[]) =>
    run(
      `INSERT INTO ${table} VALUES (${values.map(() => '?').join(',')})`,
      values
    )
  await insert('tbl_sids', [
    'TEST',
    'DEP1',
    '5',
    'RW09',
    10,
    'FAR',
    0,
    -177,
    'E',
    'IF',
    '+',
    3000,
    null,
    null,
    'tbl_terminal_waypoints|TESTFAR',
  ])
  await insert('tbl_sids', [
    'TEST',
    'DEP1',
    '6',
    'EXIT',
    10,
    'FAR',
    0,
    -177,
    'E',
    'IF',
    null,
    3000,
    null,
    null,
    'tbl_terminal_waypoints|TESTFAR',
  ])
  await insert('tbl_sids', [
    'TEST',
    'DEP1',
    '6',
    'EXIT',
    20,
    'END',
    1,
    -176,
    'E',
    'TF',
    null,
    null,
    null,
    null,
    'tbl_terminal_waypoints|TESTEND',
  ])
  await insert('tbl_iaps', [
    'TEST',
    'I09',
    'I',
    null,
    10,
    'START',
    0,
    179.5,
    'E  I',
    'IF',
    'J',
    2500,
    2500,
    null,
    'tbl_terminal_waypoints|TESTSTART',
  ])
  await insert('tbl_iaps', [
    'TEST',
    'I09',
    'I',
    null,
    20,
    'FINAL',
    0,
    179.6,
    'E  F',
    'CF',
    'H',
    2500,
    1338,
    80,
    'tbl_terminal_waypoints|TESTFINAL',
  ])
  await insert('tbl_iaps', [
    'TEST',
    'I09',
    'I',
    null,
    30,
    'RW09',
    0,
    179.8,
    'G  M',
    'CF',
    null,
    60,
    null,
    80,
    'tbl_runways|TEST09',
  ])
  await insert('tbl_iaps', [
    'TEST',
    'I09',
    'I',
    null,
    40,
    null,
    null,
    null,
    '  M',
    'CA',
    '+',
    400,
    null,
    80,
    '',
  ])
  await run(
    "INSERT INTO tbl_enroute_waypoints VALUES ('CROSS','CROSS',0,-179.9),('FARBACK','FARBACK',0,100)"
  )
  await new Promise<void>((resolve, reject) =>
    db.close((e) => (e ? reject(e) : resolve()))
  )
})
afterEach(() => rm(root, { recursive: true, force: true }))
it('searches the worldwide catalogue without a preset and loads exactly the selected airport at the date line', async () => {
  const g = makeScenarioGateway(file)
  try {
    expect(
      (await g.searchAirports!('tst')).airports.map((a) => a.icao)
    ).toEqual(['TEST'])
    expect((await g.searchAirports!('')).total).toBe(3)
    expect(
      (await g.previewAirport!('TEST')).procedures.map((p) => p.name)
    ).toEqual(['DEP1', 'I09'])
    const s = await g.loadScenarioByAirportCode('test')
    expect(s.airports.map((a) => a.icao)).toEqual(['TEST'])
    expect(s.longitudeCenter).toBe(179.8)
    expect(s.runways.map((r) => r.name)).toEqual(['09', '27'])
    expect(
      s.atsRoutes.find((r) => r.name === 'DEP1')?.legs.map((l) => l.identifier)
    ).toEqual(['FAR', 'END'])
    expect(Object.values(s.waypoints).some((w) => w.label === 'FAR')).toBe(true)
    expect(Object.values(s.waypoints).some((w) => w.label === 'CROSS')).toBe(
      true
    )
    expect(Object.values(s.waypoints).some((w) => w.label === 'FARBACK')).toBe(
      false
    )
    expect(s.runways[0].localizerCourse).toBe(90)
    expect(s.atsRoutes.find((r) => r.name === 'I09')?.legs[1]).toMatchObject({
      altitude_1: 2500,
      glideAltitude: 1338,
      heading: 90,
    })
    expect(approachAvailability(s)).toMatchObject([
      { name: 'I09', available: true },
    ])
    expect(ScenarioSnapshot.is(scenarioSnapshot(s))).toBe(true)
    const again = await g.loadScenarioByName('TEST')
    expect(scenarioSnapshot(again)).toEqual(scenarioSnapshot(s))
    expect(again.runways[0]).not.toBe(s.runways[0])
    expect((await g.loadScenarioByAirportCode('ZERO')).atsRoutes).toEqual([])
    await expect(g.loadScenarioByName('ROME')).rejects.toThrow('not found')
  } finally {
    await g.close!()
  }
})
it('never creates a missing database and reports empty configuration', async () => {
  expect(() => resolveDatabasePath('')).toThrow('SQLITE_DB_PATH')
  const g = makeScenarioGateway(join(root, 'missing.sqlite'))
  await expect(g.searchAirports!('')).rejects.toThrow('read-only')
  await g.close!()
})
it('decodes ordinary and glide altitude encodings without conflating null and zero', () => {
  expect(
    decodeAltitude({
      altitude_description: null,
      altitude1: 0,
      altitude2: null,
    })
  ).toMatchObject({ altitude_constraint: 1, altitude_1: 0 })
  expect(
    decodeAltitude({
      altitude_description: 'H',
      altitude1: 2500,
      altitude2: 1338,
    })
  ).toMatchObject({
    altitude_constraint: 2,
    altitude_1: 2500,
    glideAltitude: 1338,
  })
  expect(
    decodeAltitude({
      altitude_description: 'B',
      altitude1: 8000,
      altitude2: 6000,
    })
  ).toMatchObject({
    altitude_constraint: 4,
    altitude_1: 8000,
    altitude_2: 6000,
  })
  expect(() =>
    decodeAltitude({ altitude_description: '?', altitude1: 1000 })
  ).toThrow('Unknown altitude')
})
it('composes runway-family branches without interleaving their sequences', () => {
  const s = new Scenario()
  s.airports = [Object.assign(new Airport(), { icao: 'TEST' })]
  s.runways = ['09L', '09R', '27'].map((name) =>
    Object.assign(new Runway(), { name })
  )
  const row = (
    type: string,
    tr: string | null,
    seq: number,
    id: string,
    lon: number
  ): Row => ({
    airport_identifier: 'TEST',
    procedure_identifier: 'ARR1',
    route_type: type,
    transition_identifier: tr,
    seqno: seq,
    waypoint_identifier: id,
    waypoint_latitude: 0,
    waypoint_longitude: lon,
    waypoint_description_code: 'E',
    path_termination: seq === 10 ? 'IF' : 'TF',
  })
  const routes = convertProcedures(
    [
      row('5', null, 10, 'ENTRY', 1),
      row('6', 'RW09B', 10, 'ENTRY', 1),
      row('6', 'RW09B', 20, 'LEFT', 2),
      row('6', 'RW27', 10, 'ENTRY', 1),
      row('6', 'RW27', 20, 'RIGHT', 3),
    ],
    'tbl_stars',
    s,
    0
  )
  expect(
    routes.map((r) => [r.runwayName, r.legs.map((l) => l.identifier)])
  ).toEqual([
    ['09L', ['ENTRY', 'LEFT']],
    ['09R', ['ENTRY', 'LEFT']],
    ['27', ['ENTRY', 'RIGHT']],
  ])
  for (const route of routes)
    expect(() => prepareProcedure(route, s.waypoints)).not.toThrow()
})
it('loads a database candidate into the simulator without any static navigation files', async () => {
  const g = makeScenarioGateway(file),
    sim = new Simulation()
  try {
    const s = await g.loadScenarioByAirportCode('TEST')
    sim.installScenario(s)
    expect(sim.snapshot().scenario?.name).toBe('TEST')
    expect(sim.context.scenario.source?.cycle).toBe('9999')
  } finally {
    sim.dispose()
    await g.close!()
  }
})

it('retains contradictory source rows as a diagnosed procedure instead of rejecting the whole airport', () => {
  const scenario = new Scenario()
  scenario.airports = [Object.assign(new Airport(), { icao: 'TEST' })]
  const base: Row = {
    airport_identifier: 'TEST',
    procedure_identifier: 'ARR1',
    route_type: '5',
    transition_identifier: null,
    seqno: 10,
    waypoint_description_code: 'E',
    path_termination: 'IF',
    waypoint_identifier: 'FIRST',
    waypoint_latitude: 0,
    waypoint_longitude: 1,
  }
  const routes = convertProcedures(
    [base, { ...base, waypoint_identifier: 'SECOND', waypoint_longitude: 2 }],
    'tbl_stars',
    scenario,
    0
  )
  expect(routes).toHaveLength(1)
  expect(routes[0].legs.map((s) => s.identifier)).toEqual(['FIRST', 'SECOND'])
  expect(routes[0].issue).toContain('Ambiguous duplicate source sequence')
  expect(() => prepareProcedure(routes[0], scenario.waypoints)).toThrow(
    'Ambiguous duplicate'
  )
})

it('preserves source navaid scope and airway flight levels in browser snapshots', async () => {
  const db = new sqlite3.Database(file)
  const run = (sql: string) =>
    new Promise<void>((resolve, reject) =>
      db.run(sql, (error) => (error ? reject(error) : resolve()))
    )
  await run('ALTER TABLE tbl_vhfnavaids ADD COLUMN airport_identifier')
  await run('ALTER TABLE tbl_enroute_airways ADD COLUMN flightlevel')
  await run(
    "INSERT INTO tbl_vhfnavaids VALUES ('V1','ENV',0,179.8,110,'V',NULL),('V2','TMV',0,179.9,111,'V','TEST')"
  )
  await run(
    "INSERT INTO tbl_terminal_ndbnavaids VALUES ('N1','TMN',0,179.85,350)"
  )
  await run(
    "INSERT INTO tbl_enroute_airways VALUES ('LOW',10,'A',0,179.8,'L'),('LOW',20,'B',0,179.9,'L'),('HIGH',10,'A',0,179.8,'H'),('HIGH',20,'B',0,179.9,'H'),('BOTH',10,'A',0,179.8,'B'),('BOTH',20,'B',0,179.9,'B')"
  )
  await new Promise<void>((resolve, reject) =>
    db.close((error) => (error ? reject(error) : resolve()))
  )
  const gateway = makeScenarioGateway(file)
  try {
    const snapshot = scenarioSnapshot(
      await gateway.loadScenarioByAirportCode('TEST')
    )
    const points = Object.values(snapshot.waypoints)
    expect(points.find((point) => point.label === 'ENV')?.navaidScope).toBe(
      'enroute'
    )
    expect(points.find((point) => point.label === 'TMV')?.navaidScope).toBe(
      'terminal'
    )
    expect(points.find((point) => point.label === 'TMN')?.navaidScope).toBe(
      'terminal'
    )
    expect(
      snapshot.atsRoutes
        .filter((route) => route.type === 'ATS')
        .map((route) => [route.name, route.flightLevel])
    ).toEqual([
      ['BOTH', 'B'],
      ['HIGH', 'H'],
      ['LOW', 'L'],
    ])
    expect(ScenarioSnapshot.is(snapshot)).toBe(true)
  } finally {
    await gateway.close!()
  }
})

it('imports the highest airport MSA sector and serializes feet without altering the source database', async () => {
  const db = new sqlite3.Database(file)
  const run = (sql: string) =>
    new Promise<void>((resolve, reject) =>
      db.run(sql, (e) => (e ? reject(e) : resolve()))
    )
  await run(
    'CREATE TABLE tbl_airport_msa (airport_identifier,sector_altitude_1,sector_altitude_2,sector_altitude_3,sector_altitude_4,sector_altitude_5)'
  )
  await run(
    "INSERT INTO tbl_airport_msa VALUES ('TEST',49,88,78,NULL,NULL),('TEST',5800,NULL,NULL,NULL,NULL),('REM1',350,NULL,NULL,NULL,NULL)"
  )
  await new Promise<void>((resolve, reject) =>
    db.close((e) => (e ? reject(e) : resolve()))
  )
  const gateway = makeScenarioGateway(file)
  try {
    const scenario = await gateway.loadScenarioByAirportCode('TEST')
    expect(scenario.airports[0].minimumSectorAltitudeFeet).toBe(8800)
    expect(
      scenarioSnapshot(scenario).airports[0].minimumSectorAltitudeFeet
    ).toBe(8800)
    expect(ScenarioSnapshot.is(scenarioSnapshot(scenario))).toBe(true)
    expect(
      scenario.diagnostics.some((d) => d.includes('MSA unavailable'))
    ).toBe(false)
    const missing = await gateway.loadScenarioByAirportCode('ZERO')
    expect(missing.airports[0].minimumSectorAltitudeFeet).toBeUndefined()
    expect(missing.diagnostics).toContain(
      'ZERO: MSA unavailable; arrival releases use published STAR limits'
    )
  } finally {
    await gateway.close!()
  }
})
it('keeps airports usable when the optional MSA table is absent', async () => {
  const gateway = makeScenarioGateway(file)
  try {
    const scenario = await gateway.loadScenarioByAirportCode('TEST')
    expect(scenario.airports[0].minimumSectorAltitudeFeet).toBeUndefined()
    expect(scenario.diagnostics).toContain(
      'TEST: MSA unavailable; arrival releases use published STAR limits'
    )
  } finally {
    await gateway.close!()
  }
})

it('uses TA as TL even with a different published TL and retains facilities sharing a frequency', async () => {
  const db = new sqlite3.Database(file)
  const run = (sql: string) =>
    new Promise<void>((resolve, reject) =>
      db.run(sql, (e) => (e ? reject(e) : resolve()))
    )
  await run('ALTER TABLE tbl_airports ADD COLUMN transition_altitude NUMERIC')
  await run('ALTER TABLE tbl_airports ADD COLUMN transition_level NUMERIC')
  await run(
    "UPDATE tbl_airports SET transition_altitude=6000,transition_level=8000 WHERE airport_identifier='TEST'"
  )
  await run(
    'CREATE TABLE tbl_airport_communication (airport_identifier,communication_type,communication_frequency,callsign)'
  )
  await run(
    "INSERT INTO tbl_airport_communication VALUES ('TEST','APP',125.82,'FLORENCE'),('TEST','RDR',125.82,'FLORENCE'),('TEST','TWR',118.3,'FLORENCE')"
  )
  await new Promise<void>((resolve, reject) =>
    db.close((e) => (e ? reject(e) : resolve()))
  )
  const gateway = makeScenarioGateway(file)
  try {
    const scenario = await gateway.loadScenarioByAirportCode('TEST')
    const airport = scenarioSnapshot(scenario).airports[0]
    expect(airport.transitionAltitudeFeet).toBe(6000)
    expect(airport.transitionLevelFeet).toBe(6000)
    expect(airport.communications).toHaveLength(3)
    expect(
      airport.communications
        ?.filter((c) => c.frequency === 125.82)
        .map((c) => c.type)
    ).toEqual(['APP', 'RDR'])
    expect(ScenarioSnapshot.is(scenarioSnapshot(scenario))).toBe(true)
  } finally {
    await gateway.close!()
  }
})
