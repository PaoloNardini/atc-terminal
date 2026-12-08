import {
  altitudeCommand,
  altitudeDigitsToFeet,
  formatRadioAltitudeUnits,
  radioAltitude,
} from './altitude-units'
import { radioSpeech } from '../core/phraseology'
import { utcClock } from './utc-clock'
const airport = { transitionAltitudeFeet: 6000 }
it('uses the same inclusive transition cutoff for climbing and descending radio', () => {
  expect(radioAltitude(6000, airport)).toBe('6000 feet')
  expect(radioAltitude(6100, airport)).toBe('flight level 61')
  expect(altitudeCommand(3000, airport)).toBe('FL3000')
  expect(altitudeCommand(12000, airport)).toBe('F120')
  expect(altitudeDigitsToFeet('FL', '3000')).toBe(3000)
  expect(altitudeDigitsToFeet('FL', '30')).toBe(3000)
  expect(
    formatRadioAltitudeUnits('Descending to FL 30, leaving now 60', airport)
  ).toBe('Descending to 3000 feet, leaving now 6000 feet')
  expect(
    formatRadioAltitudeUnits(
      'Descending to 3000 feet, leaving now 6000 feet',
      airport
    )
  ).toBe('Descending to 3000 feet, leaving now 6000 feet')
})
it('speaks feet as whole altitudes and flight levels as digits', () => {
  expect(radioSpeech('Descend to 3050 feet, FL 120')).toBe(
    'Descend to three thousand fifty feet, flight level one two zero'
  )
  expect(radioSpeech('6000 feet')).toBe('six thousand feet')
})
it('formats the shared UTC clock across midnight', () => {
  expect(utcClock('2026-12-09T00:00:01.000Z')).toBe('00:00:01 (UTC)')
  expect(utcClock('invalid')).toBe('--:--:-- (UTC)')
})
