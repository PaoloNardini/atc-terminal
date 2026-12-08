import type { Airport } from './entities/Airport'
import type { Step } from './entities/AtsRoute'
import { LatLon } from '../helpers/latlon'

/** Published bounds are hard limits; airport MSA uses the highest sector as a conservative planning floor. */
export const arrivalReleaseBounds = (
  airport: Airport | undefined,
  step: Step | undefined,
  elevation = 0
) => {
  let minimum = Math.max(0, elevation, airport?.minimumSectorAltitudeFeet ?? 0)
  let maximum = Infinity
  const a = step?.altitude_1,
    b = step?.altitude_2
  if (a !== undefined) {
    switch (step?.altitude_constraint) {
      case 1:
        minimum = Math.max(minimum, a)
        maximum = a
        break
      case 2:
        minimum = Math.max(minimum, a)
        break
      case 3:
        maximum = a
        break
      case 4:
        minimum = Math.max(minimum, Math.min(a, b ?? a))
        maximum = Math.max(a, b ?? a)
        break
    }
  }
  return { minimum, maximum }
}

export const assertArrivalReleaseAltitude = (
  altitude: number,
  bounds: ReturnType<typeof arrivalReleaseBounds>
) => {
  if (
    !Number.isFinite(altitude) ||
    altitude < bounds.minimum ||
    altitude > bounds.maximum
  )
    throw Error(
      'Arrival release level conflicts with the published STAR fix limits or airport MSA'
    )
}

/** Training arrival profile: roughly FL150 at 50 NM, subject to all published bounds. */
export const arrivalReleaseAltitude = (
  airport: Airport | undefined,
  step: Step | undefined,
  elevation = 0
) => {
  const bounds = arrivalReleaseBounds(airport, step, elevation)
  const distance =
    airport?.coordinate && step?.coordinate
      ? new LatLon(
          airport.coordinate.getLatitude(),
          airport.coordinate.getLongitude()
        ).distanceTo(
          new LatLon(
            step.coordinate.getLatitude(),
            step.coordinate.getLongitude()
          )
        ) / 1852
      : 0
  const preferred = Math.max(
    5000,
    Math.min(30000, Math.round((distance * 300) / 1000) * 1000)
  )
  // Use whole flight levels without rounding below a minimum or above a maximum.
  const low = Math.ceil(bounds.minimum / 100) * 100,
    high = Math.floor(bounds.maximum / 100) * 100
  const altitude = Math.min(
    high,
    Math.ceil(Math.max(low, preferred) / 1000) * 1000
  )
  assertArrivalReleaseAltitude(altitude, bounds)
  return { altitude, ...bounds, distanceNm: distance }
}
