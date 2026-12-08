import {
  arrivalReleaseAltitude,
  arrivalReleaseBounds,
  assertArrivalReleaseAltitude,
} from './arrival-release'
import { Airport } from './entities/Airport'
import { Step } from './entities/AtsRoute'
import { Coordinate } from './valueObjects/Coordinate'
import { LatLon } from '../helpers/latlon'
const fixture = (
  distance = 50,
  constraint = 2,
  altitude = 5000,
  second?: number,
  msa?: number
) => {
  const airport = Object.assign(new Airport(), {
    coordinate: new Coordinate(0, 0),
    minimumSectorAltitudeFeet: msa,
  })
  const point = new LatLon(0, 0).destinationPoint(distance * 1852, 0)
  const step = Object.assign(new Step(), {
    coordinate: new Coordinate(point.lat, point.lon),
    altitude_constraint: constraint,
    altitude_1: altitude,
    altitude_2: second,
  })
  return { airport, step }
}
it.each([
  [20, 6000],
  [50, 15000],
  [80, 24000],
])(
  'scales the arrival release level with distance (%s NM)',
  (distance, expected) => {
    const { airport, step } = fixture(distance)
    expect(arrivalReleaseAltitude(airport, step).altitude).toBe(expected)
  }
)
it.each([
  [18000, 8800, 18000],
  [5000, 19000, 19000],
  [21000, 25000, 25000],
])(
  'never releases below the STAR minimum %s or MSA %s',
  (minimum, msa, expected) => {
    const { airport, step } = fixture(50, 2, minimum, undefined, msa)
    expect(arrivalReleaseAltitude(airport, step).altitude).toBe(expected)
  }
)
it.each([
  [1, 12000, undefined, 12000],
  [3, 13000, undefined, 13000],
  [4, 17000, 13000, 15000],
  [1, 5500, undefined, 5500],
  [4, 14025, 14150, 14100],
])(
  'respects exact, maximum and window constraints (%s)',
  (kind, a, b, expected) => {
    const { airport, step } = fixture(50, kind, a, b)
    expect(arrivalReleaseAltitude(airport, step).altitude).toBe(expected)
  }
)
it('rejects a published maximum below MSA and impossible whole-FL windows', () => {
  for (const { airport, step } of [
    fixture(50, 3, 18000, undefined, 19000),
    fixture(50, 4, 14120, 14150),
  ])
    expect(() => arrivalReleaseAltitude(airport, step)).toThrow(
      'STAR fix limits or airport MSA'
    )
})
it('allows missing MSA while still enforcing published minimum altitude without a 500-foot tolerance', () => {
  const { airport, step } = fixture(50, 2, 12000)
  expect(arrivalReleaseAltitude(airport, step).altitude).toBe(15000)
  const bounds = arrivalReleaseBounds(airport, step)
  expect(() => assertArrivalReleaseAltitude(11999, bounds)).toThrow(
    'release level'
  )
  expect(() => assertArrivalReleaseAltitude(12000, bounds)).not.toThrow()
})
