import type { AirplaneContext } from './fsm/plane'
import { coordsFromCoarseDistance } from '../helpers/geomath'

export const normalizeHeading = (degrees: number) =>
  ((degrees % 360) + 360) % 360
export const headingDifference = (from: number, to: number) =>
  ((to - from + 540) % 360) - 180

/** Feet, knots, degrees, feet/minute, degrees/second, seconds; distance in nautical miles. */
export const integrateMotion = (
  state: AirplaneContext,
  seconds: number,
  speedRate = 1.5
) => {
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new Error('Elapsed seconds must be finite and nonnegative')
  let heading = state.HDG
  if (state.ROT !== 0) {
    const remaining = normalizeHeading(
      state.ROT > 0 ? state.TARGET_HDG - heading : heading - state.TARGET_HDG
    )
    heading =
      Math.abs(state.ROT) * seconds >= remaining
        ? state.TARGET_HDG
        : normalizeHeading(heading + state.ROT * seconds)
  }
  const speedDelta = state.TARGET_KTS - state.KTS
  const speed =
    state.KTS +
    Math.sign(speedDelta) * Math.min(Math.abs(speedDelta), speedRate * seconds)
  const altitudeDelta = state.TARGET_FL - state.FL
  const altitude =
    state.ROC === 0
      ? state.FL
      : state.FL +
        Math.sign(altitudeDelta) *
          Math.min(
            Math.abs(altitudeDelta),
            (Math.abs(state.ROC) * seconds) / 60
          )
  // Preserve the former endpoint-heading projection; retain fractions rather than floor each tick.
  const position = coordsFromCoarseDistance(
    state.latitude,
    state.longitude,
    heading,
    (speed / 3600) * seconds
  )
  return {
    HDG: heading,
    KTS: speed,
    FL: altitude,
    latitude: position.lat,
    longitude: position.lon,
  }
}
