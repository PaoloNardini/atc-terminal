import type { AircraftAction } from './commands'
import type { CommandResult } from '../shared/protocol'
import { instructionPhrases } from './readback'
const digits = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
]
export const digitSpeech = (value: string) =>
  [...value]
    .map((character) =>
      /\d/.test(character) ? digits[Number(character)] : character
    )
    .join(' ')
/** Plain provider-independent speech text. Display keeps compact, recognizable identifiers. */
export const radioSpeech = (text: string, callsign?: string) => {
  let speech = text
  if (callsign) {
    const escaped = callsign.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    speech = speech.replace(
      new RegExp(`\\b${escaped}\\b`, 'g'),
      digitSpeech(callsign)
    )
  }
  speech = speech.replace(
    /\brunway (\d{2})([LCR])?\b/gi,
    (_all, number: string, suffix: string) =>
      `runway ${digitSpeech(number)}${suffix ? ` ${{ L: 'left', C: 'center', R: 'right' }[suffix.toUpperCase()]}` : ''}`
  )
  return speech.replace(/\b\d+\b/g, digitSpeech)
}
export const atcRadioMessage = (
  plane: Parameters<typeof instructionPhrases>[0],
  actions: AircraftAction[],
  result: CommandResult
) => {
  const phrases = instructionPhrases(plane, actions, result).map(
    (phrase, index) => {
      switch (actions[index].type) {
        case 'release':
          return 'radar contact'
        case 'identify':
          return 'squawk ident'
        case 'continue':
          return 'continue as instructed'
        case 'goaround':
          return 'go around, follow the published missed approach'
        default:
          return phrase
      }
    }
  )
  return phrases.length ? `${plane.callsign}, ${phrases.join('; ')}.` : ''
}
export const timeGreeting = (utcMillis: number) => {
  const hour = new Date(utcMillis).getUTCHours()
  return hour >= 5 && hour < 12
    ? 'morning'
    : hour >= 12 && hour < 18
      ? 'afternoon'
      : 'evening'
}
