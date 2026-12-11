import { planeAdvance2NextStep } from '../../navigation/guidance'
import { Plane, planeMove } from '../../entities/Plane'
import { Airport } from '../../entities/Airport'
import { Scenario } from '../../entities/Scenario'
import { Runway } from '../../entities/Runway'
import { AtsRoute, RouteType, Step, StepType } from '../../entities/AtsRoute'
import { Coordinate } from '../../valueObjects/Coordinate'
import { Waypoint } from '../../entities/Waypoint'
const fixture = () => {
  const plane = new Plane(),
    scenario = new Scenario()
  const fix = Object.assign(new Waypoint(), {
    name: 'LIMIT',
    label: 'LIMIT',
    latitude: 0,
    longitude: 0,
  })
  scenario.waypoints.LIMIT = fix
  const route = Object.assign(new AtsRoute(), {
    icao: 'TEST',
    name: 'STAR1',
    type: RouteType.STAR,
    legs: [
      Object.assign(new Step(), {
        identifier: 'LIMIT',
        type: StepType.TF,
        coordinate: new Coordinate(0, 0),
      }),
    ],
  })
  const runway = Object.assign(new Runway(), {
    icao: 'TEST',
    name: '09',
    heading: { degrees: 90 },
    strip_length: 10000,
    strip_width: 148,
    thresholdCrossingFeet: 50,
    elevationFeet: -100,
    takeoff: true,
    landing: true,
    coordinate1: new Coordinate(0, 0),
  })
  scenario.runways = [runway]
  scenario.atsRoutes = [route]
  const fallback = {
    fix: 'LIMIT',
    coordinate: new Coordinate(0, 0),
    inbound: 90,
    direction: 'L' as const,
    altitude: 3000,
    legMinutes: 1,
  }
  plane.execute({
    type: 'flight',
    flight: {
      direction: 'arrival',
      origin: 'REMOTE',
      destination: 'TEST',
      route,
      runway,
      now: 0,
      groundDuration: 60,
      altitude: 3000,
      speed: 180,
      position: new Coordinate(0, -0.05),
      heading: 90,
      fallback,
    },
  })
  return { plane, scenario, route, runway, fallback }
}
it('coordinates immediately without granting local authority and rejects stale amendments atomically', () => {
  const { plane, scenario, fallback } = fixture()
  try {
    const amend = {
      expectedRevision: 1,
      altitude: 4000,
      speed: 200,
      fallback: { ...fallback, altitude: 4000 },
    }
    plane.execute({ type: 'coordinate', amendment: amend, scenario, now: 10 })
    expect(plane.fl_target).toBe(4000)
    expect(plane.speed_target).toBe(200)
    expect(plane.control).toBe('enroute')
    const before = plane.motion
    expect(() =>
      plane.execute({
        type: 'coordinate',
        amendment: { ...amend, speed: 250 },
        scenario,
        now: 11,
      })
    ).toThrow('changed')
    expect(plane.operations).toEqual(before.operations)
    expect(plane.speed_target).toBe(200)
    expect(() =>
      plane.execute({
        type: 'command',
        action: { type: 'heading', heading: 180 },
        scenario,
        now: 12,
      })
    ).toThrow('another frequency')
  } finally {
    plane.dispose()
  }
})
it('enters exactly the pre-cleared timed hold and keeps moving without onward clearance', () => {
  const { plane } = fixture()
  try {
    for (let i = 0; i < 80; i++) planeMove(plane, 2)
    expect(plane.operations.clearance.status).toBe('holding')
    expect(plane.navigation.steps[0]).toMatchObject({
      type: 'HM',
      identifier: 'LIMIT',
      legMinutes: 1,
      turn_direction: 'L',
    })
    expect(plane.navigation.holding.holding).toBe(true)
    const position = plane.getCoordinate()
    planeMove(plane, 2)
    expect(plane.getCoordinate()).not.toEqual(position)
    expect(plane.fl_target).toBe(3000)
  } finally {
    plane.dispose()
  }
})
it.each(['direct', 'procedure'] as const)(
  'internally holds the last cleared fix after an unanswered ATC %s instruction',
  (type) => {
    const { plane, scenario, fallback } = fixture()
    try {
      plane.control = 'local'
      scenario.publishedHolds = [fallback]
      plane.execute({
        type: 'command',
        action:
          type === 'direct'
            ? { type, waypoint: 'LIMIT' }
            : { type, name: 'STAR1' },
        scenario,
        now: 0,
      })
      expect(plane.operations.clearance.fallback?.fix).toBe('LIMIT')
      for (let i = 0; i < 80; i++) planeMove(plane, 2)
      expect(plane.operations.clearance.status).toBe('holding')
      expect(plane.navigation.holding.holding).toBe(true)
      expect(
        plane.navigation.steps.some((step) => step.type === StepType.HM)
      ).toBe(true)
    } finally {
      plane.dispose()
    }
  }
)
it('has read-only facade state, explicit contact at zero MSL, and runway elevation on ground', () => {
  const { plane } = fixture()
  try {
    expect(() => {
      plane.navigation.index = 77
    }).toThrow()
    expect(() => {
      plane.operations.clearance.permissions.takeoff = true
    }).toThrow()
    plane.setCurrentAltitudeFeet(0)
    expect(plane.motion.GROUND).toBe(false)
    plane.setGroundContact(true, -100)
    expect(plane.fl).toBe(-100)
    expect(plane.motion.contact).toBe('ground')
  } finally {
    plane.dispose()
  }
})
it('requires transfer readiness and independent runway authority after a ground timer', () => {
  const { plane, scenario, runway, route, fallback } = fixture()
  try {
    plane.execute({
      type: 'flight',
      flight: {
        direction: 'departure',
        origin: 'TEST',
        destination: 'REMOTE',
        route: Object.assign(new AtsRoute(), route, { type: RouteType.SID }),
        runway,
        now: 0,
        groundDuration: 10,
        altitude: 3000,
        speed: 180,
        position: new Coordinate(0, 0),
        heading: 90,
        fallback,
      },
    })
    expect(plane.control).toBe('tower')
    expect(plane.operations.handoff?.offered).toBe(false)
    planeMove(plane, 10)
    expect(plane.motion.PHASE).toBe('Hold')
    expect(plane.operations.handoff?.offered).toBe(true)
    plane.execute({
      type: 'coordinate',
      amendment: { expectedRevision: 1, altitude: 4000, speed: 200 },
      scenario,
      now: 10,
    })
    planeMove(plane, 1)
    expect(plane.operations.handoff?.offered).toBe(true)
    expect(plane.fl).toBe(-100)
    expect(plane.speed).toBe(0)
    plane.execute({
      type: 'command',
      action: { type: 'release' },
      scenario,
      now: 10,
    })
    planeMove(plane, 60)
    expect(plane.speed).toBe(0)
    plane.execute({
      type: 'command',
      action: { type: 'lineup' },
      scenario,
      now: 70,
    })
    expect(plane.motion.PHASE).toBe('LinedUp')
    planeMove(plane, 30)
    expect(plane.speed).toBe(0)
    plane.execute({
      type: 'command',
      action: { type: 'takeoff' },
      scenario,
      now: 100,
    })
    for (let i = 0; i < 60; i++) planeMove(plane, 2)
    expect(plane.motion.GROUND).toBe(false)
    expect(plane.fl).toBeGreaterThan(-100)
    expect(plane.fl_target).toBe(4000)
  } finally {
    plane.dispose()
  }
})
it('rejects a route amendment that strands the existing handoff fix atomically', () => {
  const { plane, scenario, route, fallback } = fixture()
  try {
    plane.execute({
      type: 'coordinate',
      amendment: { expectedRevision: 1, fix: 'LIMIT' },
      scenario,
      now: 0,
    })
    const replacement = Object.assign(new AtsRoute(), route, {
      name: 'STAR2',
      legs: [Object.assign(new Step(), route.legs[0], { identifier: 'OTHER' })],
    })
    const before = plane.motion
    expect(() =>
      plane.execute({
        type: 'coordinate',
        amendment: {
          expectedRevision: 2,
          route: replacement,
          fallback: { ...fallback, fix: 'OTHER' },
        },
        scenario,
        now: 1,
      })
    ).toThrow('Handoff fix must be on the coordinated route')
    expect(plane.operations).toEqual(before.operations)
    expect(plane.navigation).toEqual(before.navigation)
  } finally {
    plane.dispose()
  }
})
it('requires an incoming zero-MSL handoff level to be reached before offering release', () => {
  const { plane, scenario } = fixture()
  try {
    plane.execute({
      type: 'coordinate',
      amendment: { expectedRevision: 1, altitude: 0 },
      scenario,
      now: 0,
    })
    planeMove(plane, 1)
    expect(plane.operations.handoff?.offered).toBe(false)
    plane.setCurrentAltitudeFeet(0)
    planeMove(plane, 1)
    expect(plane.operations.handoff?.offered).toBe(true)
    expect(plane.motion.GROUND).toBe(false)
  } finally {
    plane.dispose()
  }
})
it('rejects landing without an active approach despite the training profile', () => {
  const { plane, scenario } = fixture()
  try {
    plane.control = 'local'
    expect(() =>
      plane.execute({
        type: 'command',
        action: { type: 'land' },
        scenario,
        now: 0,
      })
    ).toThrow('active approach')
    expect(plane.operations.clearance.permissions.landing).toBe(false)
  } finally {
    plane.dispose()
  }
})
it('retargets numeric regions through actor clearance events without teleporting motion', () => {
  const { plane, scenario } = fixture()
  try {
    plane.control = 'local'
    plane.setTargetAltitudeFeet(5000)
    plane.setSpeedKts(250)
    plane.turnToHeading(180, 'R')
    plane.execute({
      type: 'command',
      action: { type: 'altitude', feet: 2000 },
      scenario,
      now: 0,
    })
    plane.execute({
      type: 'command',
      action: { type: 'speed', knots: 150 },
      scenario,
      now: 0,
    })
    plane.execute({
      type: 'command',
      action: { type: 'heading', heading: 0, direction: 'L' },
      scenario,
      now: 0,
    })
    expect(plane.fl).toBe(3000)
    expect(plane.speed).toBe(180)
    expect(plane.heading).toBe(90)
    expect(plane.actor.getSnapshot().value).toMatchObject({
      Vertical: 'Descending',
      Speed: 'Decelerating',
      Horizontal: 'Turning Left',
    })
    planeMove(plane, 2)
    expect(plane.fl).toBeGreaterThan(2000)
    expect(plane.speed).toBeGreaterThan(150)
  } finally {
    plane.dispose()
  }
})

it.each(['direct', 'hold'] as const)(
  'hands a departure to enroute ATC without a full remote plan and completes local flight only at the %s release fix',
  (mode) => {
    const { plane, scenario, route, runway } = fixture()
    try {
      plane.execute({
        type: 'flight',
        flight: {
          direction: 'departure',
          origin: 'TEST',
          destination: 'REMOTE',
          route: Object.assign(new AtsRoute(), route, { type: RouteType.SID }),
          runway,
          now: 0,
          groundDuration: 0,
          altitude: 5000,
          speed: 180,
          position: new Coordinate(0, -0.05),
          heading: 90,
        },
      })
      plane.setGroundContact(false)
      plane.setCurrentSpeedKts(180)
      plane.setSpeedKts(180)
      plane.setCurrentAltitudeFeet(5000)
      plane.setTargetAltitudeFeet(5000)
      plane.control = 'local'
      plane.execute({
        type: 'command',
        action:
          mode === 'hold'
            ? { type: 'hold', waypoint: 'LIMIT', radial: 90 }
            : { type: 'direct', waypoint: 'LIMIT' },
        scenario,
        now: 0,
      })
      expect(plane.operations.plan?.complete).toBe(false)
      planeMove(plane, 2)
      expect(plane.motion.PHASE).not.toBe('Completed')
      plane.execute({
        type: 'command',
        action: { type: 'handoff', station: 'ATC' },
        scenario,
        now: 2,
      })
      expect(plane.operations.responsibility).toBe('transferred')
      expect(plane.control).toBe('enroute')
      planeMove(plane, 2)
      expect(plane.motion.PHASE).not.toBe('Completed')
      for (let seconds = 0; seconds < 80; seconds += 2) planeMove(plane, 2)
      expect(plane.motion.PHASE).toBe('Completed')
      expect(plane.operations.issue).toBeUndefined()
    } finally {
      plane.dispose()
    }
  }
)

it('still rejects transfer of an unresolved arrival plan', () => {
  const { plane, scenario } = fixture()
  try {
    plane.control = 'local'
    expect(() =>
      plane.execute({
        type: 'command',
        action: { type: 'handoff', station: 'ATC' },
        scenario,
        now: 0,
      })
    ).toThrow('unresolved IFR plan')
  } finally {
    plane.dispose()
  }
})

it('rejects an incoming release level below the STAR minimum or airport MSA atomically', () => {
  const { plane, scenario, route } = fixture()
  try {
    scenario.airports = [
      Object.assign(new Airport(), {
        icao: 'TEST',
        minimumSectorAltitudeFeet: 8800,
      }),
    ]
    const constrained = Object.assign(new AtsRoute(), route, {
      legs: route.legs.map((step) =>
        Object.assign(new Step(), step, {
          altitude_constraint: 2,
          altitude_1: 9000,
        })
      ),
    })
    const before = plane.operations
    for (const altitude of [8500, 8800, 8999])
      expect(() =>
        plane.execute({
          type: 'coordinate',
          amendment: {
            expectedRevision: 1,
            altitude,
            fix: 'LIMIT',
            route: constrained,
          },
          scenario,
          now: 0,
        })
      ).toThrow('STAR fix limits or airport MSA')
    expect(plane.operations).toEqual(before)
  } finally {
    plane.dispose()
  }
})

it('offers arrival release only at or above the published floor even inside the normal 500-foot handoff tolerance', () => {
  const { plane, scenario, route, runway } = fixture()
  try {
    plane.execute({
      type: 'flight',
      flight: {
        direction: 'arrival',
        origin: 'REMOTE',
        destination: 'TEST',
        route,
        runway,
        now: 0,
        groundDuration: 0,
        altitude: 9000,
        speed: 180,
        handoffFix: 'LIMIT',
        handoffMinimumAltitude: 9000,
        position: new Coordinate(0, -0.005),
        heading: 90,
      },
    })
    plane.setCurrentAltitudeFeet(8999)
    planeMove(plane, 0.01)
    expect(plane.operations.handoff?.offered).toBe(false)
    plane.execute({
      type: 'command',
      action: { type: 'release' },
      scenario,
      now: 0,
    })
    expect(plane.operations.handoff?.readyRequested).toBe(true)
    expect(plane.control).toBe('enroute')
    expect(plane.pilotRadio.awaitingCheckIn).toBe(false)
    plane.setCurrentAltitudeFeet(9000)
    planeMove(plane, 0.01)
    expect(plane.operations.handoff?.offered).toBe(true)
    expect(plane.operations.handoff?.accepted).toBe(false)
    expect(plane.control).toBe('enroute')
    // The coordinated minimum still gates an early transfer after its delay.
    plane.setCurrentAltitudeFeet(8999)
    planeMove(plane, 120)
    expect(plane.control).toBe('enroute')
    plane.setCurrentAltitudeFeet(9000)
    planeMove(plane, 0.01)
    expect(plane.pilotRadio.awaitingCheckIn).toBe(true)
    expect(plane.control).toBe('local')
  } finally {
    plane.dispose()
  }
})

it('pre-accepts a tower departure without granting runway authority or radio contact before Hold', () => {
  const { plane, scenario, route, runway, fallback } = fixture()
  try {
    plane.execute({
      type: 'flight',
      flight: {
        direction: 'departure',
        origin: 'TEST',
        destination: 'REMOTE',
        route: Object.assign(new AtsRoute(), route, { type: RouteType.SID }),
        runway,
        now: 0,
        groundDuration: 10,
        altitude: 3000,
        speed: 180,
        position: new Coordinate(0, 0),
        heading: 90,
        fallback,
      },
    })
    plane.execute({
      type: 'command',
      action: { type: 'release' },
      scenario,
      now: 0,
    })
    expect(plane.control).toBe('tower')
    expect(plane.operations.handoff?.readyRequested).toBe(true)
    expect(plane.operations.handoff?.accepted).toBe(false)
    expect(() =>
      plane.execute({
        type: 'command',
        action: { type: 'heading', heading: 180 },
        scenario,
        now: 0,
      })
    ).toThrow('another frequency')
    planeMove(plane, 9)
    expect(plane.control).toBe('tower')
    planeMove(plane, 1)
    expect(plane.control).toBe('tower')
    for (let t = 10; t < 119; t++) planeMove(plane, 1)
    expect(plane.control).toBe('tower')
    planeMove(plane, 1)
    expect(plane.control).toBe('local')
    expect(plane.operations.handoff).toMatchObject({
      offered: true,
      accepted: true,
      offeredAt: 10,
      readyAt: 120,
      readyRequested: false,
    })
    expect(plane.pilotRadio.awaitingCheckIn).toBe(true)
    expect(plane.operations.clearance.permissions.takeoff).toBe(false)
    expect(plane.speed).toBe(0)
  } finally {
    plane.dispose()
  }
})
it('accepts REL immediately after the arrival has passed its handoff fix', () => {
  const { plane, scenario, runway, route } = fixture()
  try {
    const extended = Object.assign(new AtsRoute(), route, {
      legs: [
        route.legs[0],
        Object.assign(new Step(), {
          identifier: 'NEXT',
          type: StepType.TF,
          coordinate: new Coordinate(0, 0.3),
        }),
      ],
    })
    plane.execute({
      type: 'flight',
      flight: {
        direction: 'arrival',
        origin: 'REMOTE',
        destination: 'TEST',
        route: extended,
        runway,
        now: 0,
        groundDuration: 0,
        altitude: 10000,
        speed: 220,
        position: new Coordinate(0, 0),
        heading: 90,
        handoffFix: 'LIMIT',
      },
    })
    planeAdvance2NextStep(plane)
    planeAdvance2NextStep(plane)
    plane.setCoordinate(new Coordinate(0, 0.1))
    plane.execute({
      type: 'command',
      action: { type: 'release' },
      scenario,
      now: 0,
    })
    expect(plane.control).toBe('local')
    expect(plane.operations.handoff?.readyRequested).toBe(false)
  } finally {
    plane.dispose()
  }
})
