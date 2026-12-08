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
const alphabet = [
  'Alpha',
  'Bravo',
  'Charlie',
  'Delta',
  'Echo',
  'Foxtrot',
  'Golf',
  'Hotel',
  'India',
  'Juliett',
  'Kilo',
  'Lima',
  'Mike',
  'November',
  'Oscar',
  'Papa',
  'Quebec',
  'Romeo',
  'Sierra',
  'Tango',
  'Uniform',
  'Victor',
  'Whiskey',
  'X-ray',
  'Yankee',
  'Zulu',
]
const radioAbbreviations = new Set([
  'ATC',
  'ILS',
  'VOR',
  'NDB',
  'MAP',
  'SID',
  'IFR',
  'UTC',
  'DME',
  'RNP',
])
const identifierSpeech = (identifier: string) =>
  [...identifier]
    .map((character) =>
      /\d/.test(character)
        ? digits[Number(character)]
        : alphabet[character.charCodeAt(0) - 65]
    )
    .join(' ')
export const digitSpeech = (value: string) =>
  [...value]
    .map((character) =>
      /\d/.test(character) ? digits[Number(character)] : character
    )
    .join(' ')
const feetSpeech = (value: number): string => {
  const small = [
    ...digits,
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
  ]
  if (value < 20) return small[value]
  if (value < 100)
    return (
      [
        '',
        '',
        'twenty',
        'thirty',
        'forty',
        'fifty',
        'sixty',
        'seventy',
        'eighty',
        'ninety',
      ][Math.floor(value / 10)] + (value % 10 ? ` ${small[value % 10]}` : '')
    )
  const divisor = value < 1000 ? 100 : 1000
  return `${feetSpeech(Math.floor(value / divisor))} ${divisor === 100 ? 'hundred' : 'thousand'}${value % divisor ? ` ${feetSpeech(value % divisor)}` : ''}`
}
/** Plain provider-independent speech text. Display keeps compact, recognizable identifiers. */
export const radioSpeech = (
  text: string,
  callsign?: string,
  waypoints?: Readonly<Record<string, { isNavaid?: boolean }>>
) => {
  text = text.replace(
    /\b(\d{1,5})\s+feet\b/gi,
    (_all, value: string) => `${feetSpeech(Number(value))} feet`
  )
  let speech = text.replace(/\bFL(?=\s+\d)/g, 'flight level')
  speech = speech.replace(
    /\brunway (\d{2})([LCR])?\b/gi,
    (_all, number: string, suffix: string) =>
      `runway ${digitSpeech(number)}${suffix ? ` ${{ L: 'left', C: 'center', R: 'right' }[suffix.toUpperCase()]}` : ''}`
  )
  speech = speech.replace(/\b[A-Z0-9]*[A-Z][A-Z0-9]*\b/g, (identifier) => {
    if (identifier === callsign) return identifier
    const navaid = waypoints?.[identifier]?.isNavaid
    if (!navaid && radioAbbreviations.has(identifier)) return identifier
    if (navaid || /^[A-Z]{3}$/.test(identifier) || /\d/.test(identifier))
      return identifierSpeech(identifier)
    // Lowercase prevents speech providers treating five-letter fixes as acronyms.
    return /^[A-Z]{5}$/.test(identifier) ? identifier.toLowerCase() : identifier
  })
  if (callsign) {
    const escaped = callsign.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    speech = speech.replace(
      new RegExp(`\\b${escaped}\\b`, 'g'),
      digitSpeech(callsign)
    )
  }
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
        case 'maintain':
          return 'Ok Maintain'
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
