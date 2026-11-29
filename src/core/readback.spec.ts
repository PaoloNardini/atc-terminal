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
it('acknowledges only applied partial actions and stays silent for invalid instructions', () => {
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
  ).toBe('TST1, maintain 240 knots.')
  expect(
    pilotReadback({ callsign: 'TST1', altitude: 0 }, [], {
      status: 'error',
      message: 'Departure runway closed',
      appliedActions: [],
    })
  ).toBe('')
})

it('reads back release, handoff, squawk, IDENT and CAI acknowledgments', () => {
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 12000 },
      [
        { type: 'release' },
        { type: 'squawk', code: '0042' },
        { type: 'identify' },
        { type: 'continue' },
        { type: 'handoff', station: 'TWR' },
      ],
      {
        status: 'success',
        message: 'Applied',
        appliedActions: ['REL', 'SQ 0042', 'ID', 'CAI', 'CH TWR'],
      }
    )
  ).toBe(
    'TST1, on your frequency, ready for instructions; squawk 0042; ident; continuing as instructed; contact tower.'
  )
})
