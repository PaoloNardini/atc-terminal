import {
  AIRCRAFT_TYPES,
  aircraftProfile,
  runwaySuitabilityIssue,
} from './aircraft-types'
import { Plane, planeMove } from './entities/Plane'
import { Scenario } from './entities/Scenario'
import { Runway } from './entities/Runway'
import { Airport } from './entities/Airport'
import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import { Waypoint } from './entities/Waypoint'
import { Coordinate } from './valueObjects/Coordinate'
import { LatLon } from '../helpers/latlon'
import { Simulation } from './Simulation'
import { flightOptions, makeFlight } from './traffic'
import { newNavigation } from './fsm/plane/navigation'
import { planeSnapshot } from './snapshots'
import { PlaneSnapshot } from '../shared/protocol'

const runway = (length = 10000, width = 148, name = '09') =>
  Object.assign(new Runway(), {
    icao: 'TEST',
    name,
    coordinate1: new Coordinate(0, 0),
    heading: { degrees: 90 },
    strip_length: length,
    strip_width: width,
    elevationFeet: 0,
    thresholdCrossingFeet: 50,
    landing: true,
    takeoff: true,
  })
const scenario = (r: Runway = runway()) => {
  const s = new Scenario()
  s.name = 'TEST'
  s.airports = [
    Object.assign(new Airport(), {
      icao: 'TEST',
      coordinate: new Coordinate(0, 0),
    }),
  ]
  s.runways = [r]
  s.waypoints.FIX = Object.assign(new Waypoint(), {
    name: 'FIX',
    label: 'FIX',
    latitude: 0,
    longitude: 0.05,
  })
  return s
}
const route = (type = RouteType.STAR, r: Runway = runway()) =>
  Object.assign(new AtsRoute(), {
    icao: 'TEST',
    type,
    name: type === RouteType.SID ? 'SID1' : 'STAR1',
    runwayName: r.name,
    legs: [
      Object.assign(new Step(), {
        type: StepType.TF,
        identifier: 'FIX',
        coordinate: new Coordinate(0, 0.05),
      }),
    ],
  })
const initialize = (
  p: Plane,
  s: Scenario,
  direction: 'arrival' | 'departure' = 'arrival'
) => {
  const r = s.runways[0],
    procedure = route(
      direction === 'departure' ? RouteType.SID : RouteType.STAR,
      r
    )
  s.atsRoutes = [procedure]
  p.execute({
    type: 'flight',
    flight: {
      direction,
      origin: direction === 'arrival' ? 'REMOTE' : 'TEST',
      destination: direction === 'arrival' ? 'TEST' : 'REMOTE',
      runway: r,
      route: procedure,
      altitude: 3000,
      speed: 220,
      now: 0,
      groundDuration: 0,
      position:
        direction === 'arrival' ? new Coordinate(0, -0.05) : r.coordinate1!,
      heading: 90,
      fallback: {
        fix: 'FIX',
        coordinate: new Coordinate(0, 0.05),
        inbound: 90,
        direction: 'R',
        altitude: 3000,
        legMinutes: 1,
      },
    },
  })
}
const final = (p: Plane, r: Runway) => {
  p.runway = r
  p.airp_dest = r.icao
  p.setCoordinate(new Coordinate(0, 0.0001))
  p.setCurrentHeadingDegrees(90)
  p.setCurrentAltitudeFeet(50)
  p.setCurrentSpeedKts(aircraftProfile(p.aircraft).landingSpeedKnots)
  p.actor.send({
    type: 'Initialize navigation',
    navigation: {
      ...newNavigation(),
      mode: 'procedure',
      index: 0,
      completed: true,
      approach: {
        airport: 'TEST',
        runway: r.name!,
        procedure: 'ILS09',
        kind: 'ILS',
        phase: 'final',
        fafIndex: 0,
        mapIndex: 0,
        missedStartIndex: 1,
        lateralCaptured: true,
        verticalCaptured: true,
        verticalMode: 'glideslope',
        threshold: { latitude: 0, longitude: 0, altitude: 50 },
        finalStart: { latitude: 0, longitude: -0.1, altitude: 3000 },
        glideAngle: 3,
        missedSteps: [
          Object.assign(new Step(), {
            type: StepType.CA,
            heading: 90,
            altitude_constraint: 1,
            altitude_1: 3000,
          }),
        ],
      },
    },
  })
}

it.each([
  ['A319', 'light', 125, 220, 130],
  ['B738', 'medium', 150, 250, 150],
  ['B787', 'heavy', 160, 250, 170],
] as const)(
  'initializes %s with its category, landing and holding speeds',
  (type, category, landingSpeed, holdingSpeed, rotationSpeed) => {
    const p = new Plane({ aircraft: type }),
      s = scenario()
    try {
      expect(p.aircraft).toBe(type)
      expect(p.category).toBe(category)
      expect(p.motion.V2).toBe(rotationSpeed)
      expect(aircraftProfile(type).landingSpeedKnots).toBe(landingSpeed)
      expect(PlaneSnapshot.is(planeSnapshot(p))).toBe(true)
      p.setCurrentAltitudeFeet(3000)
      p.setCurrentSpeedKts(300)
      p.execute({
        type: 'command',
        action: { type: 'hold', waypoint: 'FIX', radial: 90 },
        scenario: s,
        now: 0,
      })
      expect(p.speed_target).toBe(holdingSpeed)
      expect(p.speed).toBe(300)
    } finally {
      p.dispose()
    }
  }
)

it('admits only A319 at a 5118-ft airport and rejects incompatible explicit additions atomically', () => {
  const sim = new Simulation()
  try {
    sim.context.scenario = scenario(runway(5118))
    expect(sim.createPlane().aircraft).toBe('A319')
    for (const type of ['B738', 'B787'] as const)
      expect(() => sim.createPlane(type)).toThrow('no suitable')
    expect(sim.context.planes).toHaveLength(1)
    expect(sim.createPlane('A319').aircraft).toBe('A319')
  } finally {
    sim.dispose()
  }
})

it('cycles compatible types at a long runway and excludes heavy aircraft on a narrow runway', () => {
  const sim = new Simulation()
  try {
    sim.context.scenario = scenario(runway(12000))
    expect(AIRCRAFT_TYPES.map(() => sim.createPlane().aircraft)).toEqual([
      ...AIRCRAFT_TYPES,
    ])
    sim.context.scenario = scenario(runway(12000, 98))
    expect(() => sim.createPlane('B787')).toThrow('no suitable')
  } finally {
    sim.dispose()
  }
})

it('refuses admission when no runway has sufficient length or known dimensions', () => {
  const sim = new Simulation()
  try {
    sim.context.scenario = scenario(runway(4000))
    expect(() => sim.createPlane()).toThrow('no suitable')
    sim.context.scenario = scenario(runway(12000, 0))
    expect(() => sim.createPlane()).toThrow('no suitable')
    expect(sim.context.planes).toEqual([])
  } finally {
    sim.dispose()
  }
})

it('checks modeled stopping distance as well as runway dimensions', () => {
  const profile = aircraftProfile('B738')
  expect(
    runwaySuitabilityIssue(profile, runway(6000), 'landing', {
      ...profile.landing,
      minimumRunwayFeet: 6000,
    })
  ).toContain('insufficient landing distance')
  expect(
    runwaySuitabilityIssue(aircraftProfile('A319'), runway(5118), 'landing')
  ).toBeUndefined()
})

it.each(['lineup', 'takeoff'] as const)(
  'rejects %s on an unsuitable assigned runway without changing authority',
  (type) => {
    const p = new Plane({ aircraft: 'B787' }),
      s = scenario()
    try {
      initialize(p, s, 'departure')
      planeMove(p, 1)
      p.execute({
        type: 'command',
        action: { type: 'release' },
        scenario: s,
        now: 1,
      })
      p.runway = runway(5118)
      const before = p.operations
      expect(() =>
        p.execute({ type: 'command', action: { type }, scenario: s, now: 2 })
      ).toThrow('B787 takeoff minimum')
      expect(p.operations).toEqual(before)
      expect(p.motion.PHASE).toBe('Hold')
      expect(p.speed).toBe(0)
    } finally {
      p.dispose()
    }
  }
)

it('rejects approach and LAND clearances for an unsuitable runway before changing the actor', () => {
  const p = new Plane({ aircraft: 'B787' }),
    r = runway(5118),
    s = scenario(r)
  try {
    p.airp_dest = 'TEST'
    p.setCurrentAltitudeFeet(3000)
    p.setCurrentSpeedKts(180)
    const before = p.operations
    expect(() =>
      p.execute({
        type: 'command',
        action: { type: 'approach', runway: r.name! },
        scenario: s,
        now: 0,
      })
    ).toThrow('B787 landing minimum')
    expect(p.operations).toEqual(before)
    expect(p.navigation.approach).toBeUndefined()
    final(p, r)
    const navigation = p.navigation
    expect(() =>
      p.execute({
        type: 'command',
        action: { type: 'land' },
        scenario: s,
        now: 0,
      })
    ).toThrow('B787 landing minimum')
    expect(p.operations.clearance.permissions.landing).toBe(false)
    expect(p.navigation).toEqual(navigation)
  } finally {
    p.dispose()
  }
})

it.each([RouteType.SID, RouteType.STAR])(
  'rejects a %s runway assignment that is unsuitable for the type',
  (type) => {
    const p = new Plane({ aircraft: 'B787' }),
      r = runway(5118),
      s = scenario(r),
      procedure = route(type, r)
    try {
      s.atsRoutes = [procedure]
      p.setCurrentAltitudeFeet(3000)
      p.setCurrentSpeedKts(180)
      expect(() =>
        p.execute({
          type: 'command',
          action: { type: 'procedure', name: procedure.name! },
          scenario: s,
          now: 0,
        })
      ).toThrow('B787')
      expect(p.navigation.steps).toEqual([])
    } finally {
      p.dispose()
    }
  }
)

it('rejects unsuitable pre-handoff coordination atomically', () => {
  const p = new Plane({ aircraft: 'B787' }),
    s = scenario(),
    short = runway(5118, 148, '05')
  try {
    initialize(p, s)
    s.runways.push(short)
    const before = p.operations,
      navigation = p.navigation
    expect(() =>
      p.execute({
        type: 'coordinate',
        amendment: { expectedRevision: 1, runway: '05' },
        scenario: s,
        now: 1,
      })
    ).toThrow('B787 landing minimum')
    expect(p.operations).toEqual(before)
    expect(p.navigation).toEqual(navigation)
  } finally {
    p.dispose()
  }
})

it.each(AIRCRAFT_TYPES)(
  'lands %s using its own speed and rollout model',
  (type) => {
    const p = new Plane({ aircraft: type }),
      r = runway(type === 'A319' ? 5118 : 10000),
      s = scenario(r)
    try {
      final(p, r)
      p.execute({
        type: 'command',
        action: { type: 'land' },
        scenario: s,
        now: 0,
      })
      expect(p.speed_target).toBe(aircraftProfile(type).landingSpeedKnots)
      for (
        let seconds = 0;
        seconds < 180 && p.motion.PHASE !== 'Completed';
        seconds += 1
      )
        planeMove(p, 1)
      expect(p.motion.PHASE).toBe('Completed')
      expect(p.fl).toBe(0)
      expect(p.speed).toBe(0)
    } finally {
      p.dispose()
    }
  }
)

it('rotates an A319 within a suitable 5118-ft runway using its ground acceleration', () => {
  const p = new Plane({ aircraft: 'A319' }),
    s = scenario(runway(5118))
  try {
    initialize(p, s, 'departure')
    planeMove(p, 1)
    p.execute({
      type: 'command',
      action: { type: 'release' },
      scenario: s,
      now: 1,
    })
    p.execute({
      type: 'command',
      action: { type: 'takeoff' },
      scenario: s,
      now: 1,
    })
    for (let seconds = 0; seconds < 90 && p.motion.GROUND; seconds++)
      planeMove(p, 1)
    expect(p.motion.GROUND).toBe(false)
    expect(p.speed).toBeGreaterThanOrEqual(130)
    expect(p.getLatLon().distanceTo(new LatLon(0, 0))).toBeLessThan(
      s.runways[0].strip_length! * 0.3048
    )
  } finally {
    p.dispose()
  }
})

it('schedules only compatible aircraft types for each assigned local runway', () => {
  const s = scenario(runway(5118)),
    sim = new Simulation({ random: () => 0.5 })
  try {
    s.atsRoutes = [
      route(RouteType.SID, s.runways[0]),
      route(RouteType.STAR, s.runways[0]),
    ]
    s.remoteAirports = [{ icao: 'REMOTE', latitude: 0, longitude: 20 }]
    const options = flightOptions(s)
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) {
      expect(option.aircraftTypes).toEqual(['A319'])
      expect(makeFlight(option, 2, 0, 600, 1, () => 0.5).aircraft).toBe('A319')
    }
    sim.context.scenario = s
    sim.startTraffic(1)
    expect(
      sim.context.traffic.flights.every((f) => f.aircraft === 'A319')
    ).toBe(true)
    expect(sim.context.planes.length).toBeGreaterThan(0)
    expect(sim.context.planes.every((p) => p.aircraft === 'A319')).toBe(true)
  } finally {
    sim.dispose()
  }
})
