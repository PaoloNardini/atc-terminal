import {
  boxesOverlap,
  clipLine,
  LabelIndex,
  lineIntersectsBox,
  placeLabel,
  type Box,
} from './label-layout'
it('places non-overlapping labels away from route/runway segments and viewport edges', () => {
  const occupied: Box[] = []
  const lines = [
    { from: { x: 0, y: 80 }, to: { x: 400, y: 80 } },
    { from: { x: 200, y: 0 }, to: { x: 200, y: 300 } },
  ]
  const labels = []
  for (let i = 0; i < 30; i++) {
    const box = placeLabel(
      { x: 100 + i * 5, y: 90 },
      { width: 60, height: 15 },
      { width: 400, height: 300 },
      occupied,
      lines,
      i < 3
    )
    if (box) labels.push(box)
  }
  expect(labels.length).toBeGreaterThan(3)
  for (const [index, box] of labels.entries()) {
    expect(lines.some((line) => lineIntersectsBox(line, box))).toBe(false)
    expect(
      labels.slice(index + 1).some((other) => boxesOverlap(box, other))
    ).toBe(false)
    expect(box.x).toBeGreaterThanOrEqual(4)
    expect(box.y + box.height).toBeLessThanOrEqual(296)
  }
  expect(
    placeLabel(
      { x: -100, y: -100 },
      { width: 60, height: 15 },
      { width: 400, height: 300 },
      occupied,
      lines
    )
  ).toBeUndefined()
})
it('detects crossing, enclosed, parallel and degenerate line/rectangle intersections', () => {
  const box = { x: 10, y: 10, width: 20, height: 20 }
  expect(
    lineIntersectsBox({ from: { x: 0, y: 20 }, to: { x: 40, y: 20 } }, box)
  ).toBe(true)
  expect(
    lineIntersectsBox({ from: { x: 15, y: 15 }, to: { x: 15, y: 15 } }, box)
  ).toBe(true)
  expect(
    lineIntersectsBox({ from: { x: 0, y: 0 }, to: { x: 40, y: 0 } }, box)
  ).toBe(false)
})

it('indexes marker obstacles and keeps text off waypoint symbols', () => {
  const index = new LabelIndex([{ x: 90, y: 90, width: 20, height: 20 }])
  expect(index.overlaps({ x: 100, y: 100, width: 5, height: 5 })).toBe(true)
  expect(index.overlaps({ x: 120, y: 120, width: 5, height: 5 })).toBe(false)
  const box = placeLabel(
    { x: 100, y: 100 },
    { width: 60, height: 15 },
    { width: 400, height: 300 },
    index,
    []
  )
  expect(box).toBeDefined()
  expect(boxesOverlap(box!, { x: 90, y: 90, width: 20, height: 20 })).toBe(
    false
  )
})

it('clips long crossing legs and rejects offscreen legs', () => {
  const viewport = { x: 0, y: 0, width: 1000, height: 800 }
  expect(
    clipLine(
      { from: { x: -100000, y: 400 }, to: { x: 100000, y: 400 } },
      viewport
    )
  ).toEqual({ low: 0.5, high: 0.505 })
  expect(
    clipLine({ from: { x: -100, y: -100 }, to: { x: 1100, y: -100 } }, viewport)
  ).toBeUndefined()
  expect(
    clipLine({ from: { x: 100, y: 100 }, to: { x: 200, y: 200 } }, viewport)
  ).toEqual({ low: 0, high: 1 })
})
