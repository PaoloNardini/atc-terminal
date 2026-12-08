import { altitudeDigitsToFeet } from '../shared/altitude-units'
export type AircraftAction =
  | { type: 'confirm' }
  | { type: 'correction' }
  | { type: 'takeoff' }
  | { type: 'lineup' }
  | { type: 'land' }
  | { type: 'release' }
  | { type: 'handoff'; station: 'TWR' | 'ATC' }
  | { type: 'squawk'; code: string }
  | { type: 'identify' }
  | { type: 'continue' }
  | { type: 'maintain' }
  | { type: 'roger' }
  | {
      type: 'approach'
      runway: string
      procedure?: string
      transition?: string
    }
  | { type: 'goaround' }
  | { type: 'descentTurns'; feet: number }
  | { type: 'heading'; heading: number; direction?: 'L' | 'R' }
  | { type: 'speed'; knots: number }
  | { type: 'altitude'; feet: number }
  | { type: 'direct'; waypoint: string }
  | { type: 'procedure'; name: string; variant?: string }
  | { type: 'radial'; radial: number; inbound: boolean; waypoint: string }
  | { type: 'hold'; waypoint: string; radial: number }
export type AircraftCommand = { planeId: string; action: AircraftAction }
export type ParsedRadio =
  | { type: 'control'; action: string }
  | {
      type: 'aircraft'
      callsign: string
      actions: { text: string; action: AircraftAction }[]
      error?: string
    }

/** Parse the full draft before mutation, retaining valid earlier actions for partial results. */
export const parseRadio = (text: string, prefix = '!'): ParsedRadio => {
  const command = text.trim().toUpperCase().replace(/\s+/g, ' ')
  if (command.startsWith(prefix.toUpperCase()))
    return { type: 'control', action: command.slice(prefix.length) }
  const [callsign, ...words] = command.split(' ')
  let remaining = words.join(' ')
  const actions: { text: string; action: AircraftAction }[] = []
  const number = (value: string, max: number) => {
    const n = Number(value)
    if (!Number.isInteger(n) || n < 0 || n > max)
      throw new Error(`Value must be between 0 and ${max}`)
    return n
  }
  if (!remaining)
    return {
      type: 'aircraft',
      callsign,
      actions,
      error: 'Aircraft instruction is required',
    }
  while (remaining && actions.length < 50) {
    try {
      const match =
        remaining.match(
          /^(CLEARED TO 360 UNTIL REACHING FL)\s+(\d{1,5})(?=\s|$)/
        ) ||
        remaining.match(/^(FL)\s*(\d{4,5})(?=\s|$)/) ||
        remaining.match(
          /^(HDG|SPD|LEFT|RIGHT|H|S|FL|F|L|R)\s*(\d{1,3})(?=\s|$)/
        ) ||
        remaining.match(
          /^(CONFIRM|CORRECTION|TAKEOFF|LINEUP|LAND|REL|ID|CAI|MAINTAIN|ROGER|GA)()(?=\s|$)/
        ) ||
        remaining.match(
          /^(C)\s+(\d{2}[LCRT]?)(?:\s+APP\s+([A-Z][A-Z0-9-]{0,15}))?(?:\s+VIA\s+([A-Z0-9]{1,10}))?(?!\s+(?:APP|VIA)(?:\s|$))(?=\s|$)/
        ) ||
        remaining.match(/^(C)\s+(TO)(?=\s|$)/) ||
        remaining.match(/^(CH)\s+(TWR|ATC)(?=\s|$)/) ||
        remaining.match(/^(SQ)\s+([0-7]{4})(?=\s|$)/) ||
        remaining.match(
          /^(C)\s+(?!\d{2}[LCRT]?(?=\s|$))([A-Z0-9]{1,10})(?=\s|$)/
        ) ||
        remaining.match(
          /^(PROC)\s+([A-Z0-9-]{1,16})(?:\s+VIA\s+([A-Z0-9-]{1,80}))?(?=\s|$)/
        ) ||
        remaining.match(/^(TO)\s*([A-Z0-9]{1,10})(?=\s|$)/) ||
        remaining.match(
          /^(RAD)\s+(\d{1,3})\s+(TO|FROM)\s+([A-Z0-9]{1,10})(?=\s|$)/
        ) ||
        remaining.match(/^(HOLD)\s+([A-Z0-9]{1,10})\s+(\d{1,3})(?=\s|$)/)
      if (!match)
        throw new Error(`Invalid instruction: ${remaining.split(' ')[0]}`)
      const [text, alias, a, b, c] = match
      let action: AircraftAction
      switch (alias) {
        case 'CLEARED TO 360 UNTIL REACHING FL':
          action = {
            type: 'descentTurns',
            feet: number(String(altitudeDigitsToFeet('FL', a)), 99900),
          }
          break
        case 'CONFIRM':
          action = { type: 'confirm' }
          break
        case 'CORRECTION':
          if (!remaining.slice(text.length).trim())
            throw Error('CORRECTION requires a replacement instruction')
          action = { type: 'correction' }
          break
        case 'LINEUP':
          action = { type: 'lineup' }
          break
        case 'LAND':
          action = { type: 'land' }
          break
        case 'REL':
          action = { type: 'release' }
          break
        case 'CH':
          action = { type: 'handoff', station: a as 'TWR' | 'ATC' }
          break
        case 'SQ':
          action = { type: 'squawk', code: a }
          break
        case 'ID':
          action = { type: 'identify' }
          break
        case 'CAI':
          action = { type: 'continue' }
          break
        case 'MAINTAIN':
          action = { type: 'maintain' }
          break
        case 'ROGER':
          action = { type: 'roger' }
          break
        case 'GA':
          action = { type: 'goaround' }
          break
        case 'C':
          action =
            a === 'TO'
              ? { type: 'takeoff' }
              : /^\d{2}[LCRT]?$/.test(a)
                ? {
                    type: 'approach',
                    runway: a,
                    ...(b ? { procedure: b } : {}),
                    ...(c ? { transition: c } : {}),
                  }
                : { type: 'direct', waypoint: a }
          break
        case 'TAKEOFF':
          action = { type: 'takeoff' }
          break
        case 'H':
        case 'HDG':
          action = { type: 'heading', heading: number(a, 360) % 360 }
          break
        case 'L':
        case 'LEFT':
        case 'R':
        case 'RIGHT':
          action = {
            type: 'heading',
            heading: number(a, 360) % 360,
            direction: alias.startsWith('L') ? 'L' : 'R',
          }
          break
        case 'S':
        case 'SPD':
          action = { type: 'speed', knots: number(a, 999) }
          break
        case 'F':
        case 'FL':
          action = {
            type: 'altitude',
            feet: number(String(altitudeDigitsToFeet(alias, a)), 99900),
          }
          break
        case 'TO':
          action = { type: 'direct', waypoint: a }
          break
        case 'PROC':
          action = { type: 'procedure', name: a, ...(b ? { variant: b } : {}) }
          break
        case 'RAD':
          action = {
            type: 'radial',
            radial: number(a, 360) % 360,
            inbound: b === 'TO',
            waypoint: c,
          }
          break
        default:
          action = { type: 'hold', waypoint: a, radial: number(b, 360) % 360 }
      }
      actions.push({ text, action })
      remaining = remaining.slice(text.length).trimStart()
    } catch (error) {
      return {
        type: 'aircraft',
        callsign,
        actions: actions.some((item) => item.action.type === 'correction')
          ? []
          : actions,
        error: error instanceof Error ? error.message : 'Invalid instruction',
      }
    }
  }
  return {
    type: 'aircraft',
    callsign,
    actions,
    error: remaining ? 'Maximum 50 actions per command' : undefined,
  }
}
