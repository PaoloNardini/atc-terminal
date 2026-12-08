import { pilotReadback } from './readback'
it('retains the combined level readback when an approach turn also needs confirmation', () => {
  expect(
    pilotReadback(
      {
        callsign: 'PLANE123',
        altitude: 17000,
        turnQuestion: 'Confirm turning left inbound to GONGA',
      },
      [
        { type: 'approach', runway: '09' },
        { type: 'altitude', feet: 12000 },
      ],
      {
        status: 'success',
        message: 'Applied',
        appliedActions: ['C 09', 'FL120'],
      }
    )
  ).toBe(
    'Confirm turning left inbound to GONGA?; Descending to FL 120, leaving now 170, PLANE123.'
  )
})
it.each([
  [17000, 12000, false, 'Descending to FL 120, leaving now 170'],
  [12000, 17000, false, 'Climbing to FL 170, leaving now 120'],
  [17000, 17000, false, 'maintain flight level 170'],
  [0, 12000, true, 'climb to flight level 120'],
] as const)(
  'combines an airborne level change from %s to %s with its leaving report',
  (altitude, feet, grounded, expected) => {
    expect(
      pilotReadback(
        { callsign: 'PLANE123', altitude, grounded },
        [{ type: 'altitude', feet }],
        { status: 'success', message: 'Applied', appliedActions: ['FL'] }
      )
    ).toBe(`${expected}, PLANE123.`)
  }
)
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
    'turn left heading 270; maintain 240 knots; Descending to FL 100, leaving now 120; direct FIX, TST1.'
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
  ).toBe('maintain 240 knots, TST1.')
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
    'on your frequency, ready for instructions; squawk 0042; ident; continuing as instructed; contact tower, TST1.'
  )
})

it('refuses a high approach with the procedure name instead of reading back a clearance', () => {
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 15000, descentRecovery: 'I16RY' },
      [{ type: 'approach', runway: '16R', procedure: 'I16RY' }],
      {
        status: 'success',
        message: 'Pending',
        appliedActions: ['C 16R APP I16RY'],
      }
    )
  ).toBe(
    'TST1 UNABLE TO I16RY HIGH ON PROFILE, request holding to lose altitude or make some 360 turns.'
  )
})
it('reads back the authorized level and full-circle completion before resuming the route', () => {
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 15000 },
      [{ type: 'descentTurns', feet: 5000 }],
      {
        status: 'success',
        message: 'Applied',
        appliedActions: ['CLEARED TO 360 UNTIL REACHING FL 050'],
      }
    )
  ).toContain('right-hand 360 turns until reaching flight level 50')
})

it('uses feet for target and leaving reports at or below TA in both directions', () => {
  const result = {
    status: 'success' as const,
    message: 'Applied',
    appliedActions: ['altitude'],
  }
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 6000, transitionAltitudeFeet: 6000 },
      [{ type: 'altitude', feet: 3000 }],
      result
    )
  ).toBe('Descending to 3000 feet, leaving now 6000 feet, TST1.')
  expect(
    pilotReadback(
      { callsign: 'TST1', altitude: 3000, transitionAltitudeFeet: 6000 },
      [{ type: 'altitude', feet: 7000 }],
      result
    )
  ).toBe('Climbing to FL 70, leaving now 3000 feet, TST1.')
})
