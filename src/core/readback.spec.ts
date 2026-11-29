import { pilotReadback } from './readback'
it('reads back the applied clearance without claiming maneuver completion', () => {
  const text = pilotReadback(
    { callsign: 'TST1', runway: '09', altitude: 12000 },
    [
      { type: 'heading', heading: 270, direction: 'L' },
      { type: 'speed', knots: 240 },
      { type: 'altitude', feet: 10000 },
      { type: 'direct', waypoint: 'FIX' },
    ],
    {
      status: 'success',
      message: 'Applied',
      appliedActions: ['H270', 'S240', 'F100', 'TO FIX'],
    }
  )
  expect(text).toBe(
    'TST1, turn left heading 270; maintain 240 knots; descend to flight level 100; direct FIX.'
  )
})
it('acknowledges partial actions and refuses unsuccessful instructions', () => {
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 10000 },
      [{ type: 'speed', knots: 240 }],
      {
        status: 'partial',
        message: 'Waypoint missing',
        appliedActions: ['S240'],
      }
    )
  ).toContain(
    'maintain 240 knots; unable to comply with remaining instructions: Waypoint missing'
  )
  expect(
    pilotReadback({ callsign: 'TST1', altitude: 0 }, [], {
      status: 'error',
      message: 'Departure runway closed',
      appliedActions: [],
    })
  ).toBe('TST1, unable: Departure runway closed. Request revised instructions.')
})
