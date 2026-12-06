import type { Canvas } from '../graphic/canvas'
import {
  defaultAirportLayers,
  defaultWaypointLayers,
  type RadarSettings,
} from '../graphic/view'

export const waypointControls = (
  getCanvas: () => Canvas | undefined,
  initial: RadarSettings
) => {
  const root = document.createElement('details')
  root.className = 'waypoint-dropdown'
  const summary = document.createElement('summary')
  summary.textContent = 'Waypoint'
  const panel = document.createElement('div')
  panel.className = 'waypoint-options'
  root.append(summary, panel)
  const layers = structuredClone(
    initial.waypointLayers ?? defaultWaypointLayers()
  )
  const save = () =>
    getCanvas()?.setFilters({ waypointLayers: structuredClone(layers) })
  const check = (
    host: HTMLElement,
    title: string,
    value: boolean,
    change: (value: boolean) => void
  ) => {
    const label = document.createElement('label'),
      input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = value
    input.addEventListener('change', () => {
      change(input.checked)
      save()
    })
    label.append(input, document.createTextNode(title))
    host.append(label)
    return input
  }
  const group = (title: string) => {
    const field = document.createElement('fieldset'),
      legend = document.createElement('legend')
    legend.textContent = title
    field.append(legend)
    panel.append(field)
    return field
  }
  const navaids = group('Navaids')
  check(
    navaids,
    'Enroute navaids',
    layers.enroute,
    (value) => (layers.enroute = value)
  )
  check(
    navaids,
    'Terminal navaids',
    layers.terminal,
    (value) => (layers.terminal = value)
  )
  const ats = group('ATS Routes and waypoints')
  check(ats, 'Low level routes', layers.low, (value) => (layers.low = value))
  check(ats, 'High level routes', layers.high, (value) => (layers.high = value))
  const airports = group('Airports procedures waypoints')
  let signature = ''
  const refresh = () => {
    const visible = getCanvas()?.getVisibleAirports() ?? []
    const next = JSON.stringify(visible)
    if (signature === next) return
    signature = next
    for (const child of [...airports.children])
      if (child.tagName !== 'LEGEND') child.remove()
    if (!visible.length) {
      const empty = document.createElement('p')
      empty.textContent = 'No airports in viewport'
      airports.append(empty)
    }
    for (const airport of visible) {
      if (!airport.icao) continue
      const settings = (layers.airports[airport.icao] ??=
        defaultAirportLayers())
      const section = document.createElement('div')
      const options = document.createElement('fieldset')
      options.disabled = !settings.enabled
      check(
        section,
        `${airport.icao}${airport.name ? ` — ${airport.name}` : ''}`,
        settings.enabled,
        (value) => {
          settings.enabled = value
          options.disabled = !value
        }
      )
      for (const [key, title] of [
        ['sid', 'SID Waypoints'],
        ['star', 'STAR Waypoints'],
        ['approach', 'Approach Waypoints'],
        ['centerlines', 'Centerlines'],
        ['runways', 'Runways'],
      ] as const)
        check(options, title, settings[key], (value) => (settings[key] = value))
      section.append(options)
      airports.append(section)
    }
  }
  root.addEventListener('toggle', refresh)
  return { root, refresh }
}
