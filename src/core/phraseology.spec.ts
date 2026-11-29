import { atcRadioMessage, radioSpeech, timeGreeting } from './phraseology'
import { pilotReadback } from './readback'
const result = {
  status: 'success' as const,
  message: 'Applied',
  appliedActions: ['F120'],
}
it('places callsign first for ATC and last for pilot, with provider-independent digit pronunciation', () => {
  const plane = { callsign: 'BAW1250', altitude: 15000 }
  const actions = [{ type: 'altitude' as const, feet: 12000 }]
  expect(atcRadioMessage(plane, actions, result)).toBe(
    'BAW1250, descend to flight level 120.'
  )
  const pilot = pilotReadback(plane, actions, result)
  expect(pilot).toBe('descend to flight level 120, BAW1250.')
  expect(radioSpeech(pilot, plane.callsign)).toBe(
    'descend to flight level one two zero, B A W one two five zero.'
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
