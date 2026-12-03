import { atcRadioMessage, radioSpeech, timeGreeting } from './phraseology'
import { pilotReadback } from './readback'
const result = {
  status: 'success' as const,
  message: 'Applied',
  appliedActions: ['F120'],
}
it('uses ROGER for acknowledgment without a pilot readback and transmits MAINTAIN as Ok Maintain', () => {
  const plane = { callsign: 'TST1', altitude: 7500 }
  expect(atcRadioMessage(plane, [{ type: 'roger' }], result)).toBe(
    'TST1, ROGER.'
  )
  expect(pilotReadback(plane, [{ type: 'roger' }], result)).toBe('')
  expect(atcRadioMessage(plane, [{ type: 'maintain' }], result)).toBe(
    'TST1, Ok Maintain.'
  )
  expect(pilotReadback(plane, [{ type: 'maintain' }], result)).toBe(
    'maintaining as instructed, TST1.'
  )
  expect(
    pilotReadback(
      plane,
      [{ type: 'roger' }, { type: 'altitude', feet: 9000 }],
      result
    )
  ).toBe('Climbing to FL 90, leaving now 75, TST1.')
})
it.each([
  ['GINAR', 'ginar'],
  ['GONGA', 'gonga'],
  ['AKUTO', 'akuto'],
  ['VP280', 'Victor Papa two eight zero'],
  ['RD145', 'Romeo Delta one four five'],
  ['FX47', 'Foxtrot X-ray four seven'],
  ['28VP0', 'two eight Victor Papa zero'],
  ['OST', 'Oscar Sierra Tango'],
])(
  'pronounces fix %s correctly without changing the displayed identifier',
  (fix, expected) => {
    expect(radioSpeech(`direct ${fix}, PLANE123.`, 'PLANE123')).toBe(
      `direct ${expected}, P L A N E one two three.`
    )
  }
)
it('spells known navaids even with five-letter names and preserves radio abbreviations', () => {
  expect(
    radioSpeech('ILS approach via TANGO and OST, contact ATC.', undefined, {
      TANGO: { isNavaid: true },
    })
  ).toBe(
    'ILS approach via Tango Alpha November Golf Oscar and Oscar Sierra Tango, contact ATC.'
  )
})
it('keeps callsigns distinct from navaid spelling and preserves runway suffixes', () => {
  expect(
    radioSpeech('BAW1250, direct OST, runway 05L.', 'BAW1250', {
      B: { isNavaid: true },
    })
  ).toBe(
    'B A W one two five zero, direct Oscar Sierra Tango, runway zero five left.'
  )
})
it('places callsign first for ATC and last for pilot, with provider-independent digit pronunciation', () => {
  const plane = { callsign: 'BAW1250', altitude: 15000 }
  const actions = [{ type: 'altitude' as const, feet: 12000 }]
  expect(atcRadioMessage(plane, actions, result)).toBe(
    'BAW1250, descend to flight level 120.'
  )
  const pilot = pilotReadback(plane, actions, result)
  expect(pilot).toBe('Descending to FL 120, leaving now 150, BAW1250.')
  expect(radioSpeech(pilot, plane.callsign)).toBe(
    'Descending to flight level one two zero, leaving now one five zero, B A W one two five zero.'
  )
  const lower = pilotReadback(plane, [{ type: 'altitude', feet: 9000 }], result)
  expect(radioSpeech(lower, plane.callsign)).toContain(
    'flight level nine zero,'
  )
  expect(
    radioSpeech('BAW1250, cleared for takeoff runway 05L.', plane.callsign)
  ).toBe('B A W one two five zero, cleared for takeoff runway zero five left.')
})
it('uses UTC greetings and keeps invalid instructions silent', () => {
  expect(
    [6, 14, 20].map((hour) => timeGreeting(Date.UTC(2026, 10, 29, hour)))
  ).toEqual(['morning', 'afternoon', 'evening'])
  expect(
    atcRadioMessage({ callsign: 'TST1', altitude: 0 }, [], {
      status: 'error',
      message: 'Invalid',
      appliedActions: [],
    })
  ).toBe('')
  expect(
    pilotReadback(
      {
        callsign: 'TST1',
        altitude: 0,
        station: 'ROME control',
        greeting: 'afternoon',
      },
      [{ type: 'release' }],
      result
    )
  ).toBe('ROME control, with you, good afternoon, TST1.')
})
it('reads back only the requested direct and level instructions', () => {
  const plane = { callsign: 'PLANE0', altitude: 12000 }
  const actions = [
    { type: 'direct' as const, waypoint: 'GONGA' },
    { type: 'altitude' as const, feet: 9000 },
  ]
  expect(atcRadioMessage(plane, actions, result)).toBe(
    'PLANE0, direct GONGA; descend to flight level 90.'
  )
  expect(pilotReadback(plane, actions, result)).toBe(
    'direct GONGA; Descending to FL 90, leaving now 120, PLANE0.'
  )
})
it('rounds numeric radio values and preserves explicitly requested holding instructions', () => {
  expect(
    atcRadioMessage(
      { callsign: 'PLANE0', altitude: 12000 },
      [
        { type: 'heading', heading: 359.8 },
        { type: 'speed', knots: 180.6 },
        { type: 'altitude', feet: 9055 },
        {
          type: 'radial',
          waypoint: 'FIX',
          radial: 48.11099999999999,
          inbound: true,
        },
        { type: 'hold', waypoint: 'FIX', radial: 48.11099999999999 },
      ],
      result
    )
  ).toBe(
    'PLANE0, heading 000; maintain 181 knots; descend to flight level 91; intercept radial 048 to FIX; hold at FIX, inbound radial 048.'
  )
})
