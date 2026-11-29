import type { Scenario } from './entities/Scenario'
import type { WeatherReport } from '../shared/protocol'

/** Synthetic training weather, fixed for the scenario; never a live aviation report. */
export const generateWeather = (
  scenario: Scenario,
  random: () => number
): WeatherReport[] =>
  scenario.airports.flatMap((airport) => {
    if (!airport.icao) return []
    const windDirection = Math.floor(random() * 36) * 10
    const windSpeed = Math.floor(random() * 26)
    const temperature = 5 + Math.floor(random() * 26)
    const dewpoint = temperature - 2 - Math.floor(random() * 9)
    const qnh = 1000 + Math.floor(random() * 31)
    const visibility =
      random() < 0.8 ? 9999 : 6000 + Math.floor(random() * 4) * 1000
    const metarTemp = (n: number) =>
      `${n < 0 ? 'M' : ''}${String(Math.abs(n)).padStart(2, '0')}`
    const condition = visibility === 9999 ? 'CAVOK' : `${visibility} SCT025`
    return [
      {
        icao: airport.icao,
        windDirection,
        windSpeed,
        temperature,
        dewpoint,
        qnh,
        visibility,
        condition,
        observedSeconds: 0,
        metar: `METAR ${airport.icao} 010000Z ${String(windDirection).padStart(3, '0')}${String(windSpeed).padStart(2, '0')}KT ${condition} ${metarTemp(temperature)}/${metarTemp(dewpoint)} Q${qnh}`,
      },
    ]
  })

/** Prefer headwind; permit at most 15 kt crosswind. Scenery flags are initial hints; wind selection replaces operational status. */
export const selectRunways = (scenario: Scenario, weather: WeatherReport[]) => {
  for (const runway of scenario.runways)
    runway.active = runway.takeoff = runway.landing = false
  for (const report of weather) {
    const candidates = scenario.runways.filter(
      (r) => r.icao === report.icao && r.heading && r.coordinate1
    )
    const wind = (heading: number) => {
      const angle = ((heading - report.windDirection) * Math.PI) / 180
      return {
        head: report.windSpeed * Math.cos(angle),
        cross: Math.abs(report.windSpeed * Math.sin(angle)),
      }
    }
    for (const operation of ['takeoff', 'landing'] as const) {
      const eligible = candidates.filter(
        (r) =>
          wind(r.heading!.degrees!).head >= -0.01 &&
          wind(r.heading!.degrees!).cross <= 15
      )
      eligible.sort(
        (a, b) =>
          wind(b.heading!.degrees!).head - wind(a.heading!.degrees!).head ||
          (a.name ?? '').localeCompare(b.name ?? '')
      )
      if (eligible[0]) {
        eligible[0][operation] = true
        eligible[0].active = true
      }
    }
  }
  for (const runway of scenario.runways)
    runway.status =
      runway.takeoff && runway.landing
        ? 'ARRDEP'
        : runway.takeoff
          ? 'DEPARTURE'
          : runway.landing
            ? 'ARRIVAL'
            : 'CLOSED'
}
