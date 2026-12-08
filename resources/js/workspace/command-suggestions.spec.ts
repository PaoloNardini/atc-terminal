import { commandSuggestions, requestedWaypoint } from './command-suggestions'
import { Simulation } from '../../../src/core/Simulation'
import type { PlaneSnapshot } from '../../../src/shared/protocol'
const plane = (): PlaneSnapshot => ({
  id: 'plane',
  callsign: 'TST1',
  completeCallsign: 'TST1',
  aircraft: 'B738',
  latitude: 42,
  longitude: 12,
  heading: 90,
  heading_target: 90,
  speed: 240,
  speed_target: 250,
  fl: 12000,
  fl_target: 10000,
  fl_final: 0,
  fl_initial: 0,
  fl_cleared: 10000,
  climb: -1000,
  turn: 0,
  status: '',
  phase: 'STAR',
  ground: false,
  navigation: {
    mode: 'procedure',
    legIndex: 0,
    completed: false,
    previewLegs: [{ identifier: 'FIX', type: 'TF' }],
  },
})
const scenario = () => new Simulation().snapshot().scenario!
it('offers MAINTAIN to continue an active holding assignment', () => {
  const p = plane(),
    s = scenario()
  p.navigation!.mode = 'hold'
  const options = commandSuggestions('TST1 M', new Map([[p.id, p]]), s)
  expect(options.some((option) => option.text === 'TST1 MAINTAIN')).toBe(true)
})
it('ranks actions from the current maneuver and route; candidates only compose text', () => {
  const p = plane(),
    s = scenario()
  s.waypoints.FIX = {
    name: 'FIX',
    label: 'FIX',
    latitude: 42,
    longitude: 12,
    isNavaid: false,
    isAts: false,
    isFix: true,
    useCounter: 1,
    labelVisibleTemp: false,
  }
  const planes = new Map([[p.id, p]])
  const suggestions = commandSuggestions('TST1 ', planes, s)
  expect(suggestions[0].text).toBe('TST1 F')
  expect(suggestions[0].label).toBe('Descend to FL')
  expect(commandSuggestions('TST1 F', planes, s)[0].text).toBe('TST1 F100')
  expect(suggestions.some((item) => item.text === 'TST1 TO ')).toBe(true)
  expect(suggestions.find((item) => item.text === 'TST1 H')!.reason).toMatch(
    /replaces/
  )
  expect(p.fl_target).toBe(10000)
  p.navigation!.completed = true
  p.navigation!.legIndex = 1
  expect(commandSuggestions('TST1 ', planes, s)[0].text).toBe('TST1 HOLD FIX ')
  expect(
    commandSuggestions('TST1 S', planes, s).map((item) => item.text)
  ).toEqual(['TST1 S250'])
  expect(
    commandSuggestions('TST1 H180 S', planes, s).map((item) => item.text)
  ).toEqual(['TST1 H180 S250'])
})
it('requires current unambiguous identity and a takeoff-enabled runway at a holding point', () => {
  const p = plane(),
    s = scenario(),
    planes = new Map([[p.id, p]])
  expect(commandSuggestions('TST1 ', planes, s, 'retired')).toEqual([])
  expect(commandSuggestions('TST', planes, s)).toEqual([])
  expect(commandSuggestions('!RESET', planes, s)).toEqual([])
  planes.set('other', { ...p, id: 'other' })
  expect(commandSuggestions('TST1 ', planes, s)).toEqual([])
  planes.delete('other')
  Object.assign(p, {
    phase: 'Hold',
    ground: true,
    fl: 0,
    speed: 0,
    departure: 'TEST',
    runway: '09',
  })
  expect(
    commandSuggestions('TST1 ', planes, s).some((item) =>
      item.text.endsWith('TAKEOFF')
    )
  ).toBe(false)
  s.runways.push({
    icao: 'TEST',
    name: '09',
    active: true,
    takeoff: true,
    landing: false,
  })
  expect(
    commandSuggestions('TST1 ', planes, s).map((item) => item.text)[0]
  ).toBe('TST1 TAKEOFF')
})

it('offers a second stage of known remaining route waypoints', () => {
  const p = plane(),
    s = scenario()
  p.navigation!.previewLegs!.push({ identifier: 'NEXT', type: 'TF' })
  for (const name of ['FIX', 'NEXT'])
    s.waypoints[name] = {
      name,
      label: name,
      latitude: 42,
      longitude: 12,
      isNavaid: false,
      isAts: false,
      isFix: true,
      useCounter: 1,
      labelVisibleTemp: false,
    }
  const planes = new Map([[p.id, p]])
  expect(
    commandSuggestions('TST1 ', planes, s).find(
      (item) => item.text === 'TST1 TO '
    )?.label
  ).toBe('Go direct to')
  expect(
    commandSuggestions('TST1 TO ', planes, s).map((item) => item.text)
  ).toEqual(['TST1 TO FIX', 'TST1 TO NEXT'])
})

it('requests graphical waypoint input only for an unfinished current aircraft draft', () => {
  const p = plane(),
    s = scenario(),
    planes = new Map([[p.id, p]])
  s.waypoints.FIX = {
    name: 'FIX',
    label: 'FIX',
    latitude: 42,
    longitude: 12,
    isNavaid: false,
    isAts: false,
    isFix: true,
    useCounter: 1,
    labelVisibleTemp: false,
  }
  expect(requestedWaypoint('TST1 TO ', planes, s)).toMatchObject({
    planeId: p.id,
    prefix: 'TST1 TO ',
  })
  expect(requestedWaypoint('TST1 H180 TO F', planes, s)?.prefix).toBe(
    'TST1 H180 TO '
  )
  expect(requestedWaypoint('TST1 TO FIX', planes, s)).toBeUndefined()
  expect(requestedWaypoint('TST1 TO ', planes, s, 'retired')).toBeUndefined()
  expect(requestedWaypoint('TST1 BOGUS TO ', planes, s)).toBeUndefined()
})

it('offers REL instead of flight commands on another frequency, and restores normal choices after release', () => {
  const p = plane()
  p.control = 'tower'
  const planes = new Map([[p.id, p]])
  expect(
    commandSuggestions('TST1 ', planes, scenario()).map((item) => item.text)
  ).toEqual(['TST1 REL'])
  expect(commandSuggestions('TST1 H', planes, scenario())).toEqual([])
  expect(requestedWaypoint('TST1 TO ', planes, scenario())).toBeUndefined()
  p.control = 'local'
  expect(commandSuggestions('TST1 ID', planes, scenario())[0].text).toBe(
    'TST1 ID'
  )
  expect(
    commandSuggestions('TST1 CH', planes, scenario()).map((item) => item.text)
  ).toEqual(['TST1 CH TWR', 'TST1 CH ATC'])
})

it('offers the full 360 descent clearance at the published fix level for a high approach', () => {
  const p = plane()
  p.navigation!.descentRecovery = {
    procedure: 'I16RY',
    fix: 'GONGA',
    altitude: 3050,
  }
  const options = commandSuggestions(
    'TST1 CLEARED',
    new Map([[p.id, p]]),
    scenario()
  )
  expect(options).toContainEqual(
    expect.objectContaining({
      text: 'TST1 CLEARED TO 360 UNTIL REACHING FL 030',
    })
  )
})

it('offers feet commands below the same transition cutoff and filters them against current altitude', () => {
  const p = plane(),
    s = scenario()
  s.airports = [
    { icao: 'TEST', transitionAltitudeFeet: 6000, transitionLevelFeet: 6000 },
  ]
  p.fl = 6000
  p.fl_target = 3000
  const planes = new Map([[p.id, p]])
  expect(commandSuggestions('TST1 ', planes, s)[0].label).toBe(
    'Descend to altitude'
  )
  const choices = commandSuggestions('TST1 F', planes, s)
  expect(
    choices.some(
      (c) => c.text === 'TST1 FL3000' && c.label.includes('3000 feet')
    )
  ).toBe(true)
  expect(choices.some((c) => c.text === 'TST1 FL6000')).toBe(false)
})
