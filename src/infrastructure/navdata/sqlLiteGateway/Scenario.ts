import sqlite3 from 'sqlite3'
import { makeAirwayNetwork, airwayPointKey } from '../../../core/flight-plan'
import { homedir } from 'os'
import { resolve } from 'path'
import { Scenario } from '../../../core/entities/Scenario'
import { Airport } from '../../../core/entities/Airport'
import { Runway } from '../../../core/entities/Runway'
import {
  AtsRoute,
  RouteType,
  Step,
  StepType,
} from '../../../core/entities/AtsRoute'
import { NavaidType } from '../../../core/entities/Waypoint'
import { Bearing, Coordinate } from '../../../core/valueObjects'
import { ScenarioGateway } from '../../../core/gateways/ScenarioGateway'
import { prepareProcedure } from '../../../core/navigation/guidance'
import { validateScenario } from '../../../core/scenario'
import { headingDifference, normalizeHeading } from '../../../core/motion'
import { LatLon } from '../../../helpers/latlon'
import type {
  AirportChoice,
  AirportPreview,
} from '../../../shared/airport-catalogue'
import {
  Row,
  text,
  number,
  coordinate,
  runwayName,
  addFix,
  convertProcedures,
} from './convert'

export const resolveDatabasePath = (value: string) => {
  if (!value.trim())
    throw Error(
      'SQLITE_DB_PATH is required to load the worldwide airport database'
    )
  return resolve(
    value.startsWith('~/') ? resolve(homedir(), value.slice(2)) : value
  )
}
const choice = (r: Row): AirportChoice => ({
  icao: text(r.airport_identifier),
  iata: text(r.airport_identifier_3letter),
  name: text(r.airport_name),
  latitude:
    r.airport_ref_latitude == null ? NaN : Number(r.airport_ref_latitude),
  longitude:
    r.airport_ref_longitude == null ? NaN : Number(r.airport_ref_longitude),
})
const procedureTables = ['tbl_sids', 'tbl_stars', 'tbl_iaps'] as const

/** Owns read-only source access, never the active simulation or its mutable entities. */
export const makeScenarioGateway = (databasePath: string): ScenarioGateway => {
  let db: sqlite3.Database | undefined,
    opening: Promise<void> | undefined,
    closed = false
  let hasAirportMsa = false
  let hasAirportCommunication = false
  let catalogue: AirportChoice[] = [],
    header: Row = {}
  let work: Promise<unknown> = Promise.resolve()
  const all = (sql: string, params: unknown[] = []) =>
    new Promise<Row[]>((resolve, reject) =>
      db!.all(sql, params, (error, rows: Row[]) =>
        error ? reject(error) : resolve(rows)
      )
    )
  const ready = () => {
    if (!opening)
      opening = (async () => {
        const filename = resolveDatabasePath(databasePath)
        await new Promise<void>((resolve, reject) => {
          db = new sqlite3.Database(
            filename,
            sqlite3.OPEN_READONLY,
            (error) => {
              if (error) {
                db = undefined
                reject(
                  Error(
                    'Cannot open SQLITE_DB_PATH read-only; check the configured file and permissions'
                  )
                )
              } else resolve()
            }
          )
        })
        try {
          await all('PRAGMA query_only=ON')
          hasAirportMsa =
            (
              await all(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='tbl_airport_msa'"
              )
            ).length > 0
          hasAirportCommunication =
            (
              await all(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='tbl_airport_communication'"
              )
            ).length > 0
          const headers = await all('SELECT * FROM tbl_header')
          if (
            headers.length !== 1 ||
            text(headers[0].version) !== '1.15' ||
            !/^\d{4}$/.test(text(headers[0].current_airac))
          )
            throw Error(
              'Unsupported navigation database header (expected DFD v1.15)'
            )
          header = headers[0]
          for (const table of [
            'tbl_airports',
            'tbl_runways',
            ...procedureTables,
            'tbl_localizers_glideslopes',
            'tbl_pathpoints',
            'tbl_enroute_waypoints',
            'tbl_terminal_waypoints',
            'tbl_vhfnavaids',
            'tbl_enroute_ndbnavaids',
            'tbl_terminal_ndbnavaids',
            'tbl_enroute_airways',
          ])
            await all(`SELECT * FROM ${table} LIMIT 0`)
          await all(
            'SELECT airport_identifier,airport_name,airport_ref_latitude,airport_ref_longitude FROM tbl_airports LIMIT 0'
          )
          await all(
            'SELECT airport_identifier,runway_identifier,runway_latitude,runway_longitude,runway_true_bearing,runway_magnetic_bearing FROM tbl_runways LIMIT 0'
          )
          for (const table of procedureTables)
            await all(
              `SELECT airport_identifier,procedure_identifier,route_type,transition_identifier,seqno,path_termination,waypoint_description_code,altitude_description,altitude1,altitude2 FROM ${table} LIMIT 0`
            )
          catalogue = (
            await all('SELECT * FROM tbl_airports ORDER BY airport_identifier')
          ).map(choice)
          for (const airport of catalogue) {
            if (!/^[A-Z0-9]{4}$/.test(airport.icao))
              throw Error('Invalid airport identifier in database')
            new Coordinate(airport.latitude, airport.longitude)
          }
          if (new Set(catalogue.map((a) => a.icao)).size !== catalogue.length)
            throw Error('Duplicate airport identifiers in navigation database')
        } catch (error) {
          await new Promise<void>((resolve) => db!.close(() => resolve()))
          db = undefined
          throw error
        }
      })()
    return opening
  }
  const cycle = () => text(header.current_airac)
  const selected = (icao: string) => {
    if (!/^[A-Z0-9]{4}$/.test(icao))
      throw Error(
        'Select exactly one airport using its four-character ICAO identifier'
      )
    const airport = catalogue.find((a) => a.icao === icao)
    if (!airport)
      throw Error(`Airport ${icao} not found in the navigation database`)
    return airport
  }
  const previewAirport = async (icao: string): Promise<AirportPreview> => {
    await ready()
    const airport = selected(icao.toUpperCase())
    const runways = await all(
      'SELECT runway_identifier FROM tbl_runways WHERE airport_identifier=? ORDER BY runway_identifier',
      [airport.icao]
    )
    const procedures: AirportPreview['procedures'] = []
    for (const table of procedureTables) {
      const rows = await all(
        `SELECT procedure_identifier,COUNT(*) AS variants FROM (SELECT DISTINCT procedure_identifier,route_type,transition_identifier FROM ${table} WHERE airport_identifier=?) GROUP BY procedure_identifier ORDER BY procedure_identifier`,
        [airport.icao]
      )
      procedures.push(
        ...rows.map((r) => ({
          name: text(r.procedure_identifier),
          type:
            table === 'tbl_sids'
              ? 'SID'
              : table === 'tbl_stars'
                ? 'STAR'
                : 'APPROACH',
          variants: Number(r.variants),
        }))
      )
    }
    return {
      airport,
      cycle: cycle(),
      runways: runways.map((r) => runwayName(r.runway_identifier)),
      procedures,
    }
  }
  const load = async (identifier: string) => {
    await ready()
    const airport = selected(identifier.trim().toUpperCase())
    const scenario = new Scenario()
    scenario.name = airport.icao
    scenario.source = { cycle: cycle(), version: text(header.version) }
    scenario.latitudeCenter = airport.latitude
    scenario.longitudeCenter = airport.longitude
    // Non-wrapping domain bounds; longitude filtering below wraps around the selected centre.
    const radius = 100,
      latitudeSpan = radius / 60,
      longitudeSpan = Math.min(
        180,
        latitudeSpan /
          Math.max(0.01, Math.cos((airport.latitude * Math.PI) / 180))
      )
    scenario.minCoordinates = new Coordinate(
      Math.max(-90, airport.latitude - latitudeSpan),
      Math.max(-180, airport.longitude - longitudeSpan)
    )
    scenario.maxCoordinates = new Coordinate(
      Math.min(90, airport.latitude + latitudeSpan),
      Math.min(180, airport.longitude + longitudeSpan)
    )
    const a: Airport = Object.assign(new Airport(), {
      icao: airport.icao,
      name: airport.name,
      coordinate: new Coordinate(airport.latitude, airport.longitude),
      runways: [],
    })
    const [details] = await all(
      'SELECT * FROM tbl_airports WHERE airport_identifier=?',
      [airport.icao]
    )
    const transition = number(details?.transition_altitude)
    if (
      transition !== undefined &&
      Number.isFinite(transition) &&
      transition > 0
    ) {
      a.transitionAltitudeFeet = transition
      a.transitionLevelFeet = transition // User-selected training rule: TL follows TA.
    }
    if (hasAirportCommunication) {
      const records = await all(
        'SELECT * FROM tbl_airport_communication WHERE airport_identifier=? ORDER BY communication_type,communication_frequency,callsign',
        [airport.icao]
      )
      a.communications = records.flatMap((record) => {
        const type = text(record.communication_type),
          callsign = text(record.callsign)
        if (!['APP', 'RDR', 'TWR', 'GND'].includes(type) || !callsign) return []
        const frequency = number(record.communication_frequency)
        return [
          {
            type,
            callsign,
            frequency: Number.isFinite(frequency) ? frequency : undefined,
          },
        ]
      })
    }
    scenario.airports = [a]
    const msaRows = hasAirportMsa
      ? await all('SELECT * FROM tbl_airport_msa WHERE airport_identifier=?', [
          airport.icao,
        ])
      : []
    const msaAltitudes = msaRows.flatMap((row) =>
      [1, 2, 3, 4, 5].flatMap((sector) => {
        const altitude = number(row[`sector_altitude_${sector}`])
        if (
          altitude === undefined ||
          !Number.isFinite(altitude) ||
          altitude <= 0
        )
          return []
        // DFD v1.15 retains the three-digit ARINC 5.147 encoding (88 = 8800 ft).
        // Accept already-expanded feet as well, as described by the DFD documentation.
        return [altitude < 1000 ? altitude * 100 : altitude]
      })
    )
    if (msaAltitudes.length)
      a.minimumSectorAltitudeFeet = Math.max(...msaAltitudes)
    else
      scenario.diagnostics.push(
        `${airport.icao}: MSA unavailable; arrival releases use published STAR limits`
      )
    const rawRunways = await all(
      'SELECT * FROM tbl_runways WHERE airport_identifier=? ORDER BY runway_identifier',
      [airport.icao]
    )
    const ils = await all(
      'SELECT * FROM tbl_localizers_glideslopes WHERE airport_identifier=?',
      [airport.icao]
    )
    const pathpoints = await all(
      'SELECT * FROM tbl_pathpoints WHERE airport_identifier=?',
      [airport.icao]
    )
    const variation = rawRunways.length
      ? headingDifference(
          Number(rawRunways[0].runway_magnetic_bearing),
          Number(rawRunways[0].runway_true_bearing)
        )
      : 0
    for (const r of rawRunways) {
      const localizer = ils.find(
        (i) =>
          i.runway_identifier === r.runway_identifier &&
          i.llz_identifier === r.llz_identifier
      )
      const runway = Object.assign(new Runway(), {
        icao: airport.icao,
        name: runwayName(r.runway_identifier),
        label1: runwayName(r.runway_identifier),
        coordinate1: coordinate(r.runway_latitude, r.runway_longitude),
        heading: new Bearing(Number(r.runway_true_bearing)),
        strip_length: number(r.runway_length),
        strip_width: number(r.runway_width),
        elevationFeet: number(r.landing_threshold_elevation),
        thresholdCrossingFeet: number(r.threshold_crossing_height),
        glideAngle: localizer ? number(localizer.gs_angle) : undefined,
        ilsFrequency: localizer ? number(localizer.llz_frequency) : undefined,
        localizerCourse: localizer
          ? normalizeHeading(Number(localizer.llz_bearing) + variation)
          : undefined,
      })
      if (!runway.strip_length || !runway.strip_width)
        scenario.diagnostics.push(
          `${runway.name}: source runway dimensions are incomplete`
        )
      scenario.runways.push(runway)
      if (runway.coordinate1) {
        const fix = addFix(
          scenario,
          text(r.runway_identifier),
          runway.coordinate1,
          `tbl_runways|${text(r.id)}`
        )
        fix.isRunway = true
      }
    }
    a.runways = scenario.runways
    for (const r of scenario.runways) {
      const match = r.name?.match(/^(\d{2})([LRCT]?)$/)
      if (!match) continue
      const reciprocal =
        String(((Number(match[1]) + 17) % 36) + 1).padStart(2, '0') +
        { L: 'R', R: 'L', C: 'C', T: 'T', '': '' }[match[2]]
      const opposite = scenario.runways.find((r) => r.name === reciprocal)
      r.coordinate2 = opposite?.coordinate1
      r.label2 = opposite?.name
    }
    const hydrate = async (rows: Row[]) => {
      const references: Record<string, [string, string]> = {
        tbl_terminal_waypoints: ['waypoint_latitude', 'waypoint_longitude'],
        tbl_enroute_waypoints: ['waypoint_latitude', 'waypoint_longitude'],
        tbl_vhfnavaids: ['vor_latitude', 'vor_longitude'],
        tbl_terminal_ndbnavaids: ['ndb_latitude', 'ndb_longitude'],
        tbl_enroute_ndbnavaids: ['ndb_latitude', 'ndb_longitude'],
        tbl_runways: ['runway_latitude', 'runway_longitude'],
        tbl_airports: ['airport_ref_latitude', 'airport_ref_longitude'],
        tbl_localizers_glideslopes: ['llz_latitude', 'llz_longitude'],
        tbl_gls: ['station_latitude', 'station_longitude'],
        tbl_localizer_marker: ['marker_latitude', 'marker_longitude'],
      }
      const pending = new Map<string, Set<string>>()
      for (const row of rows)
        for (const [id, lat, lon] of [
          ['id', 'waypoint_latitude', 'waypoint_longitude'],
          [
            'recommanded_id',
            'recommanded_navaid_latitude',
            'recommanded_navaid_longitude',
          ],
          [
            'center_id',
            'center_waypoint_latitude',
            'center_waypoint_longitude',
          ],
        ]) {
          if (coordinate(row[lat], row[lon]) || !text(row[id])) continue
          const [target, key] = text(row[id]).split('|')
          if (!references[target] || !key)
            throw Error(
              `Invalid typed reference in source/${row.procedure_identifier}`
            )
          if (!pending.has(target)) pending.set(target, new Set())
          pending.get(target)!.add(key)
        }
      const resolved = new Map<string, Coordinate>()
      for (const [target, ids] of pending) {
        const keys = [...ids]
        for (let start = 0; start < keys.length; start += 200) {
          const batch = keys.slice(start, start + 200)
          const found = await all(
            `SELECT * FROM ${target} WHERE id IN (${batch.map(() => '?').join(',')})`,
            batch
          )
          for (const row of found) {
            const c = coordinate(
              row[references[target][0]],
              row[references[target][1]]
            )
            if (c) resolved.set(`${target}|${text(row.id)}`, c)
          }
        }
      }
      for (const row of rows)
        for (const [id, lat, lon] of [
          ['id', 'waypoint_latitude', 'waypoint_longitude'],
          [
            'recommanded_id',
            'recommanded_navaid_latitude',
            'recommanded_navaid_longitude',
          ],
          [
            'center_id',
            'center_waypoint_latitude',
            'center_waypoint_longitude',
          ],
        ]) {
          const c = resolved.get(text(row[id]))
          if (c) {
            row[lat] = c.getLatitude()
            row[lon] = c.getLongitude()
          }
        }
    }
    for (const table of procedureTables) {
      const rows = await all(
        `SELECT * FROM ${table} WHERE airport_identifier=? ORDER BY procedure_identifier,route_type,transition_identifier,seqno`,
        [airport.icao]
      )
      await hydrate(rows)
      scenario.atsRoutes.push(
        ...convertProcedures(rows, table, scenario, variation)
      )
    }
    for (const route of scenario.atsRoutes) {
      const pp = pathpoints.find(
        (p) => p.approach_procedure_ident === route.name
      )
      if (pp && number(pp.glidepath_angle))
        route.glideAngle = number(pp.glidepath_angle)
      for (const step of route.legs)
        if (step.navaidCoordinate && step.navaid_id) {
          const fix = addFix(scenario, step.navaid_id, step.navaidCoordinate)
          fix.isNavaid = true
        }
    }
    // Background is bounded, but every procedure fix has already been retained regardless of distance.
    const near = (lat: number, lon: number) =>
      new LatLon(airport.latitude, airport.longitude).distanceTo(
        new LatLon(lat, lon)
      ) <=
      radius * 1852
    for (const [table, lat, lon, label, freq] of [
      [
        'tbl_enroute_waypoints',
        'waypoint_latitude',
        'waypoint_longitude',
        'waypoint_identifier',
        '',
      ],
      [
        'tbl_terminal_waypoints',
        'waypoint_latitude',
        'waypoint_longitude',
        'waypoint_identifier',
        '',
      ],
      [
        'tbl_vhfnavaids',
        'vor_latitude',
        'vor_longitude',
        'vor_identifier',
        'vor_frequency',
      ],
      [
        'tbl_enroute_ndbnavaids',
        'ndb_latitude',
        'ndb_longitude',
        'ndb_identifier',
        'ndb_frequency',
      ],
      [
        'tbl_terminal_ndbnavaids',
        'ndb_latitude',
        'ndb_longitude',
        'ndb_identifier',
        'ndb_frequency',
      ],
    ]) {
      const rows = await all(
        `SELECT * FROM ${table} WHERE ${lat} BETWEEN ? AND ? AND ABS(((${lon}-?+540) % 360)-180)<=?`,
        [
          scenario.minCoordinates.getLatitude(),
          scenario.maxCoordinates.getLatitude(),
          airport.longitude,
          longitudeSpan,
        ]
      )
      for (const r of rows) {
        const c = coordinate(r[lat], r[lon])
        if (!c || !near(c.getLatitude(), c.getLongitude())) continue
        const w = addFix(scenario, text(r[label]), c, `${table}|${text(r.id)}`)
        w.isWaypoint = !freq
        w.isNavaid = !!freq
        if (freq) {
          w.navaidScope =
            text(r.airport_identifier) || table === 'tbl_terminal_ndbnavaids'
              ? 'terminal'
              : 'enroute'
          w.freq = number(r[freq])
          w.navaidType =
            table === 'tbl_vhfnavaids'
              ? text(r.navaid_class).includes('D')
                ? NavaidType.NAVAID_TYPE_VORDME
                : NavaidType.NAVAID_TYPE_VOR
              : NavaidType.NAVAID_TYPE_NDB
        }
      }
    }
    const holdingRows = await all(
      'SELECT * FROM tbl_holdings WHERE waypoint_latitude BETWEEN ? AND ?',
      [-90, 90]
    )
    const holdsFor = (routes: AtsRoute[], variation: number) =>
      holdingRows.flatMap((r) => {
        const c = coordinate(r.waypoint_latitude, r.waypoint_longitude),
          inbound = number(r.inbound_holding_course),
          altitude = number(r.minimum_altitude),
          legNm = number(r.leg_length),
          legMinutes = number(r.leg_time)
        if (
          !c ||
          inbound === undefined ||
          altitude === undefined ||
          !(Number(legNm) > 0 || Number(legMinutes) > 0)
        )
          return []
        if (
          !routes.some((route) =>
            route.legs.some(
              (s) =>
                s.identifier === text(r.waypoint_identifier) &&
                s.coordinate &&
                new LatLon(c.getLatitude(), c.getLongitude()).distanceTo(
                  new LatLon(
                    s.coordinate.getLatitude(),
                    s.coordinate.getLongitude()
                  )
                ) < 185.2
            )
          )
        )
          return []
        return [
          {
            fix: text(r.waypoint_identifier),
            coordinate: c,
            inbound: normalizeHeading(inbound + variation),
            direction:
              text(r.turn_direction) === 'L' ? ('L' as const) : ('R' as const),
            altitude,
            legNm,
            legMinutes,
            minimumAltitude: altitude,
            maximumAltitude: number(r.maximum_altitude),
            maximumSpeed: number(r.holding_speed),
          },
        ]
      })
    scenario.publishedHolds = holdsFor(scenario.atsRoutes, variation)
    const airways = await all(
      'SELECT * FROM tbl_enroute_airways ORDER BY route_identifier,seqno'
    )
    const network = makeAirwayNetwork()
    for (let i = 1; i < airways.length; i++) {
      const a = airways[i - 1],
        b = airways[i]
      if (a.route_identifier !== b.route_identifier) continue
      const from = coordinate(a.waypoint_latitude, a.waypoint_longitude),
        to = coordinate(b.waypoint_latitude, b.waypoint_longitude)
      if (!from || !to) continue
      const key = (r: Row, c: Coordinate) =>
        airwayPointKey(
          text(r.waypoint_identifier),
          c.getLatitude(),
          c.getLongitude()
        )
      const x = key(a, from),
        y = key(b, to)
      for (const [id, r, c] of [
        [x, a, from],
        [y, b, to],
      ] as const)
        network.points[id] = {
          id,
          name: text(r.waypoint_identifier),
          latitude: c.getLatitude(),
          longitude: c.getLongitude(),
        }
      const edge = {
        airway: text(a.route_identifier),
        minimum: number(a.minimum_altitude1),
        maximum: number(a.maximum_altitude),
        distance: new LatLon(
          from.getLatitude(),
          from.getLongitude()
        ).distanceTo(new LatLon(to.getLatitude(), to.getLongitude())),
      }
      const direction = text(a.direction_restriction)
      if (direction !== 'B') (network.edges[x] ??= []).push({ ...edge, to: y })
      if (direction !== 'F') (network.edges[y] ??= []).push({ ...edge, to: x })
    }
    scenario.airwayNetwork = network
    const centre = new LatLon(airport.latitude, airport.longitude)
    for (let i = 1; i < airways.length; i++) {
      const previous = airways[i - 1],
        r = airways[i]
      if (previous.route_identifier !== r.route_identifier) continue
      const from = coordinate(
          previous.waypoint_latitude,
          previous.waypoint_longitude
        ),
        to = coordinate(r.waypoint_latitude, r.waypoint_longitude)
      if (!from || !to) continue
      const start = new LatLon(from.getLatitude(), from.getLongitude()),
        end = new LatLon(to.getLatitude(), to.getLongitude())
      const along = centre.alongTrackDistanceTo(start, end)
      if (
        !near(start.lat, start.lon) &&
        !near(end.lat, end.lon) &&
        !(
          along >= 0 &&
          along <= start.distanceTo(end) &&
          Math.abs(centre.crossTrackDistanceTo(start, end)) <= radius * 1852
        )
      )
        continue
      const steps = [previous, r].map((p, index) => {
        const c = coordinate(p.waypoint_latitude, p.waypoint_longitude)!
        const w = addFix(scenario, text(p.waypoint_identifier), c)
        w.isAts = true
        return Object.assign(new Step(), {
          type: index ? StepType.TF : StepType.IF,
          identifier: text(p.waypoint_identifier),
          coordinate: c,
        })
      })
      scenario.atsRoutes.push(
        Object.assign(new AtsRoute(), {
          name: text(r.route_identifier),
          name2: `${previous.seqno}-${r.seqno}`,
          flightLevel: ['L', 'H', 'B'].includes(text(previous.flightlevel))
            ? text(previous.flightlevel)
            : 'B',
          type: RouteType.ATS,
          legs: steps,
        })
      )
    }
    const origin = new LatLon(airport.latitude, airport.longitude)
    scenario.remoteAirports = catalogue
      .filter((a) => a.icao !== airport.icao)
      .map((a) => ({
        ...a,
        distance: origin.distanceTo(new LatLon(a.latitude, a.longitude)),
      }))
      .filter((a) => a.distance > 100 * 1852)
      .sort((a, b) => a.distance - b.distance || a.icao.localeCompare(b.icao))
      .slice(0, 128)
      .map((a) => ({
        icao: a.icao,
        latitude: a.latitude,
        longitude: a.longitude,
      }))
    // Terminal dependencies are immutable route inputs, never additional simulated airports.
    for (const remote of scenario.remoteAirports.slice(0, 16)) {
      const terminal = new Scenario()
      terminal.airports = [
        Object.assign(new Airport(), {
          icao: remote.icao,
          coordinate: new Coordinate(remote.latitude, remote.longitude),
        }),
      ]
      const remoteRunways = await all(
        'SELECT * FROM tbl_runways WHERE airport_identifier=?',
        [remote.icao]
      )
      const remoteVariation = remoteRunways.length
        ? headingDifference(
            Number(remoteRunways[0].runway_magnetic_bearing),
            Number(remoteRunways[0].runway_true_bearing)
          )
        : 0
      terminal.runways = remoteRunways.map((r) =>
        Object.assign(new Runway(), {
          icao: remote.icao,
          name: runwayName(r.runway_identifier),
          coordinate1: coordinate(r.runway_latitude, r.runway_longitude),
          elevationFeet: number(r.landing_threshold_elevation),
        })
      )
      for (const table of ['tbl_sids', 'tbl_stars'] as const) {
        const rows = await all(
          `SELECT * FROM ${table} WHERE airport_identifier=? ORDER BY procedure_identifier,route_type,transition_identifier,seqno`,
          [remote.icao]
        )
        await hydrate(rows)
        terminal.atsRoutes.push(
          ...convertProcedures(rows, table, terminal, remoteVariation)
        )
      }
      const routes = terminal.atsRoutes.filter((r) => {
        try {
          prepareProcedure(r, terminal.waypoints)
          return true
        } catch {
          return false
        }
      })
      scenario.publishedHolds.push(...holdsFor(routes, remoteVariation))
      scenario.remoteTerminals[remote.icao] = {
        icao: remote.icao,
        runways: terminal.runways,
        routes,
      }
    }
    for (const route of scenario.atsRoutes.filter(
      (r) => r.type !== RouteType.ATS
    )) {
      try {
        prepareProcedure(route, scenario.waypoints)
      } catch (error) {
        route.issue =
          error instanceof Error ? error.message : 'Invalid source procedure'
        scenario.diagnostics.push(
          `${route.name}/${route.name2}: ${route.issue}`
        )
      }
    }
    validateScenario(scenario)
    return scenario
  }
  const queued = <T>(task: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(Error('Airport database is closed'))
    const next = work.then(task)
    work = next.catch(() => undefined)
    return next
  }
  const queuedLoad = (identifier: string) =>
    queued(async () => {
      await ready()
      await all('BEGIN')
      try {
        const scenario = await load(identifier)
        await all('COMMIT')
        return scenario
      } catch (error) {
        await all('ROLLBACK')
        throw error
      }
    })
  return {
    ready: () => queued(ready),
    loadScenarioByName: queuedLoad,
    loadScenarioByAirportCode: queuedLoad,
    searchAirports: (query, offset = 0) =>
      queued(async () => {
        await ready()
        const q = query.trim().toUpperCase().slice(0, 80)
        const results = catalogue
          .filter(
            (a) =>
              !q ||
              [a.icao, a.iata, a.name.toUpperCase()].some((s) => s.includes(q))
          )
          .sort(
            (a, b) =>
              Number(b.icao === q) - Number(a.icao === q) ||
              Number(b.iata === q) - Number(a.iata === q) ||
              a.icao.localeCompare(b.icao)
          )
        return {
          airports: results.slice(offset, offset + 50),
          total: results.length,
          offset,
          cycle: cycle(),
        }
      }),
    previewAirport: (icao) => queued(() => previewAirport(icao)),
    close: async () => {
      if (closed) return
      closed = true
      await work
      await opening?.catch(() => undefined)
      if (db)
        await new Promise<void>((resolve, reject) =>
          db!.close((error) => (error ? reject(error) : resolve()))
        )
      db = undefined
    },
  }
}
