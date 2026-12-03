import { Plane, planeMove } from '../../entities/Plane'
import { Runway } from '../../entities/Runway'
import { Coordinate } from '../../valueObjects/Coordinate'
import { Scenario } from '../../entities/Scenario'
import { newNavigation } from './navigation'
import type { ApproachState } from './approach'
import { Step, StepType } from '../../entities/AtsRoute'
import type { LandingProfile } from './landing'
// Test-supplied criteria exercise the mechanism; they are not operational aviation data.
const profile: LandingProfile = {
  name: 'test-only',
  provenance: 'synthetic test fixture',
  minimumSpeed: 100,
  maximumSpeed: 160,
  maximumSinkFpm: 600,
  maximumHeadingError: 5,
  crossTrackMetres: 30,
  maximumThresholdHeightFeet: 60,
  touchdownHeightFeet: 1,
  minimumRunwayFeet: 6000,
  rolloutKnotsPerSecond: 3,
}
const fixture = () => {
  const p = new Plane(),
    r = Object.assign(new Runway(), {
      icao: 'TEST',
      name: '09',
      coordinate1: new Coordinate(0, 0),
      heading: { degrees: 90 },
      strip_length: 10000,
      strip_width: 148,
      elevationFeet: 1200,
      landing: true,
    })
  p.runway = r
  p.setCoordinate(new Coordinate(0, 0.0001))
  p.setCurrentHeadingDegrees(90)
  p.setCurrentSpeedKts(140)
  p.setCurrentAltitudeFeet(1250)
  const app: ApproachState = {
    airport: 'TEST',
    runway: '09',
    procedure: 'ILS09',
    kind: 'ILS',
    phase: 'final',
    fafIndex: 0,
    mapIndex: 0,
    missedStartIndex: 1,
    lateralCaptured: true,
    verticalCaptured: true,
    verticalMode: 'glideslope',
    threshold: { latitude: 0, longitude: 0, altitude: 1250 },
    finalStart: { latitude: 0, longitude: -0.1, altitude: 3000 },
    glideAngle: 3,
    missedSteps: [
      Object.assign(new Step(), {
        type: StepType.CA,
        heading: 90,
        altitude_constraint: 1,
        altitude_1: 4000,
      }),
    ],
  }
  p.actor.send({
    type: 'Initialize navigation',
    navigation: {
      ...newNavigation(),
      mode: 'procedure',
      index: 0,
      completed: true,
      approach: app,
    },
  })
  return p
}
it('requires independent landing authority even when criteria have been configured', () => {
  const p = fixture()
  try {
    p.actor.send({ type: 'Configure landing profile', profile })
    planeMove(p, 1)
    expect(p.navigation.approach?.phase).toBe('missed')
    expect(p.motion.GROUND).toBe(false)
  } finally {
    p.dispose()
  }
})
it('explains a runway below the training minimum instead of reporting unavailable data', () => {
  const p = fixture()
  try {
    p.execute({
      type: 'command',
      action: { type: 'land' },
      scenario: new Scenario(),
      now: 0,
    })
    p.runway = Object.assign(new Runway(), p.runway, { strip_length: 5118 })
    planeMove(p, 1)
    expect(p.navigation.approach?.phase).toBe('missed')
    expect(p.navigation.approach?.reason).toBe(
      'Runway length 5118 ft below 7000 ft training minimum'
    )
    expect(p.motion.GROUND).toBe(false)
  } finally {
    p.dispose()
  }
})
it('descends to runway elevation, rolls out, releases occupancy, and completes only with explicit criteria and clearance', () => {
  const p = fixture()
  try {
    p.actor.send({ type: 'Configure landing profile', profile })
    p.execute({
      type: 'command',
      action: { type: 'land' },
      scenario: new Scenario(),
      now: 0,
    })
    planeMove(p, 1)
    expect(p.motion.landingStage).toBe('flare')
    expect(p.motion.GROUND).toBe(false)
    for (let i = 0; i < 8; i++) planeMove(p, 1)
    expect(p.motion.PHASE).toBe('Landing')
    expect(p.fl).toBe(1200)
    expect(p.motion.contact).toBe('ground')
    for (let i = 0; i < 60; i++) planeMove(p, 1)
    expect(p.speed).toBe(0)
    expect(p.motion.PHASE).toBe('Completed')
    expect(p.motion.landingStage).toBeUndefined()
  } finally {
    p.dispose()
  }
})
it('executes the published missed procedure when runway becomes unavailable', () => {
  const p = fixture()
  try {
    p.actor.send({ type: 'Configure landing profile', profile })
    p.execute({
      type: 'command',
      action: { type: 'land' },
      scenario: new Scenario(),
      now: 0,
    })
    p.actor.send({
      type: 'Simulation step',
      seconds: 1,
      now: 1,
      runwayAvailable: false,
    })
    expect(p.navigation.approach?.phase).toBe('missed')
    expect(p.navigation.approach?.reason).toBe('Landing runway occupied')
    expect(p.navigation.steps.some((s) => s.type === 'CA')).toBe(true)
    expect(p.motion.GROUND).toBe(false)
  } finally {
    p.dispose()
  }
})
it.each([0.5, 2])(
  'resolves threshold crossing within a %s-second movement sample',
  (seconds) => {
    const p = fixture()
    try {
      p.setCoordinate(new Coordinate(0, -0.0001))
      p.execute({
        type: 'command',
        action: { type: 'land' },
        scenario: new Scenario(),
        now: 0,
      })
      planeMove(p, seconds)
      expect(p.longitude).toBeGreaterThan(0)
      expect(p.fl).toBeLessThan(1250)
      expect(p.navigation.approach?.phase).toBe('final')
      for (let i = 0; i < 70; i++) planeMove(p, 1)
      expect(p.motion.PHASE).toBe('Completed')
      expect(p.fl).toBe(1200)
    } finally {
      p.dispose()
    }
  }
)
it('starts landing at the physical threshold without waiting for a downstream MAP', () => {
  const p = fixture()
  try {
    p.actor.send({
      type: 'Initialize navigation',
      navigation: {
        ...p.navigation,
        completed: false,
        steps: [
          Object.assign(new Step(), {
            type: StepType.CF,
            identifier: 'MAP',
            coordinate: new Coordinate(0, 0.002),
            heading: 90,
          }),
        ],
      },
    })
    p.execute({
      type: 'command',
      action: { type: 'land' },
      scenario: new Scenario(),
      now: 0,
    })
    planeMove(p, 1)
    expect(p.longitude).toBeLessThan(0.002)
    expect(p.motion.landingStage).toBe('flare')
    expect(p.navigation.completed).toBe(true)
    for (let i = 0; i < 70; i++) planeMove(p, 1)
    expect(p.motion.PHASE).toBe('Completed')
    expect(p.fl).toBe(1200)
  } finally {
    p.dispose()
  }
})
it('enables the labelled training profile by default and completes an explicitly cleared landing', () => {
  const p = fixture()
  try {
    expect(p.motion.landingProfile?.name).toContain('Simplified training')
    p.execute({
      type: 'command',
      action: { type: 'land' },
      scenario: new Scenario(),
      now: 0,
    })
    for (let i = 0; i < 70; i++) planeMove(p, 1)
    expect(p.motion.PHASE).toBe('Completed')
    expect(p.fl).toBe(1200)
  } finally {
    p.dispose()
  }
})
