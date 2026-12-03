import {
  airwayRoute,
  makeAirwayNetwork,
  resolveFlightPlan,
} from './flight-plan'
import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import { Coordinate } from './valueObjects/Coordinate'
it('resolves continuous published directed connections without inventing reverse or coordinate-only joins', () => {
  const network = makeAirwayNetwork()
  network.points = {
    a: { id: 'a', name: 'A', latitude: 0, longitude: 179.9 },
    b: { id: 'b', name: 'B', latitude: 0, longitude: -179.9 },
    c: { id: 'c', name: 'C', latitude: 0, longitude: -179.8 },
  }
  network.edges = {
    a: [{ to: 'b', airway: 'W1', distance: 22000, minimum: 5000 }],
    b: [{ to: 'c', airway: 'W2', distance: 11000, minimum: 6000 }],
  }
  const a = Object.assign(new Step(), {
      identifier: 'A',
      type: StepType.TF,
      coordinate: new Coordinate(0, 179.9),
    }),
    c = Object.assign(new Step(), {
      identifier: 'C',
      type: StepType.IF,
      coordinate: new Coordinate(0, -179.8),
    })
  expect(airwayRoute(network, a, c)?.legs.map((s) => s.identifier)).toEqual([
    'A',
    'B',
    'C',
  ])
  expect(airwayRoute(network, c, a)).toBeUndefined()
  expect(
    airwayRoute(
      network,
      Object.assign(new Step(), a, { identifier: 'UNRELATED' }),
      c
    )
  ).toBeUndefined()
  const sid = Object.assign(new AtsRoute(), { type: RouteType.SID, legs: [a] }),
    star = Object.assign(new AtsRoute(), { type: RouteType.STAR, legs: [c] })
  expect(
    resolveFlightPlan(
      'ORIG',
      'DEST',
      sid,
      { icao: 'DEST', runways: [], routes: [star] },
      network
    )
  ).toMatchObject({ rules: 'IFR', complete: true })
  expect(
    resolveFlightPlan('ORIG', 'DEST', sid, undefined, network)
  ).toMatchObject({ complete: false, issue: expect.any(String) })
})
