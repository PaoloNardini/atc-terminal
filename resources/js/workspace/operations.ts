import type { DisplayState } from '../../../src/shared/display-state'
import type { ScheduledFlight } from '../../../src/shared/protocol'
const node = (tag: string, className: string, text = '') => {
  const n = document.createElement(tag)
  n.className = className
  n.textContent = text
  return n
}
export const flightTime = (seconds: number) => {
  const minutes = Math.floor(Math.max(0, seconds) / 60)
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}
const countdown = (seconds: number) =>
  `${seconds < 0 ? '+' : '−'}${Math.floor(Math.abs(seconds) / 60)}:${String(Math.floor(Math.abs(seconds) % 60)).padStart(2, '0')}`
export const flightTiming = (flight: ScheduledFlight, now: number) =>
  `${flight.direction === 'arrival' ? 'ETA' : 'ETD'} ${flightTime(flight.estimatedSeconds)} ${countdown(flight.estimatedSeconds - now)} · ${flight.delaySeconds >= 0 ? '+' : '−'}${Math.abs(flight.delaySeconds)}s variation`

export const renderOperations = (
  host: Element,
  type: string,
  state: DisplayState,
  filter: string
) => {
  const fragment = document.createDocumentFragment()
  const query = filter.toUpperCase().trim()
  if (type === 'schedule') {
    fragment.append(
      node(
        'p',
        'operations-note',
        `Simulation time ${flightTime(state.time.elapsedSeconds)} · ${state.traffic.running ? `Complexity ${state.traffic.complexity}/5 · rolling 60 minutes` : 'Load a scenario, select complexity, then Start/Reset simulation.'}`
      )
    )
    for (const issue of state.traffic.issues)
      fragment.append(node('p', 'operations-warning', issue))
    const columns = node('div', 'schedule-columns')
    for (const direction of ['departure', 'arrival'] as const) {
      const section = node('section', 'schedule-column')
      section.append(
        node('h3', '', direction === 'departure' ? 'Departures' : 'Arrivals')
      )
      const flights = state.traffic.flights
        .filter(
          (f) =>
            f.direction === direction &&
            `${f.airport} ${f.departure} ${f.destination} ${f.callsign}`.includes(
              query
            )
        )
        .sort((a, b) => a.estimatedSeconds - b.estimatedSeconds)
      for (const flight of flights) {
        const row = node('article', `schedule-flight ${flight.status}`)
        row.dataset.flightId = flight.id
        row.append(
          node(
            'div',
            'flight-identity',
            `${flight.callsign}  [${flight.aircraft}]  ${flight.departure} → ${flight.destination}`
          ),
          node(
            'div',
            'flight-times',
            `${flightTiming(flight, state.time.elapsedSeconds)} · scheduled ${flightTime(flight.scheduledSeconds)}`
          ),
          node(
            'div',
            'flight-assignment',
            `${flight.stand} · RWY ${flight.runway} · ${flight.procedure}`
          ),
          node(
            'div',
            'flight-handoff',
            `${flight.status === 'active' ? 'Under ATC control' : flight.status === 'blocked' ? `Blocked: ${flight.issue}` : `Handoff ${flightTime(flight.handoffSeconds)} ${countdown(flight.handoffSeconds - state.time.elapsedSeconds)}`}`
          )
        )
        section.append(row)
      }
      if (!flights.length)
        section.append(node('p', 'empty', 'No scheduled flights.'))
      columns.append(section)
    }
    fragment.append(columns)
  } else if (type === 'metar') {
    fragment.append(
      node(
        'p',
        'operations-note',
        'SIMULATED WEATHER · scenario day 01, 00:00Z · fixed until scenario reload'
      )
    )
    for (const weather of state.scenario?.weather ?? []) {
      if (!weather.icao.includes(query)) continue
      const report = node('article', 'metar-report')
      report.dataset.airport = weather.icao
      report.append(
        node('h3', '', `${weather.icao} · 00:00Z`),
        node(
          'div',
          'wind-heading',
          `${String(weather.windDirection).padStart(3, '0')}° / ${weather.windSpeed} KTS`
        ),
        node(
          'p',
          '',
          `${weather.condition} · ${weather.temperature}/${weather.dewpoint}°C · Q${weather.qnh}`
        ),
        node('p', 'metar-raw', weather.metar)
      )
      const runways = state.scenario!.runways.filter(
        (r) => r.icao === weather.icao && r.active
      )
      report.append(
        node(
          'p',
          'runways-in-use',
          runways.length
            ? `IN USE: ${runways.map((r) => `${r.name} ${[r.takeoff && 'DEP', r.landing && 'ARR'].filter(Boolean).join('/')}`).join(', ')}`
            : 'NO SUITABLE RUNWAY · operations unavailable'
        )
      )
      fragment.append(report)
    }
  } else {
    fragment.append(
      node(
        'p',
        'operations-note',
        'Wind-based selection · crosswind limit 15 kt · scenery flags replaced on load'
      )
    )
    for (const airport of state.scenario?.airports ?? []) {
      if (!airport.icao?.includes(query)) continue
      const section = node('section', 'runway-airport')
      section.append(node('h3', '', `${airport.icao} · ${airport.name ?? ''}`))
      for (const runway of state.scenario!.runways.filter(
        (r) => r.icao === airport.icao
      )) {
        const stateText = [runway.takeoff && 'DEP', runway.landing && 'ARR']
          .filter(Boolean)
          .join(' / ')
        const row = node(
          'div',
          `runway-row ${runway.active ? 'in-use' : 'closed'}`,
          `RWY ${runway.name} · ${Math.round(runway.heading?.degrees ?? 0)}° · ${stateText || (runway.status === 'CLOSED' ? 'CLSD' : 'INACTIVE')}`
        )
        section.append(row)
      }
      fragment.append(section)
    }
  }
  if (!state.scenario?.name && type !== 'schedule')
    fragment.append(
      node(
        'p',
        'empty',
        'Load a scenario to see weather and runway information.'
      )
    )
  host.replaceChildren(fragment)
}
