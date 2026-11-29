import type { RunwaySnapshot, WeatherReport } from './protocol'

export const runwayStatusLabel = (
  runway: Pick<RunwaySnapshot, 'takeoff' | 'landing'>
) =>
  runway.takeoff
    ? runway.landing
      ? 'DEP/ARR'
      : 'DEP'
    : runway.landing
      ? 'ARR'
      : 'CLSD'

/** Advisory simulation rules; configuration changes remain at the operator's discretion. */
export const runwayWarnings = (
  runway: RunwaySnapshot,
  runways: RunwaySnapshot[],
  weather: WeatherReport[]
): string[] => {
  if (!runway.takeoff && !runway.landing) return []
  const warnings: string[] = []
  const reciprocal = runways.find(
    (other) =>
      other !== runway &&
      other.icao === runway.icao &&
      other.name === runway.label2
  )
  if (reciprocal && (reciprocal.takeoff || reciprocal.landing))
    warnings.push(`Opposite direction RWY ${reciprocal.name} is also active`)
  const report = weather.find((w) => w.icao === runway.icao)
  if (report && runway.heading) {
    const angle =
      ((runway.heading.degrees - report.windDirection) * Math.PI) / 180
    if (report.windSpeed * Math.cos(angle) < -0.01)
      warnings.push('Tailwind operation')
    if (Math.abs(report.windSpeed * Math.sin(angle)) > 15)
      warnings.push('Crosswind exceeds 15 kt')
  }
  return warnings
}
