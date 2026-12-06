import type { WaypointSnapshot } from '../../../src/shared/protocol'
/** Browser view state only. These values never change the server simulation. */
export class ViewParameters {
  latitudeCenter = 0
  longitudeCenter = 0
  screenCenterX = 512
  screenCenterY = 384
  currentScale = 1
}
export const project = (
  latitude: number,
  longitude: number,
  view: ViewParameters
) => ({
  x:
    view.screenCenterX +
    (((longitude - view.longitudeCenter + 540) % 360) - 180) *
      Math.max(0.01, Math.cos((view.latitudeCenter * Math.PI) / 180)) *
      1500,
  y: view.screenCenterY - (latitude - view.latitudeCenter) * 1500,
})
export const zoomAt = (
  view: { x: number; y: number; scale: number },
  x: number,
  y: number,
  factor: number
) => {
  const scale = Math.max(0.2, Math.min(5, view.scale * factor))
  return {
    x: x - ((x - view.x) * scale) / view.scale,
    y: y - ((y - view.y) * scale) / view.scale,
    scale,
  }
}
export const color = {
  fix: 0x00ff00,
  fixText: 0xaaaaff,
  runway: 0x50ff50,
  inactive: 0xff5050,
  landing: 0x5050ff,
  takeoff: 0xffff50,
  plane: 0x00ff00,
  text: 0xffffff,
  connector: 0xaaaaff,
}

export type RadarSettings = {
  waypointLayers?: WaypointLayers
  labelSize?: 'small' | 'medium' | 'large'
  zoom: number
  centerX: number
  centerY: number
  navaids?: boolean
  fixes?: boolean
  atsPoints?: boolean
  waypoints?: boolean // Legacy generic-waypoint preference
  waypoints1?: boolean
  waypoints2?: boolean
  runways?: boolean
  centerlines?: boolean
  pointLabels?: boolean
  grid?: boolean
  navigation: boolean
  labels: boolean
  trails: boolean
  filter: string
}
export const defaultRadarSettings = (): RadarSettings => ({
  labelSize: 'small',
  zoom: 1,
  centerX: 512,
  centerY: 384,
  navaids: true,
  fixes: true,
  atsPoints: true,
  waypoints1: true,
  waypoints2: true,
  runways: true,
  centerlines: true,
  pointLabels: true,
  grid: false,
  navigation: true,
  labels: true,
  trails: true,
  filter: '',
})

export const mapLayerControls = [
  ['navaids', 'Navaids'],
  ['fixes', 'Procedure fixes'],
  ['atsPoints', 'ATS points'],
  ['waypoints1', 'Waypoints-1'],
  ['waypoints2', 'Waypoints-2'],
  ['runways', 'Runways'],
  ['centerlines', 'Centerlines'],
  ['pointLabels', 'Point labels'],
  ['grid', 'Grid'],
] as const
// Match the renderer's symbol priority for points carrying more than one flag.
export const waypointCategory = (
  point: Pick<WaypointSnapshot, 'isNavaid' | 'isAts' | 'isFix'>
) =>
  point.isNavaid
    ? 'navaids'
    : point.isAts
      ? 'atsPoints'
      : point.isFix
        ? 'fixes'
        : 'waypoints'

/** Use the displayed identifier, never coordinate-qualified internal dictionary keys. */
export const waypointNameGroup = (label: string) =>
  /[0-9]/.test(label) ? 'waypoints2' : 'waypoints1'

/** Temporary fit only: never zoom in; reserve room below the route for its details overlay. */
export const fitRoutePreview = (
  points: { x: number; y: number }[],
  viewport: { width: number; height: number },
  current: { x: number; y: number; scale: number }
) => {
  if (!points.length) return current
  const padding = Math.min(24, viewport.width / 8, viewport.height / 8)
  const width = Math.max(
    1,
    viewport.width - padding * 2 - Math.min(320, viewport.width * 0.45) - 12
  )
  const height = Math.max(1, viewport.height - padding * 2)
  if (
    points.every(
      (p) =>
        p.x * current.scale + current.x >= padding &&
        p.x * current.scale + current.x <= padding + width &&
        p.y * current.scale + current.y >= padding &&
        p.y * current.scale + current.y <= padding + height
    )
  )
    return current
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys)
  const scale = Math.min(
    current.scale,
    width / Math.max(1, maxX - minX),
    height / Math.max(1, maxY - minY)
  )
  return {
    scale,
    x: padding + width / 2 - ((minX + maxX) / 2) * scale,
    y: padding + height / 2 - ((minY + maxY) / 2) * scale,
  }
}

export const radarLabelSize = (
  size: 'small' | 'medium' | 'large',
  zoom: number
) =>
  Math.min(14, { small: 10, medium: 12, large: 14 }[size] * Math.max(1, zoom))

export type AirportLayers = {
  enabled: boolean
  sid: boolean
  star: boolean
  approach: boolean
  centerlines: boolean
  runways: boolean
}
export type WaypointLayers = {
  enroute: boolean
  terminal: boolean
  low: boolean
  high: boolean
  airports: Record<string, AirportLayers>
}
export const defaultAirportLayers = (): AirportLayers => ({
  enabled: true,
  sid: true,
  star: true,
  approach: true,
  centerlines: true,
  runways: true,
})
export const defaultWaypointLayers = (): WaypointLayers => ({
  enroute: true,
  terminal: true,
  low: true,
  high: true,
  airports: {},
})
export const airwayVisible = (
  level: 'L' | 'H' | 'B' | undefined,
  layers: WaypointLayers
) => (level !== 'H' && layers.low) || (level !== 'L' && layers.high)
export const procedureCategory = (type?: string) =>
  type === 'SID' ? 'sid' : type === 'STAR' ? 'star' : 'approach'
export const sameWaypoint = (
  point: Pick<WaypointSnapshot, 'label' | 'latitude' | 'longitude'>,
  leg: {
    identifier: string
    coordinate?: { latitude: number; longitude: number }
  }
) =>
  !!leg.coordinate &&
  point.label === leg.identifier &&
  Math.abs(point.latitude - leg.coordinate.latitude) < 0.0001 &&
  Math.abs(((point.longitude - leg.coordinate.longitude + 540) % 360) - 180) <
    0.0001
