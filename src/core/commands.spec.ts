import { parseRadio } from './commands'

it.each([
  ['C FIX', { type: 'direct', waypoint: 'FIX' }],
  ['C TO', { type: 'takeoff' }],
  ['LINEUP', { type: 'lineup' }],
  ['LAND', { type: 'land' }],
  ['REL', { type: 'release' }],
  ['CH TWR', { type: 'handoff', station: 'TWR' }],
  ['CH ATC', { type: 'handoff', station: 'ATC' }],
  ['SQ 0421', { type: 'squawk', code: '0421' }],
  ['ID', { type: 'identify' }],
  ['CAI', { type: 'continue' }],
  ['MAINTAIN', { type: 'maintain' }],
  ['ROGER', { type: 'roger' }],
  ['C 16L', { type: 'approach', runway: '16L' }],
  ['GA', { type: 'goaround' }],
  [
    'CLEARED TO 360 UNTIL REACHING FL 050',
    { type: 'descentTurns', feet: 5000 },
  ],
])('parses legacy instruction %s', (instruction, action) => {
  const parsed = parseRadio(`TST1 ${instruction}`)
  expect(parsed).toMatchObject({
    type: 'aircraft',
    callsign: 'TST1',
    actions: [{ action }],
  })
  expect('error' in parsed && parsed.error).toBeFalsy()
})
it.each([
  'SQ 8888',
  'SQ 123',
  'SQ 12345',
  'CH XXX',
  'RELAX',
  'ID123',
  'CLEARED TO 360 UNTIL REACHING FL',
  'CLEARED TO 360 UNTIL REACHING FL -10',
])('rejects malformed %s', (instruction) => {
  expect(parseRadio(`TST1 ${instruction}`)).toMatchObject({
    type: 'aircraft',
    actions: [],
    error: expect.any(String),
  })
})
it('parses multiple legacy and modern instructions in order', () => {
  const parsed = parseRadio('TST1 rel sq 0042 id c FIX h270 cai ch atc')
  expect(
    parsed.type === 'aircraft' && parsed.actions.map((item) => item.action.type)
  ).toEqual([
    'release',
    'squawk',
    'identify',
    'direct',
    'heading',
    'continue',
    'handoff',
  ])
})

it.each(['FL3000', 'FL30', 'F30'])(
  'accepts altitude form %s',
  (instruction) => {
    expect(parseRadio(`TST1 ${instruction}`)).toMatchObject({
      type: 'aircraft',
      actions: [{ action: { type: 'altitude', feet: 3000 } }],
    })
  }
)
it('accepts circling to a feet altitude', () => {
  expect(
    parseRadio('TST1 CLEARED TO 360 UNTIL REACHING FL 3000')
  ).toMatchObject({
    type: 'aircraft',
    actions: [{ action: { type: 'descentTurns', feet: 3000 } }],
  })
})
