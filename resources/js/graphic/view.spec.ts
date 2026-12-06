import {
  project,
  ViewParameters,
  zoomAt,
  waypointCategory,
  waypointNameGroup,
  fitRoutePreview,
  radarLabelSize,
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

it('fits full preview bounds with padding and overlay space without zooming in', () => {
  const points = [
    { x: -3000, y: -2000 },
    { x: 5000, y: 4000 },
  ]
  const viewport = { width: 600, height: 500 },
    original = { x: 100, y: 80, scale: 1 }
  const fit = fitRoutePreview(points, viewport, original)
  expect(fit.scale).toBeLessThan(original.scale)
  for (const point of points) {
    expect(point.x * fit.scale + fit.x).toBeGreaterThanOrEqual(24 - 1e-9)
    expect(point.x * fit.scale + fit.x).toBeLessThanOrEqual(294 + 1e-9)
    expect(point.y * fit.scale + fit.y).toBeGreaterThanOrEqual(24 - 1e-9)
    expect(point.y * fit.scale + fit.y).toBeLessThanOrEqual(476 + 1e-9)
  }
  expect(fitRoutePreview(points, viewport, fit)).toEqual(fit)
  expect(fitRoutePreview([], viewport, original)).toBe(original)
  expect(
    fitRoutePreview(
      [
        { x: 40, y: 40 },
        { x: 60, y: 60 },
      ],
      viewport,
      original
    )
  ).toBe(original)
})

it('supports three map-label sizes and increases with zoom up to fourteen pixels', () => {
  expect(radarLabelSize('small', 1)).toBe(10)
  expect(radarLabelSize('medium', 1)).toBe(12)
  expect(radarLabelSize('large', 1)).toBe(14)
  expect(radarLabelSize('small', 1.2)).toBe(12)
  expect(radarLabelSize('small', 4)).toBe(14)
  expect(radarLabelSize('medium', 0.2)).toBe(12)
})

it('wraps longitude around a date-line airport and keeps polar projection finite', () => {
  const view = new ViewParameters()
  view.longitudeCenter = 179.9
  const across = project(0, -179.9, view),
    near = project(0, 179.8, view)
  expect(Math.abs(across.x - near.x)).toBeLessThan(500)
  view.latitudeCenter = -89.99
  expect(Number.isFinite(project(-89.9, -179.9, view).x)).toBe(true)
})

import {
  airwayVisible,
  defaultWaypointLayers,
  sameWaypoint,
  procedureCategory,
} from './view'
it('selects low, high and both-level airways independently', () => {
  const layers = defaultWaypointLayers()
  layers.low = false
  expect(airwayVisible('L', layers)).toBe(false)
  expect(airwayVisible('H', layers)).toBe(true)
  expect(airwayVisible('B', layers)).toBe(true)
  layers.high = false
  expect(airwayVisible('B', layers)).toBe(false)
  layers.low = true
  expect(airwayVisible('H', layers)).toBe(false)
  expect(airwayVisible('B', layers)).toBe(true)
})
it('matches procedure membership by identifier and location across the date line', () => {
  const point = { label: 'FIX', latitude: 0, longitude: 180 }
  expect(
    sameWaypoint(point, {
      identifier: 'FIX',
      coordinate: { latitude: 0, longitude: -180 },
    })
  ).toBe(true)
  expect(
    sameWaypoint(point, {
      identifier: 'FIX',
      coordinate: { latitude: 1, longitude: 180 },
    })
  ).toBe(false)
  expect(sameWaypoint(point, { identifier: 'FIX' })).toBe(false)
  expect(procedureCategory('SID')).toBe('sid')
  expect(procedureCategory('STAR')).toBe('star')
  expect(procedureCategory('APPTR')).toBe('approach')
  expect(procedureCategory('FINAL')).toBe('approach')
})
