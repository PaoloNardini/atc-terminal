import * as t from 'io-ts'
export const AirportChoice = t.type({
  icao: t.string,
  iata: t.string,
  name: t.string,
  latitude: t.number,
  longitude: t.number,
})
export type AirportChoice = t.TypeOf<typeof AirportChoice>
export const AirportSearch = t.type({
  airports: t.array(AirportChoice),
  total: t.number,
  offset: t.number,
  cycle: t.string,
})
export type AirportSearch = t.TypeOf<typeof AirportSearch>
export const AirportPreview = t.type({
  airport: AirportChoice,
  cycle: t.string,
  runways: t.array(t.string),
  procedures: t.array(
    t.type({ name: t.string, type: t.string, variants: t.number })
  ),
})
export type AirportPreview = t.TypeOf<typeof AirportPreview>
