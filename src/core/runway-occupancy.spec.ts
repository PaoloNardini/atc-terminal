import { runwaysConflict } from './runway-occupancy'
import { Runway } from './entities/Runway'
import { Coordinate } from './valueObjects/Coordinate'
it('recognizes reciprocal pavement and intersecting runways while separating parallel pavement', () => {
  const a = Object.assign(new Runway(), {
    icao: 'TEST',
    name: '09',
    label2: '27',
    coordinate1: new Coordinate(0, 0),
    coordinate2: new Coordinate(0, 0.02),
  })
  expect(
    runwaysConflict(
      a,
      Object.assign(new Runway(), { icao: 'TEST', name: '27' })
    )
  ).toBe(true)
  expect(
    runwaysConflict(
      a,
      Object.assign(new Runway(), {
        icao: 'TEST',
        name: '18',
        coordinate1: new Coordinate(-0.01, 0.01),
        coordinate2: new Coordinate(0.01, 0.01),
      })
    )
  ).toBe(true)
  expect(
    runwaysConflict(
      a,
      Object.assign(new Runway(), {
        icao: 'TEST',
        name: '09R',
        coordinate1: new Coordinate(0.01, 0),
        coordinate2: new Coordinate(0.01, 0.02),
      })
    )
  ).toBe(false)
})
