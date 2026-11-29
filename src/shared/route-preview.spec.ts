import {
  procedureSegments,
  resolveRoutePreview,
  routeConstraintText,
} from './route-preview'
import { Simulation } from '../core/Simulation'
import { Coordinate } from '../core/valueObjects/Coordinate'
import { AtsRoute, Step, StepType } from '../core/entities/AtsRoute'

it('breaks at vectors, altitude legs and missing geometry rather than inventing connecting segments', () => {
  const a = { latitude: 0, longitude: 0 },
    b = { latitude: 1, longitude: 1 }
  expect(
    procedureSegments([
      { type: 'IF', coordinate: a },
      { type: 'TF', coordinate: b },
      { type: 'VM' },
      { type: 'DF', coordinate: a },
      { type: 'TF' },
    ])
  ).toEqual([[a, b], [a]])
})
it('projects active clearance geometry and drops old procedure previews after a vector amendment or reset', () => {
  const simulation = new Simulation()
  try {
    const plane = simulation.createPlane()
    const route = Object.assign(new AtsRoute(), {
      name: 'TEST',
      legs: [
        Object.assign(new Step(), {
          type: StepType.IF,
          identifier: 'A',
          coordinate: new Coordinate(0, 0),
        }),
        Object.assign(new Step(), {
          type: StepType.TF,
          identifier: 'B',
          coordinate: new Coordinate(1, 1),
        }),
      ],
    })
    plane.followProcedure(route)
    const snapshot = simulation.snapshot()
    expect(
      resolveRoutePreview(
        { planeId: plane.id },
        new Map(snapshot.planes.map((p) => [p.id, p])),
        [],
        snapshot.scenario
      )?.segments
    ).toHaveLength(1)
    const preview = resolveRoutePreview(
      { planeId: plane.id },
      new Map(snapshot.planes.map((p) => [p.id, p])),
      [],
      snapshot.scenario
    )
    expect(preview?.routeName).toBe('TEST')
    expect(preview?.legs.map((leg) => leg.identifier)).toEqual(['A', 'B'])
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'heading', heading: 180 },
    })
    expect(simulation.snapshot().planes[0].navigation?.previewSegments).toEqual(
      []
    )
    simulation.reset()
    expect(
      resolveRoutePreview({ planeId: plane.id }, new Map(), [], null)
    ).toBeUndefined()
  } finally {
    simulation.dispose()
  }
})

it('describes real route constraints without exposing unused zero placeholders', () => {
  expect(routeConstraintText('speed', 0, 0, 0)).toBeUndefined()
  expect(routeConstraintText('altitude', 2, 5000, 0)).toBe(
    'altitude at or above 5000 ft'
  )
  expect(routeConstraintText('speed', 3, 250)).toBe('speed at or below 250 kt')
  expect(routeConstraintText('altitude', 4, 3000, 5000)).toBe(
    'altitude between 3000 and 5000 ft'
  )
})
