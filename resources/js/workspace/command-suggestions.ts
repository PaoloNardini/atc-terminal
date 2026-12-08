import {
  altitudeCommand,
  altitudeDigitsToFeet,
  radioAltitude,
} from '../../../src/shared/altitude-units'
import { parseRadio } from '../../../src/core/commands'
import type {
  PlaneSnapshot,
  ScenarioSnapshot,
} from '../../../src/shared/protocol'
export type Suggestion = {
  planeId: string
  text: string
  label: string
  reason: string
  rank: number
  step: 'action' | 'parameter' | 'ready'
}

/** Explainable ranking, not calibrated probabilities or a safety clearance. Server validation still applies. */
export const commandSuggestions = (
  draft: string,
  planes: Map<string, PlaneSnapshot>,
  scenario: ScenarioSnapshot | null,
  selectedId?: string
): Suggestion[] => {
  const normalized = draft.trimStart().toUpperCase().replace(/\s+/g, ' ')
  if (!normalized || normalized.startsWith('!')) return []
  const [callsign, ...words] = normalized.trim().split(' ')
  const matches = [...planes.values()].filter(
    (plane) => plane.callsign === callsign
  )
  if (matches.length !== 1 || (selectedId && selectedId !== matches[0].id))
    return []
  const plane = matches[0],
    result: Suggestion[] = []
  const airport =
    scenario?.airports.find(
      (a) =>
        a.icao ===
        (plane.schedule?.airport ??
          (plane.schedule?.direction === 'departure'
            ? plane.departure
            : plane.destination))
    ) ?? scenario?.airports[0]
  let prefix = `${callsign} `,
    partial = words.join(' ')
  const parsed = parseRadio(normalized)
  if (
    parsed.type === 'aircraft' &&
    parsed.actions.length &&
    (parsed.error || /\s$/.test(normalized))
  ) {
    const completed = parsed.actions.map((a) => a.text).join(' ')
    prefix += `${completed} `
    partial = partial.slice(completed.length).trimStart()
  }
  const add = (action: string, label: string, reason: string, rank: number) =>
    result.push({
      planeId: plane.id,
      text: prefix + action,
      label,
      reason,
      rank,
      step: 'ready',
    })
  if (plane.control && plane.control !== 'local') {
    if (plane.operations && !plane.operations.handoffOffered) return []
    add(
      'REL',
      'Accept release',
      'Aircraft is on another frequency. Accept its return before issuing instructions.',
      120
    )
    return result.filter((option) =>
      option.text.slice(prefix.length).startsWith(partial)
    )
  }
  add(
    'ROGER',
    'Acknowledge pilot report',
    'Acknowledge a non-request pilot message without changing its clearance.',
    35
  )
  add(
    'ID',
    'Squawk ident',
    'Highlight this aircraft for 18 simulation seconds.',
    30
  )
  if (!plane.navigation?.completed && !plane.navigation?.issue)
    add(
      'CAI',
      'Continue as instructed',
      'Keep the current route and altitude/speed targets.',
      25
    )
  if (plane.navigation?.mode === 'hold')
    add(
      'MAINTAIN',
      'Maintain holding',
      'Continue holding until further instructions.',
      25
    )
  add(
    'CH TWR',
    'Contact tower',
    'Transfer radio control to tower; aircraft keeps its clearance.',
    15
  )
  add(
    'CH ATC',
    'Contact ATC',
    'Transfer radio control to enroute ATC; aircraft keeps its clearance.',
    10
  )
  if (plane.squack)
    add(
      `SQ ${plane.squack}`,
      `Squawk ${plane.squack}`,
      'Current assigned transponder code. Type any four octal digits to change it.',
      20
    )
  const ground = plane.ground === true
  const runway = scenario?.runways.find(
    (r) => r.icao === plane.departure && r.name === plane.runway
  )
  if (ground) {
    if (plane.phase === 'Hold' && runway?.takeoff)
      add(
        'LINEUP',
        `Line up RWY ${plane.runway}`,
        'Authorize runway entry after checking traffic.',
        90
      )
    if (
      ['Hold', 'LinedUp'].includes(plane.phase ?? '') &&
      plane.speed === 0 &&
      runway?.takeoff
    )
      add(
        'TAKEOFF',
        `Take off RWY ${plane.runway}`,
        'Awaiting takeoff at the holding point; DEP is enabled. Review traffic before clearance.',
        100
      )
  } else {
    const recovery = plane.navigation?.descentRecovery
    if (recovery) {
      const level = Math.max(0, Math.floor(recovery.altitude / 100))
      add(
        `CLEARED TO 360 UNTIL REACHING FL ${airport?.transitionAltitudeFeet !== undefined && recovery.altitude <= airport.transitionAltitudeFeet ? String(Math.round(recovery.altitude)).padStart(4, '0') : String(level).padStart(3, '0')}`,
        `360 turns to ${radioAltitude(recovery.altitude, airport, true)}`,
        `High on profile for ${recovery.procedure}; finish the circle, then resume toward ${recovery.fix}.`,
        115
      )
    }
    if (plane.approach && plane.operations?.landingAvailable)
      add(
        'LAND',
        `Land RWY ${plane.runway}`,
        'Separate landing authority; verify final and runway conditions.',
        80
      )
    if (
      plane.approach &&
      plane.approach.phase !== 'missed' &&
      ['localizer', 'final'].includes(plane.approach.phase)
    )
      add(
        'GA',
        'Go around',
        'Fly the remaining final lateral path to MAP, then the assigned published missed approach.',
        110
      )
    for (const approach of scenario?.approaches ?? []) {
      if (!approach.available || approach.airport !== plane.destination)
        continue
      if (
        !scenario?.runways.some(
          (runway) =>
            runway.icao === approach.airport &&
            runway.name === approach.runway &&
            runway.landing
        )
      )
        continue
      add(
        `C ${approach.runway} APP ${approach.name}`,
        `${approach.kind} ${approach.name} RWY ${approach.runway}`,
        'Published final entry; review entry altitude, geometry and traffic. Type VIA TRANSITION to select a published transition.',
        35
      )
      if (partial.includes(' VIA'))
        for (const transition of approach.transitions)
          add(
            `C ${approach.runway} APP ${approach.name} VIA ${transition}`,
            `${transition} transition`,
            'Published executable approach transition.',
            40
          )
    }
    const nav = plane.navigation
    const filed = scenario?.atsRoutes.find(
      (route) =>
        [
          route.icao,
          route.type,
          route.name,
          route.name2,
          route.type_number,
        ].join('/') === plane.schedule?.routeKey
    )
    const legs = nav?.previewLegs?.length
      ? nav.previewLegs
      : (filed?.legs ?? [])
    const remaining = legs.slice(Math.max(0, nav?.legIndex ?? 0))
    const next = remaining[0] ?? legs[legs.length - 1]
    const fix = next?.identifier
    const unambiguous = (name: string) =>
      /^[A-Z0-9]{1,10}$/.test(name) &&
      Object.values(scenario?.waypoints ?? {}).filter(
        (w) => w.label === name || w.name === name
      ).length === 1
    const identifiers = [
      ...new Set(
        (remaining.length ? remaining : legs.slice(-1))
          .filter((leg) => ['IF', 'TF', 'DF', 'CF'].includes(leg.type ?? ''))
          .map((leg) => leg.identifier)
      ),
    ].filter(unambiguous)
    for (const [index, name] of identifiers.entries())
      add(
        `TO ${name}`,
        `${name}`,
        `${nav?.mode === 'procedure' ? 'Remaining cleared' : 'Filed'} route waypoint; direct-to replaces lateral guidance.`,
        Math.max(25, (nav?.completed ? 75 : 40) - index)
      )
    if (fix && unambiguous(fix))
      add(
        `HOLD ${fix} ${Math.round(plane.heading) % 360}`,
        `Hold at ${fix}`,
        nav?.completed
          ? 'Route is complete; an onward holding clearance may be needed.'
          : 'Holding alternative; review traffic and airspace before use.',
        nav?.completed ? 120 : 15
      )
    const altitude = plane.fl_target / 100
    if (Number.isInteger(altitude) && altitude > 0 && altitude <= 999)
      add(
        altitudeCommand(plane.fl_target, airport),
        `${plane.fl_target < plane.fl - 50 ? 'Descend to' : plane.fl_target > plane.fl + 50 ? 'Climb to' : 'Maintain'} ${airport?.transitionAltitudeFeet !== undefined ? radioAltitude(plane.fl_target, airport, true) : `FL ${String(altitude).padStart(3, '0')}`}`,
        `Uses the current ${plane.phase ?? 'aircraft'} altitude target.`,
        Math.abs(plane.fl_target - plane.fl) > 50 ? 85 : 65
      )
    const speed = Math.round(plane.speed_target)
    if (speed > 0 && speed <= 999)
      add(
        `S${speed}`,
        `Maintain ${speed} kt`,
        'Uses the current assigned speed target.',
        Math.abs(plane.speed_target - plane.speed) > 1 ? 80 : 55
      )
    const heading = Math.round(plane.heading_target) % 360
    add(
      `H${heading}`,
      `Fly heading ${String(heading).padStart(3, '0')}`,
      nav?.mode === 'vector'
        ? 'Current vector target.'
        : 'Vectoring replaces procedure guidance.',
      nav?.mode === 'vector' ? 90 : 20
    )
  }
  const arrival =
    ['STAR', 'App', 'Final', 'Landing'].includes(plane.phase ?? '') ||
    plane.schedule?.direction === 'arrival'
  const departure =
    !arrival &&
    (['SID', 'Take-Off', 'Take-Off-Run'].includes(plane.phase ?? '') ||
      plane.schedule?.direction === 'departure')
  if (!ground && /^F(?:L)?\s*\d*$/.test(partial)) {
    const current = plane.fl / 100,
      target = plane.fl_target / 100
    const levels = new Map<number, { reason: string; rank: number }>()
    const level = (value: number, reason: string, rank: number) => {
      if (
        !Number.isInteger(value) ||
        value <= 0 ||
        value > 999 ||
        (arrival && value >= current) ||
        (departure && value <= current)
      )
        return
      if (!levels.has(value)) levels.set(value, { reason, rank })
    }
    level(target, 'Current cleared altitude target.', 110)
    const next =
      plane.navigation?.previewLegs?.[Math.max(0, plane.navigation.legIndex)]
    if (next?.altitude_constraint)
      level(
        (next.altitude_1 ?? -1) / 100,
        'Published route altitude; review feasibility and traffic.',
        100
      )
    const base = Math.floor(current / 10) * 10
    if (arrival) {
      level(
        base - 10,
        'Lower flight level; review terrain, route and traffic.',
        80
      )
      level(
        base - 20,
        'Lower flight level; review terrain, route and traffic.',
        70
      )
    } else if (departure) {
      level(base + 10, 'Higher flight level; review route and traffic.', 80)
      level(base + 20, 'Higher flight level; review route and traffic.', 70)
    } else level(Math.round(current), 'Current flight level.', 90)
    for (const [value, details] of levels)
      if (
        !result.some(
          (item) => item.text === prefix + altitudeCommand(value * 100, airport)
        )
      )
        add(
          altitudeCommand(value * 100, airport),
          airport?.transitionAltitudeFeet !== undefined
            ? radioAltitude(value * 100, airport, true)
            : `FL ${String(value).padStart(3, '0')}`,
          details.reason,
          details.rank
        )
    if (arrival || departure)
      for (let index = result.length - 1; index >= 0; index--) {
        const action = result[index].text.slice(prefix.length)
        const match = action.match(/^(FL|F)(\d+)$/)
        const flightLevel = match
          ? altitudeDigitsToFeet(match[1], match[2]) / 100
          : NaN
        if (
          action.startsWith('F') &&
          (arrival ? flightLevel >= current : flightLevel <= current)
        )
          result.splice(index, 1)
      }
  }
  if (!partial && !ground) {
    const groups = new Map<string, Suggestion>()
    for (const option of result) {
      const action = option.text.slice(prefix.length),
        kind = action.split(' ')[0]
      const stub = /^F(?:L)?\d/.test(kind)
        ? 'F'
        : /^S\d/.test(kind)
          ? 'S'
          : /^H\d/.test(kind)
            ? 'H'
            : kind === 'TO'
              ? 'TO '
              : kind === 'HOLD'
                ? `HOLD ${action.split(' ')[1]} `
                : action
      const label =
        stub === 'F'
          ? arrival
            ? airport?.transitionAltitudeFeet !== undefined
              ? 'Descend to altitude'
              : 'Descend to FL'
            : departure
              ? airport?.transitionAltitudeFeet !== undefined
                ? 'Climb to altitude'
                : 'Climb to FL'
              : 'Set flight level'
          : stub === 'S'
            ? 'Set speed'
            : stub === 'H'
              ? 'Fly heading'
              : stub === 'TO '
                ? 'Go direct to'
                : option.label
      const rank =
        stub === 'F' && arrival && !plane.navigation?.completed
          ? Math.max(100, option.rank)
          : option.rank
      if (!groups.has(stub) || groups.get(stub)!.rank < rank)
        groups.set(stub, {
          ...option,
          text: prefix + stub,
          label,
          rank,
          step: stub === action ? option.step : 'action',
          reason:
            option.reason +
            (stub === action ? '' : ' Choose the parameter next.'),
        })
    }
    return [...groups.values()]
      .sort((a, b) => b.rank - a.rank || a.text.localeCompare(b.text))
      .slice(0, 8)
  }
  return result
    .filter((option) =>
      option.text
        .slice(prefix.length)
        .startsWith(partial.replace(/^(F|S|H)\s+/, '$1'))
    )
    .map(
      (option): Suggestion => ({
        ...option,
        step: ground ? 'ready' : 'parameter',
      })
    )
    .sort((a, b) => b.rank - a.rank || a.text.localeCompare(b.text))
    .slice(0, 8)
}

/** An unfinished direct-to/holding waypoint parameter may be supplied from the radar. */
export const requestedWaypoint = (
  draft: string,
  planes: Map<string, PlaneSnapshot>,
  scenario: ScenarioSnapshot | null,
  selectedId?: string
) => {
  const normalized = draft.toUpperCase().replace(/\s+/g, ' ').trimStart()
  const callsign = normalized.trim().split(' ')[0]
  const matches = [...planes.values()].filter(
    (plane) => plane.callsign === callsign
  )
  if (matches.length !== 1 || (selectedId && selectedId !== matches[0].id))
    return
  if (matches[0].control && matches[0].control !== 'local') return
  const match = normalized.match(/\b(TO|HOLD)(?:\s+([A-Z0-9]*))?$/)
  if (!match || match.index === undefined) return
  const parameter = match[2] ?? ''
  const exact = Object.values(scenario?.waypoints ?? {}).filter(
    (point) => point.name === parameter || point.label === parameter
  )
  if (parameter && exact.length === 1) return
  const preceding = normalized.slice(0, match.index)
  const parsed = parseRadio(preceding)
  if (
    parsed.type !== 'aircraft' ||
    parsed.callsign !== callsign ||
    (parsed.error && parsed.error !== 'Aircraft instruction is required')
  )
    return
  return {
    planeId: matches[0].id,
    prefix: preceding + match[1] + ' ',
    trailing: match[1] === 'HOLD' ? ' ' : '',
  }
}
