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

export const AIRCRAFT_TYPES = ['B738', 'A319', 'B787'] as const
export type AircraftType = (typeof AIRCRAFT_TYPES)[number]
export type AircraftCategory = 'light' | 'medium' | 'heavy'
export type RunwayOperation = 'landing' | 'takeoff'
export type RunwayGeometry = {
  icao?: string
  name?: string
  coordinate1?: { latitude?: number; longitude?: number }
  heading?: { degrees?: number }
  strip_length?: number
  strip_width?: number
  thresholdCrossingFeet?: number
}
export type AircraftProfile = {
  type: AircraftType
  name: string
  category: AircraftCategory
  approachSpeedKnots: number
  landingSpeedKnots: number
  rotationSpeedKnots: number
  minimumAirborneSpeedKnots: number
  takeoffAccelerationKnotsPerSecond: number
  minimumTakeoffRunwayFeet: number
  minimumRunwayWidthFeet: number
  landing: LandingProfile
}

/** Physical training-model capability; operational runway availability is checked separately. */
export const runwaySuitabilityIssue = (
  profile: AircraftProfile,
  runway: RunwayGeometry,
  operation: RunwayOperation,
  landing = profile.landing
): string | undefined => {
  const label = `${runway.icao ?? ''} runway ${runway.name ?? ''}`.trim()
  if (
    !runway.coordinate1 ||
    !Number.isFinite(runway.coordinate1.latitude) ||
    !Number.isFinite(runway.coordinate1.longitude) ||
    !Number.isFinite(runway.heading?.degrees)
  )
    return `${label}: runway geometry unavailable`
  if (
    !Number.isFinite(runway.strip_length) ||
    !runway.strip_length ||
    runway.strip_length <= 0
  )
    return `${label}: runway length unavailable`
  if (
    !Number.isFinite(runway.strip_width) ||
    !runway.strip_width ||
    runway.strip_width <= 0
  )
    return `${label}: runway width unavailable`
  if (runway.strip_width < profile.minimumRunwayWidthFeet)
    return `${label}: width ${Math.round(runway.strip_width)} ft is below ${profile.type} minimum ${profile.minimumRunwayWidthFeet} ft`
  const minimum =
    operation === 'landing'
      ? landing.minimumRunwayFeet
      : profile.minimumTakeoffRunwayFeet
  if (runway.strip_length < minimum)
    return `${label}: length ${Math.round(runway.strip_length)} ft is below ${profile.type} ${operation} minimum ${minimum} ft`
  const speed =
      operation === 'landing'
        ? profile.landingSpeedKnots
        : profile.rotationSpeedKnots,
    acceleration =
      operation === 'landing'
        ? landing.rolloutKnotsPerSecond
        : profile.takeoffAccelerationKnotsPerSecond
  let requiredMetres = (speed ** 2 * 0.514444) / (2 * acceleration)
  if (operation === 'landing') {
    const height =
      runway.thresholdCrossingFeet ?? landing.maximumThresholdHeightFeet
    if (
      !Number.isFinite(height) ||
      height < 0 ||
      height > landing.maximumThresholdHeightFeet
    )
      return `${label}: threshold height exceeds ${profile.type} training landing criteria`
    requiredMetres += (height / landing.maximumSinkFpm) * 60 * speed * 0.514444
  }
  if (runway.strip_length * 0.3048 < requiredMetres)
    return `${label}: insufficient ${operation} distance for ${profile.type} training performance (${Math.ceil(requiredMetres / 0.3048)} ft required)`
  return undefined
}

export const assertRunwaySuitable = (
  profile: AircraftProfile,
  runway: RunwayGeometry,
  operation: RunwayOperation,
  landing = profile.landing
) => {
  const issue = runwaySuitabilityIssue(profile, runway, operation, landing)
  if (issue) throw Error(issue)
}

const landingCriteria = {
  provenance:
    'User-approved simplified category training model; simulator criteria, not published aircraft performance',
  maximumSinkFpm: 2000,
  maximumHeadingError: 5,
  crossTrackMetres: 30,
  maximumThresholdHeightFeet: 100,
  touchdownHeightFeet: 1,
}

export const AIRCRAFT_PROFILES: Readonly<
  Record<AircraftType, AircraftProfile>
> = {
  B738: {
    type: 'B738',
    name: 'Boeing 737-800',
    category: 'medium',
    approachSpeedKnots: 250,
    landingSpeedKnots: 150,
    rotationSpeedKnots: 150,
    minimumAirborneSpeedKnots: 120,
    takeoffAccelerationKnotsPerSecond: 4,
    minimumTakeoffRunwayFeet: 7000,
    minimumRunwayWidthFeet: 98,
    landing: {
      ...landingCriteria,
      name: 'Simplified training — medium B738 v2',
      minimumSpeed: 120,
      maximumSpeed: 180,
      minimumRunwayFeet: 7000,
      rolloutKnotsPerSecond: 3,
    },
  },
  A319: {
    type: 'A319',
    name: 'Airbus A319',
    category: 'light',
    approachSpeedKnots: 220,
    landingSpeedKnots: 125,
    rotationSpeedKnots: 130,
    minimumAirborneSpeedKnots: 100,
    takeoffAccelerationKnotsPerSecond: 5,
    minimumTakeoffRunwayFeet: 5000,
    minimumRunwayWidthFeet: 98,
    landing: {
      ...landingCriteria,
      name: 'Simplified training — light A319 v1',
      minimumSpeed: 100,
      maximumSpeed: 155,
      maximumSinkFpm: 1800,
      minimumRunwayFeet: 5000,
      rolloutKnotsPerSecond: 3.5,
    },
  },
  B787: {
    type: 'B787',
    name: 'Boeing 787',
    category: 'heavy',
    approachSpeedKnots: 250,
    landingSpeedKnots: 160,
    rotationSpeedKnots: 170,
    minimumAirborneSpeedKnots: 130,
    takeoffAccelerationKnotsPerSecond: 3,
    minimumTakeoffRunwayFeet: 9000,
    minimumRunwayWidthFeet: 148,
    landing: {
      ...landingCriteria,
      name: 'Simplified training — heavy B787 v1',
      minimumSpeed: 130,
      maximumSpeed: 190,
      minimumRunwayFeet: 9000,
      rolloutKnotsPerSecond: 3,
    },
  },
}
for (const profile of Object.values(AIRCRAFT_PROFILES)) {
  Object.freeze(profile.landing)
  Object.freeze(profile)
}
Object.freeze(AIRCRAFT_PROFILES)

export const aircraftProfile = (type: string): AircraftProfile => {
  if (!Object.prototype.hasOwnProperty.call(AIRCRAFT_PROFILES, type))
    throw Error(`Unknown aircraft type ${type}; select A319, B738 or B787`)
  return AIRCRAFT_PROFILES[type as AircraftType]
}

export const compatibleAircraftTypes = (
  runway: RunwayGeometry,
  operation: RunwayOperation
): AircraftType[] =>
  AIRCRAFT_TYPES.filter(
    (type) =>
      !runwaySuitabilityIssue(AIRCRAFT_PROFILES[type], runway, operation)
  )
