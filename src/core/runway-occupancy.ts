import type { Runway } from './entities/Runway'
import type { Plane } from './entities/Plane'
import { LatLon } from '../helpers/latlon'
/** Physical shared/intersecting pavement only; this does not implement wake or separation minima. */
export const runwaysConflict = (
  a: Runway | undefined,
  b: Runway | undefined
): boolean => {
  if (!a || !b || a.icao !== b.icao) return false
  if (a.name === b.name || a.label2 === b.name || b.label2 === a.name)
    return true
  const end = (r: Runway) =>
    r.coordinate2
      ? new LatLon(r.coordinate2.getLatitude(), r.coordinate2.getLongitude())
      : r.coordinate1 && r.heading?.degrees !== undefined && r.strip_length
        ? new LatLon(
            r.coordinate1.getLatitude(),
            r.coordinate1.getLongitude()
          ).destinationPoint(r.strip_length * 0.3048, r.heading.degrees)
        : undefined
  const ae = end(a),
    be = end(b)
  if (!a.coordinate1 || !b.coordinate1 || !ae || !be) return false
  const origin = new LatLon(
    a.coordinate1.getLatitude(),
    a.coordinate1.getLongitude()
  )
  const xy = (lat: number, lon: number) => {
    const p = new LatLon(lat, lon),
      d = origin.distanceTo(p),
      angle = (origin.bearingTo(p) * Math.PI) / 180
    return { x: d * Math.sin(angle), y: d * Math.cos(angle) }
  }
  const x = { x: 0, y: 0 },
    y = xy(ae.lat, ae.lon),
    z = xy(b.coordinate1.getLatitude(), b.coordinate1.getLongitude()),
    w = xy(be.lat, be.lon)
  const cross = (a: typeof x, b: typeof x, c: typeof x) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  const bounds = (a: number, b: number, c: number, d: number) =>
    Math.max(Math.min(a, b), Math.min(c, d)) <=
    Math.min(Math.max(a, b), Math.max(c, d)) + 0.01
  return (
    bounds(x.x, y.x, z.x, w.x) &&
    bounds(x.y, y.y, z.y, w.y) &&
    cross(x, y, z) * cross(x, y, w) <= 0 &&
    cross(z, w, x) * cross(z, w, y) <= 0
  )
}
export const runwayOccupied = (plane: Plane, others: readonly Plane[]) =>
  others.some(
    (p) =>
      p.id !== plane.id &&
      runwaysConflict(plane.runway, p.runway) &&
      (p.motion.landingStage === 'flare' ||
        ['LinedUp', 'Take-Off-Run', 'Landing'].includes(p.motion.PHASE))
  )

/** Arrival separation before authorizing runway entry. Holding points are off pavement. */
export const arrivalWithinFiveMiles = (
  plane: Plane,
  others: readonly Plane[]
) =>
  others.some(
    (p) =>
      p.id !== plane.id &&
      !p.motion.GROUND &&
      (p.operations.clearance.permissions.landing || !!p.navigation.approach) &&
      p.navigation.approach?.phase !== 'missed' &&
      runwaysConflict(plane.runway, p.runway) &&
      p.runway?.coordinate1 &&
      new LatLon(p.latitude, p.longitude).distanceTo(
        new LatLon(
          p.runway.coordinate1.getLatitude(),
          p.runway.coordinate1.getLongitude()
        )
      ) <=
        5 * 1852 + 0.01
  )
