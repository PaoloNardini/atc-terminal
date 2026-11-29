import { runwayWarnings } from './runway-status'
import type { RunwaySnapshot, WeatherReport } from './protocol'
import { Simulation } from '../core/Simulation'
import { Runway } from '../core/entities/Runway'

const runway = (
  name: string,
  label2: string,
  heading: number,
  takeoff = false,
  landing = false
): RunwaySnapshot => ({
  icao: 'TEST',
  name,
  label2,
  heading: { degrees: heading },
  takeoff,
  landing,
  active: takeoff || landing,
})
it('cycles all four statuses without changing the reciprocal or simulation generation', () => {
  const simulation = new Simulation()
  try {
    const a = Object.assign(new Runway(), { icao: 'TEST', name: '09' })
    const b = Object.assign(new Runway(), { icao: 'TEST', name: '27' })
    simulation.context.scenario.runways = [a, b]
    const generation = simulation.context.generation
    for (const [takeoff, landing, status] of [
      [true, false, 'DEPARTURE'],
      [false, true, 'ARRIVAL'],
      [true, true, 'ARRDEP'],
      [false, false, 'CLOSED'],
    ] as const) {
      simulation.cycleRunway('TEST', '09')
      expect([a.takeoff, a.landing, a.status]).toEqual([
        takeoff,
        landing,
        status,
      ])
      expect(a.active).toBe(takeoff || landing)
      expect(b.active).toBe(false)
    }
    expect(simulation.context.generation).toBe(generation)
    expect(() => simulation.cycleRunway('TEST', '99')).toThrow(
      'Runway not found'
    )
  } finally {
    simulation.dispose()
  }
})
it('warns on both opposite directions, including mixed DEP/ARR, without confusing parallel runways or airports', () => {
  const a = runway('09', '27', 90, true)
  const b = runway('27', '09', 270, true)
  expect(runwayWarnings(a, [a, b], [])).toEqual([
    'Opposite direction RWY 27 is also active',
  ])
  expect(runwayWarnings(b, [a, b], [])).toEqual([
    'Opposite direction RWY 09 is also active',
  ])
  b.takeoff = false
  b.landing = true
  expect(runwayWarnings(a, [a, b], [])).toHaveLength(1)
  b.icao = 'OTHER'
  expect(runwayWarnings(a, [a, b], [])).toEqual([])
  a.takeoff = false
  expect(runwayWarnings(a, [a, b], [])).toEqual([])
})
it('shows tailwind and crosswind warnings on active settings', () => {
  const a = runway('09', '27', 90, true)
  const report = {
    icao: 'TEST',
    windDirection: 270,
    windSpeed: 10,
  } as WeatherReport
  expect(runwayWarnings(a, [a], [report])).toEqual(['Tailwind operation'])
  report.windDirection = 0
  report.windSpeed = 25
  expect(runwayWarnings(a, [a], [report])).toEqual(['Crosswind exceeds 15 kt'])
  report.windSpeed = 15
  expect(runwayWarnings(a, [a], [report])).toEqual([])
})
