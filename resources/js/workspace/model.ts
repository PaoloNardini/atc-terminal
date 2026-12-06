import { mapLayerControls, type RadarSettings } from '../graphic/view'
import {
  AIRCRAFT_TYPES,
  type AircraftType,
} from '../../../src/core/aircraft-types'
export const panelTypes = [
  'radar',
  'strips',
  'communications',
  'controls',
  'schedule',
  'metar',
  'runways',
] as const
export type PanelType = (typeof panelTypes)[number]
export type PanelSettings = {
  draft: string
  filter: string
  sort: 'callsign' | 'altitude'
  stripView?: 'all' | 'arrival' | 'departure'
  selectedPlaneId?: string
  complexity?: number
  aircraftType?: 'AUTO' | AircraftType
  radar?: RadarSettings
}
export type Panel = {
  id: string
  type: PanelType
  title: string
  location: string
  hidden: boolean
  settings: PanelSettings
}
export type Layout = {
  version: 1
  epoch: number
  revision: number
  panels: Panel[]
  docks: Record<string, unknown>
}
export const titles: Record<PanelType, string> = {
  radar: 'Radar',
  strips: 'Flight strips',
  communications: 'Communications',
  controls: 'Simulation controls',
  schedule: 'Schedule',
  metar: 'METAR',
  runways: 'Runways',
}
export const settings = (): PanelSettings => ({
  draft: '',
  filter: '',
  sort: 'callsign',
  stripView: 'all',
})
export const defaultLayout = (): Layout => ({
  version: 1,
  epoch: 0,
  revision: 0,
  panels: panelTypes.map((type) => ({
    id: `${type}-main`,
    type,
    title: titles[type],
    location: 'main',
    hidden: ['schedule', 'metar', 'runways'].includes(type),
    settings: settings(),
  })),
  docks: {},
})
export const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
export const readSettings = (value: unknown): PanelSettings => {
  if (
    !object(value) ||
    typeof value.draft !== 'string' ||
    value.draft.length > 512 ||
    typeof value.filter !== 'string' ||
    value.filter.length > 128 ||
    !['callsign', 'altitude'].includes(String(value.sort))
  )
    throw Error('Invalid panel settings')
  const result: PanelSettings = {
    draft: value.draft,
    filter: value.filter,
    sort: value.sort as PanelSettings['sort'],
  }
  if (
    value.stripView !== undefined &&
    !['all', 'arrival', 'departure'].includes(String(value.stripView))
  )
    throw Error('Invalid strip view')
  result.stripView = (value.stripView ?? 'all') as
    | 'all'
    | 'arrival'
    | 'departure'
  if (value.complexity !== undefined) {
    if (
      !Number.isInteger(value.complexity) ||
      Number(value.complexity) < 1 ||
      Number(value.complexity) > 5
    )
      throw Error('Invalid complexity')
    result.complexity = Number(value.complexity)
  }
  if (value.aircraftType !== undefined) {
    if (
      value.aircraftType !== 'AUTO' &&
      !AIRCRAFT_TYPES.includes(value.aircraftType as AircraftType)
    )
      throw Error('Invalid aircraft type')
    result.aircraftType = value.aircraftType as PanelSettings['aircraftType']
  }
  if (value.selectedPlaneId !== undefined) {
    if (
      typeof value.selectedPlaneId !== 'string' ||
      value.selectedPlaneId.length > 128
    )
      throw Error('Invalid selection')
    result.selectedPlaneId = value.selectedPlaneId
  }
  if (value.radar !== undefined) {
    const r = value.radar
    if (
      !object(r) ||
      ![r.zoom, r.centerX, r.centerY].every(
        (n) => typeof n === 'number' && Number.isFinite(n)
      ) ||
      Math.abs(Number(r.centerX)) > 1e7 ||
      Math.abs(Number(r.centerY)) > 1e7 ||
      Number(r.zoom) < 0.2 ||
      Number(r.zoom) > 5 ||
      typeof r.navigation !== 'boolean' ||
      typeof r.labels !== 'boolean' ||
      typeof r.trails !== 'boolean' ||
      typeof r.filter !== 'string' ||
      r.filter.length > 128
    )
      throw Error('Invalid radar settings')
    for (const [key] of mapLayerControls)
      if (r[key] !== undefined && typeof r[key] !== 'boolean')
        throw Error('Invalid radar layer setting')
    if (
      r.labelSize !== undefined &&
      !['small', 'medium', 'large'].includes(String(r.labelSize))
    )
      throw Error('Invalid radar label size')
    result.radar = {
      labelSize: (r.labelSize ?? 'small') as 'small' | 'medium' | 'large',
      zoom: Number(r.zoom),
      centerX: Number(r.centerX),
      centerY: Number(r.centerY),
      navigation: r.navigation,
      labels: r.labels,
      trails: r.trails,
      filter: r.filter,
    }
    if (r.waypointLayers !== undefined) {
      const layers = r.waypointLayers
      if (
        !object(layers) ||
        !['enroute', 'terminal', 'low', 'high'].every(
          (key) => typeof layers[key] === 'boolean'
        ) ||
        !object(layers.airports)
      )
        throw Error('Invalid waypoint layers')
      const airports: NonNullable<RadarSettings['waypointLayers']>['airports'] =
        {}
      for (const [icao, settings] of Object.entries(layers.airports)) {
        if (
          !/^[A-Z0-9]{1,10}$/.test(icao) ||
          !object(settings) ||
          ![
            'enabled',
            'sid',
            'star',
            'approach',
            'centerlines',
            'runways',
          ].every((key) => typeof settings[key] === 'boolean')
        )
          throw Error('Invalid airport layers')
        airports[icao] = {
          enabled: settings.enabled as boolean,
          sid: settings.sid as boolean,
          star: settings.star as boolean,
          approach: settings.approach as boolean,
          centerlines: settings.centerlines as boolean,
          runways: settings.runways as boolean,
        }
      }
      result.radar.waypointLayers = {
        enroute: layers.enroute as boolean,
        terminal: layers.terminal as boolean,
        low: layers.low as boolean,
        high: layers.high as boolean,
        airports,
      }
    }
    for (const [key] of mapLayerControls)
      result.radar[key] =
        r[key] === undefined
          ? key === 'waypoints1' || key === 'waypoints2'
            ? r.waypoints !== false
            : key !== 'grid'
          : Boolean(r[key])
  }
  return result
}
export const readLayout = (value: unknown): Layout => {
  if (
    !object(value) ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.epoch) ||
    Number(value.epoch) < 0 ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    !Array.isArray(value.panels) ||
    value.panels.length > 24 ||
    !object(value.docks)
  )
    throw Error('Invalid saved layout')
  const panels = value.panels.map((p: unknown): Panel => {
    if (
      !object(p) ||
      !identifier(p.id) ||
      !panelTypes.includes(p.type as PanelType) ||
      typeof p.title !== 'string' ||
      p.title.length > 80 ||
      !identifier(p.location) ||
      typeof p.hidden !== 'boolean'
    )
      throw Error('Invalid panel')
    return {
      id: p.id,
      type: p.type as PanelType,
      title: p.title,
      location: p.location,
      hidden: p.hidden,
      settings: readSettings(p.settings),
    }
  })
  if (new Set(panels.map((p) => p.id)).size !== panels.length)
    throw Error('Duplicate panels')
  const docks: Record<string, unknown> = {}
  for (const [key, dock] of Object.entries(value.docks)) {
    if (
      !identifier(key) ||
      !object(dock) ||
      JSON.stringify(dock).length > 250000
    )
      throw Error('Invalid dock structure')
    docks[key] = dock
  }
  return {
    version: 1,
    epoch: Number(value.epoch),
    revision: Number(value.revision),
    panels,
    docks,
  }
}
export type Action =
  | { type: 'add'; panel: Panel }
  | { type: 'settings'; id: string; settings: PanelSettings }
  | { type: 'move'; id: string; location: string }
  | { type: 'hide'; id: string; hidden: boolean }
  | { type: 'dock'; location: string; dock: unknown }
  | { type: 'restore'; layout: Layout }
  | { type: 'reset' }
export const reduceLayout = (layout: Layout, action: Action): Layout => {
  const next = readLayout(JSON.parse(JSON.stringify(layout)))
  if (action.type === 'restore')
    return {
      ...readLayout(action.layout),
      epoch: layout.epoch + 1,
      revision: layout.revision + 1,
    }
  if (action.type === 'reset')
    return {
      ...defaultLayout(),
      epoch: layout.epoch + 1,
      revision: layout.revision + 1,
    }
  if (action.type === 'add') {
    if (
      next.panels.length >= 24 ||
      next.panels.some((p) => p.id === action.panel.id)
    )
      throw Error('Panel limit or duplicate panel')
    next.panels.push(action.panel)
  } else if (action.type === 'dock') {
    if (!identifier(action.location)) throw Error('Invalid window')
    next.docks[action.location] = action.dock
  } else {
    const p = next.panels.find((p) => p.id === action.id)
    if (!p) throw Error('Unknown panel')
    if (action.type === 'settings') p.settings = readSettings(action.settings)
    else if (action.type === 'move') {
      if (!identifier(action.location)) throw Error('Invalid window')
      p.location = action.location
      p.hidden = false
    } else p.hidden = action.hidden
  }
  for (const key of Object.keys(next.docks))
    if (key !== 'main' && !next.panels.some((p) => p.location === key))
      delete next.docks[key]
  next.revision++
  return readLayout(next)
}
