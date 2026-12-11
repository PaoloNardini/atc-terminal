export type TransitionData = { transitionAltitudeFeet?: number }

/** This training model uses TA as the transition cutoff in both directions. */
export const radioAltitude = (
  feet: number,
  airport?: TransitionData,
  compact = false
) =>
  airport?.transitionAltitudeFeet !== undefined &&
  feet <= airport.transitionAltitudeFeet
    ? `${Math.round(feet)} feet`
    : `${compact ? 'FL' : 'flight level'} ${Math.round(feet / 100)}`

/** Round measured leaving altitudes while preserving exact clearance targets. */
export const radioLeavingAltitude = (
  feet: number,
  airport?: TransitionData,
  compact = false
) =>
  airport?.transitionAltitudeFeet !== undefined &&
  feet <= airport.transitionAltitudeFeet
    ? `${Math.round(feet / 500) * 500} feet`
    : radioAltitude(feet, airport, compact)

export const altitudeCommand = (feet: number, airport?: TransitionData) =>
  airport?.transitionAltitudeFeet !== undefined &&
  feet <= airport.transitionAltitudeFeet
    ? `FL${String(Math.round(feet)).padStart(4, '0')}`
    : `F${Math.round(feet / 100)}`

export const altitudeDigitsToFeet = (alias: string, digits: string) =>
  alias === 'FL' && digits.length >= 4 ? Number(digits) : Number(digits) * 100

/** Normalize actor-generated reports too; keep legacy units when TA is unavailable. */
export const formatRadioAltitudeUnits = (
  text: string,
  airport?: TransitionData
) => {
  if (airport?.transitionAltitudeFeet === undefined) return text
  return text
    .replace(
      /\b(leaving(?: now)? )(\d+) feet\b/gi,
      (_all, prefix: string, feet: string) =>
        prefix + `${Math.round(Number(feet) / 500) * 500} feet`
    )
    .replace(
      /\b(leaving(?: now)? )(?:flight level|FL)\s+(\d{1,3})\b/gi,
      (_all, prefix: string, level: string) => {
        const feet = Number(level) * 100
        return prefix + radioLeavingAltitude(feet, airport)
      }
    )
    .replace(
      /\b(flight level|FL)\s+(\d{1,3})\b/gi,
      (_all, prefix: string, level: string) =>
        radioAltitude(
          Number(level) * 100,
          airport,
          prefix.toUpperCase() === 'FL'
        )
    )
    .replace(
      /\b(leaving now )(\d{1,3})\b(?!\s*feet)/gi,
      (_all, prefix: string, level: string) =>
        prefix + radioAltitude(Number(level) * 100, airport, true)
    )
}
