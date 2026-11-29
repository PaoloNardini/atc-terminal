import {
  project,
  ViewParameters,
  zoomAt,
  waypointCategory,
  waypointNameGroup,
} from './view'

it('retains the geographic projection and handles zero coordinates', () => {
  const view = Object.assign(new ViewParameters(), {
    latitudeCenter: 0,
    longitudeCenter: 0,
  })
  expect(project(0, 0, view)).toEqual({ x: 512, y: 384 })
  expect(project(1, -1, view)).toEqual({ x: -988, y: -1116 })
})
it('keeps the world point under the cursor anchored after panning and bounded zoom', () => {
  for (const factor of [0.9, 1 / 0.9, 0.001, 1000]) {
    const original = { x: -154, y: 87, scale: 1.7 },
      cursor = { x: 916, y: 328 }
    const world = {
      x: (cursor.x - original.x) / original.scale,
      y: (cursor.y - original.y) / original.scale,
    }
    const next = zoomAt(original, cursor.x, cursor.y, factor)
    expect(next.x + world.x * next.scale).toBeCloseTo(cursor.x, 10)
    expect(next.y + world.y * next.scale).toBeCloseTo(cursor.y, 10)
    expect(next.scale).toBeGreaterThanOrEqual(0.2)
    expect(next.scale).toBeLessThanOrEqual(5)
  }
})

it('classifies overlapping waypoint flags consistently with radar symbols', () => {
  expect(waypointCategory({ isNavaid: true, isAts: true, isFix: true })).toBe(
    'navaids'
  )
  expect(waypointCategory({ isNavaid: false, isAts: true, isFix: true })).toBe(
    'atsPoints'
  )
  expect(waypointCategory({ isNavaid: false, isAts: false, isFix: true })).toBe(
    'fixes'
  )
  expect(
    waypointCategory({ isNavaid: false, isAts: false, isFix: false })
  ).toBe('waypoints')
})

it('separates alphabetic and digit-bearing waypoint labels', () => {
  for (const label of ['SOVAN', 'ABCD', 'abc'])
    expect(waypointNameGroup(label)).toBe('waypoints1')
  for (const label of ['RF428', 'D117P', '01ABC', 'ABC1', '12345'])
    expect(waypointNameGroup(label)).toBe('waypoints2')
})
