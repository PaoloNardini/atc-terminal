import type { AircraftDraft } from './draft'
import { LatLon } from '../../../helpers/latlon'
import {
  headingDifference,
  normalizeHeading,
  integrateMotion,
} from '../../motion'
import { goAround } from './approach'
/** Explicit simulation criteria. No defaults or published minima are inferred from navdata. */
export type LandingProfile = {
  name: string
  provenance: string
  minimumSpeed: number
  maximumSpeed: number
  maximumSinkFpm: number
  maximumHeadingError: number
  crossTrackMetres: number
  maximumThresholdHeightFeet: number
  touchdownHeightFeet: number
  minimumRunwayFeet: number
  rolloutKnotsPerSecond: number
}
/** User-approved simplified training model. These values are simulator rules, not published minima. */
export const simplifiedTrainingProfile: LandingProfile = Object.freeze({
  name: 'Simplified training — prototype v1',
  provenance:
    'User-approved simulator training profile; prototype motion and approach capture tolerances; not published minima',
  minimumSpeed: 120,
  maximumSpeed: 180,
  maximumSinkFpm: 2000,
  maximumHeadingError: 5,
  crossTrackMetres: 30,
  maximumThresholdHeightFeet: 100,
  touchdownHeightFeet: 1,
  minimumRunwayFeet: 6000,
  rolloutKnotsPerSecond: 3,
})

export const validateLandingProfile = (p: LandingProfile) => {
  if (
    !p.name ||
    !p.provenance ||
    (
      [
        'minimumSpeed',
        'maximumSpeed',
        'maximumSinkFpm',
        'maximumHeadingError',
        'crossTrackMetres',
        'maximumThresholdHeightFeet',
        'touchdownHeightFeet',
        'minimumRunwayFeet',
        'rolloutKnotsPerSecond',
      ] as const
    ).some((k) => !Number.isFinite(p[k]) || p[k] <= 0) ||
    p.minimumSpeed >= p.maximumSpeed ||
    p.touchdownHeightFeet >= p.maximumThresholdHeightFeet
  )
    throw Error('Provide complete, consistent landing criteria with provenance')
}
/** Resolve threshold crossing within a movement sample, retaining its unused time. */
export const captureLandingThreshold = (
  plane: AircraftDraft,
  motion: ReturnType<typeof integrateMotion>,
  seconds: number,
  runwayAvailable: boolean
) => {
  const c = plane.state,
    app = c.navigation.approach,
    r = c.runway
  if (
    !app ||
    app.phase !== 'final' ||
    c.landingStage ||
    !c.operations.clearance.permissions.landing ||
    (!c.navigation.completed && c.navigation.index !== app.mapIndex) ||
    !r?.coordinate1 ||
    r.heading?.degrees === undefined ||
    !r.strip_length
  )
    return motion
  const threshold = new LatLon(
      r.coordinate1.getLatitude(),
      r.coordinate1.getLongitude()
    ),
    end = threshold.destinationPoint(
      r.strip_length * 0.3048,
      r.heading.degrees
    ),
    before = plane.getLatLon(),
    after = new LatLon(motion.latitude, motion.longitude),
    from = before.alongTrackDistanceTo(threshold, end),
    to = after.alongTrackDistanceTo(threshold, end)
  if (from >= 0 || to < 0) return motion
  const fraction = -from / (to - from),
    crossing = before.destinationPoint(
      before.distanceTo(after) * fraction,
      before.bearingTo(after)
    )
  c.latitude = crossing.lat
  c.longitude = crossing.lon
  c.FL += (motion.FL - c.FL) * fraction
  c.KTS += (motion.KTS - c.KTS) * fraction
  c.HDG = normalizeHeading(
    c.HDG + headingDifference(c.HDG, motion.HDG) * fraction
  )
  advanceLanding(plane, runwayAvailable)
  return integrateMotion(c, seconds * (1 - fraction))
}
export const advanceLanding = (
  plane: AircraftDraft,
  runwayAvailable: boolean
) => {
  const c = plane.state,
    nav = c.navigation,
    app = nav.approach,
    profile = c.landingProfile,
    r = c.runway
  if (
    !app ||
    app.phase === 'missed' ||
    (!nav.completed && (nav.index !== app.mapIndex || app.phase !== 'final')) ||
    !c.operations.clearance.permissions.landing
  )
    return
  if (
    !profile ||
    !r?.coordinate1 ||
    r.heading?.degrees === undefined ||
    !r.strip_length ||
    r.strip_length < profile.minimumRunwayFeet
  ) {
    goAround(plane, 'Landing criteria or runway data unavailable')
    return
  }
  const threshold = new LatLon(
      r.coordinate1.getLatitude(),
      r.coordinate1.getLongitude()
    ),
    end = threshold.destinationPoint(r.strip_length * 0.3048, r.heading.degrees)
  const stoppingDistance =
    (c.KTS * 0.514444) ** 2 / (2 * profile.rolloutKnotsPerSecond * 0.514444)
  const flareDistance =
    (Math.max(0, c.FL - c.groundElevation) / profile.maximumSinkFpm) *
    60 *
    c.KTS *
    0.514444
  const here = plane.getLatLon(),
    along = here.alongTrackDistanceTo(threshold, end),
    cross = Math.abs(here.crossTrackDistanceTo(threshold, end))
  // A published MAP can be beyond the physical threshold. Landing must start
  // at the runway, rather than consuming rollout distance while waiting for MAP.
  if (!nav.completed && along < -0.01) return
  let reason: string | undefined
  if (!runwayAvailable) reason = 'Landing runway occupied'
  else if (!r.landing) reason = 'Arrival runway closed'
  else if (
    cross >
    Math.min(
      profile.crossTrackMetres,
      ((r.strip_width ?? Infinity) * 0.3048) / 2
    )
  )
    reason = 'Landing path outside runway alignment'
  else if (
    Math.abs(headingDifference(c.HDG, r.heading.degrees)) >
    profile.maximumHeadingError
  )
    reason = 'Landing heading outside runway alignment'
  else if (c.ROC < -profile.maximumSinkFpm)
    reason = 'Landing sink rate exceeds training limit'
  else if (c.KTS < profile.minimumSpeed || c.KTS > profile.maximumSpeed)
    reason = 'Landing speed outside training envelope'
  else if (along + stoppingDistance + flareDistance > r.strip_length * 0.3048)
    reason = 'Insufficient runway distance for landing'
  else if (c.FL - c.groundElevation > profile.maximumThresholdHeightFeet)
    reason = 'Landing threshold height exceeds training limit'
  if (reason) {
    c.landingStage = undefined
    goAround(plane, reason)
    return
  }
  if (along < -0.01) return
  nav.completed = true
  c.landingStage = 'flare'
  plane.turnToHeading(r.heading.degrees)
  plane.setTargetAltitudeFeet(c.groundElevation)
  c.ROC = -profile.maximumSinkFpm
  if (c.FL - c.groundElevation <= profile.touchdownHeightFeet) {
    c.GROUND = true
    c.contact = 'ground'
    c.FL = c.TARGET_FL = c.groundElevation
    c.ROC = 0
    c.PHASE = 'Landing'
    c.TARGET_KTS = 0
    c.landingStage = 'rollout'
  }
}
