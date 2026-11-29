import { Airport, Runway } from '../../../core/entities'
import { Bearing } from '../../../core/valueObjects'
import { coordinates, numeric, rows } from './parse'

export const parseAirport = (text: string, icao: string): Airport => {
  let airport: Airport | undefined
  for (const w of rows(text)) {
    if (w[0] === 'A') {
      if (airport) break
      if (w[1] === icao)
        airport = Object.assign(new Airport(), {
          icao,
          name: w[2],
          coordinate: coordinates(w[3], w[4]),
          runways: [],
        })
    } else if (airport && w[0] === 'R') {
      const runway = Object.assign(new Runway(), {
        icao,
        name: w[1],
        label1: w[1],
        heading: new Bearing(numeric(w[2])),
        strip_length: numeric(w[3]),
        strip_width: numeric(w[4]),
        coordinate1: coordinates(w[8], w[9]),
        elevationFeet: w.length > 10 ? numeric(w[10]) : undefined,
        glideAngle: w.length > 11 ? numeric(w[11]) : undefined,
        thresholdCrossingFeet: w.length > 12 ? numeric(w[12]) : undefined,
        ilsFrequency: w[5] === '1' ? numeric(w[6]) : undefined,
        localizerCourse: w[5] === '1' ? numeric(w[7]) : undefined,
      })
      if (airport.runways?.some((r) => r.name === runway.name))
        throw new Error(`Duplicate runway ${icao}/${runway.name}`)
      airport.runways?.push(runway)
    }
  }
  if (!airport || !airport.runways?.length)
    throw new Error(`Airport ${icao} or its runways missing`)
  for (const runway of airport.runways) {
    const number = Number(runway.name?.match(/^\d+/)?.[0])
    const suffix = runway.name?.replace(/^\d+/, '') ?? ''
    const reciprocal = `${String(((number + 17) % 36) + 1).padStart(2, '0')}${suffix === 'L' ? 'R' : suffix === 'R' ? 'L' : suffix}`
    const opposite = airport.runways.find((r) => r.name === reciprocal)
    if (opposite) {
      runway.coordinate2 = opposite.coordinate1
      runway.label2 = opposite.name
    }
  }
  return airport
}
