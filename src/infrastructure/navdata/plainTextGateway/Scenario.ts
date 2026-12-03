import { readFile } from 'fs/promises'
import * as path from 'path'
import { Scenario } from '../../../core/entities/Scenario'
import { Airport } from '../../../core/entities/Airport'
import { Runway } from '../../../core/entities/Runway'
import { ScenarioGateway } from '../../../core/gateways/ScenarioGateway'
import { validateScenario } from '../../../core/scenario'
import { coordinates, rows } from './parse'
import { parseAirport } from './AirportLoader'
import { parseNavaids, parseWaypoints } from './NavaidsLoader'
import { parseAtsRoutes } from './AtsRoutesLoader'
import { parseProcedures } from './ProceduresLoader'

export const parseScenery = (text: string, name: string): Scenario => {
  let scenario: Scenario | undefined
  for (const w of rows(text)) {
    if (w[0] === 'SCENERY') {
      if (scenario) break
      if (w[1].toUpperCase() !== name.toUpperCase()) continue
      scenario = Object.assign(new Scenario(), {
        name: w[1],
        minCoordinates: coordinates(w[2], w[3]),
        maxCoordinates: coordinates(w[4], w[5]),
      })
      scenario.latitudeCenter =
        (scenario.minCoordinates!.getLatitude() +
          scenario.maxCoordinates!.getLatitude()) /
        2
      scenario.longitudeCenter =
        (scenario.minCoordinates!.getLongitude() +
          scenario.maxCoordinates!.getLongitude()) /
        2
    } else if (scenario && w[0] === 'AIRP')
      scenario.airports.push(Object.assign(new Airport(), { icao: w[1] }))
    else if (scenario && w[0] === 'RWY')
      scenario.runways.push(
        Object.assign(new Runway(), { icao: w[1], name: w[2], status: w[3] })
      )
    else if (scenario) throw new Error('Malformed scenery row')
  }
  if (!scenario) throw new Error(`Unknown scenario ${name}`)
  if (
    scenario.minCoordinates!.getLatitude() >=
      scenario.maxCoordinates!.getLatitude() ||
    scenario.minCoordinates!.getLongitude() >=
      scenario.maxCoordinates!.getLongitude()
  )
    throw new Error('Scenario bounds must be ordered')
  return scenario
}

/** File work owns only a candidate and never closes over the live simulation. */
export const makeScenarioGateway = (
  root = path.join(__dirname, '../../../../data')
): ScenarioGateway => {
  const load = async (name: string) => {
    const scenario = parseScenery(
      await readFile(path.join(root, 'scenery.txt'), 'utf8'),
      name
    )
    const bounds = {
      minCoordinates: scenario.minCoordinates!,
      maxCoordinates: scenario.maxCoordinates!,
    }
    const read = (file: string) =>
      readFile(path.join(root, '1712', file), 'utf8')
    const statuses = scenario.runways
    if (
      new Set(statuses.map((r) => `${r.icao}/${r.name}`)).size !==
      statuses.length
    )
      throw new Error('Duplicate scenery runway status')
    const airportText = await read('Airports.txt')
    scenario.remoteAirports = rows(airportText)
      .filter(
        (r) => r[0] === 'A' && !scenario.airports.some((a) => a.icao === r[1])
      )
      .slice(0, 128)
      .map((r) => ({
        icao: r[1],
        latitude: Number(r[3]),
        longitude: Number(r[4]),
      }))
    scenario.airports = scenario.airports.map((a) =>
      parseAirport(airportText, a.icao!)
    )
    scenario.runways = scenario.airports.flatMap((a) => a.runways ?? [])
    for (const status of statuses) {
      const runway = scenario.runways.find(
        (r) => r.icao === status.icao && r.name === status.name
      )
      if (
        !runway ||
        !['ARRIVAL', 'DEPARTURE', 'ARRDEP', 'CLOSED'].includes(
          status.status ?? ''
        )
      )
        throw new Error(`Invalid runway status ${status.icao}/${status.name}`)
      runway.status = status.status
      // Source flags are validated here; installation selects operational use from generated wind.
    }
    scenario.waypoints = parseWaypoints(await read('Waypoints.txt'), bounds)
    parseNavaids(await read('Navaids.txt'), bounds, scenario.waypoints)
    scenario.atsRoutes = parseAtsRoutes(
      await read('ATS.txt'),
      bounds,
      scenario.waypoints
    )
    for (const airport of scenario.airports) {
      if (!/^[A-Z0-9]{4}$/.test(airport.icao!))
        throw new Error('Invalid airport identifier')
      scenario.atsRoutes.push(
        ...parseProcedures(
          await read(`PROC/${airport.icao}.txt`),
          airport.icao!,
          airport.runways!,
          scenario.waypoints
        )
      )
    }
    validateScenario(scenario)
    return scenario
  }
  return {
    loadScenarioByName: load,
    loadScenarioByAirportCode: async (icao) => {
      const scenery = rows(
        await readFile(path.join(root, 'scenery.txt'), 'utf8')
      )
      let name = ''
      for (const w of scenery) {
        if (w[0] === 'SCENERY') name = w[1]
        if (w[0] === 'AIRP' && w[1] === icao) return load(name)
      }
      throw new Error(`No scenario for airport ${icao}`)
    },
  }
}
