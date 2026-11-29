import { Coordinate } from '../../../core/valueObjects'
import { Waypoint } from '../../../core/entities/Waypoint'

export type Bounds = { minCoordinates: Coordinate; maxCoordinates: Coordinate }
export const rows = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(',').map((word) => word.trim()))
export const numeric = (value: string | undefined): number => {
  if (
    value === undefined ||
    value.trim() === '' ||
    !Number.isFinite(Number(value))
  )
    throw new Error(`Invalid numeric field: ${value}`)
  return Number(value)
}
export const coordinates = (lat: string, lon: string) =>
  new Coordinate(numeric(lat), numeric(lon))
export const inside = (c: Coordinate, bounds: Bounds) =>
  c.getLatitude() >= bounds.minCoordinates.getLatitude() &&
  c.getLatitude() <= bounds.maxCoordinates.getLatitude() &&
  c.getLongitude() >= bounds.minCoordinates.getLongitude() &&
  c.getLongitude() <= bounds.maxCoordinates.getLongitude()
export const addWaypoint = (
  waypoints: Record<string, Waypoint>,
  name: string,
  c: Coordinate
): Waypoint => {
  if (!/^[A-Z0-9_-]+$/.test(name))
    throw new Error(`Invalid waypoint identifier: ${name}`)
  const matches = (w: Waypoint) =>
    w.label === name &&
    Math.abs(w.latitude - c.getLatitude()) <= 0.05 &&
    Math.abs(w.longitude - c.getLongitude()) <= 0.05
  const first = waypoints[name]
  const existing =
    first && (matches(first) ? first : Object.values(waypoints).find(matches))
  // Generic terminal identifiers can legitimately occur at different airports. Preserve both.
  const key =
    existing?.name ??
    (waypoints[name] ? `${name}@${c.getLatitude()},${c.getLongitude()}` : name)
  const waypoint =
    existing ??
    Object.assign(new Waypoint(), {
      name: key,
      label: name,
      latitude: c.getLatitude(),
      longitude: c.getLongitude(),
    })
  waypoints[key] = waypoint
  return waypoint
}
