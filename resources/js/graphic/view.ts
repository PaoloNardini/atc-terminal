/** Browser view state only. These values never change the server simulation. */
export class ViewParameters {
  latitudeCenter = 41.7
  longitudeCenter = 12.2
  screenCenterX = 512
  screenCenterY = 384
  currentScale = 1
}
export const project = (
  latitude: number,
  longitude: number,
  view: ViewParameters
) => ({
  x: view.screenCenterX + (longitude - view.longitudeCenter) * 1500,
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
  zoom: number
  centerX: number
  centerY: number
  navigation: boolean
  labels: boolean
  trails: boolean
  filter: string
}
export const defaultRadarSettings = (): RadarSettings => ({
  zoom: 1,
  centerX: 512,
  centerY: 384,
  navigation: true,
  labels: true,
  trails: true,
  filter: '',
})
