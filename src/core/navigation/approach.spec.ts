import { AircraftDraft } from '../fsm/plane/draft'
import { approachAltitude } from '../fsm/plane/approach'
import { Simulation } from '../Simulation'
import { seededRandom } from '../SimulationClock'
import { makeScenarioGateway } from '../../infrastructure/navdata/plainTextGateway/Scenario'
import { approachAvailability, goAround } from './approach'
import { RouteType, Step, StepType, AtsRoute } from '../entities/AtsRoute'
import { Coordinate } from '../valueObjects/Coordinate'
import { parseRadio } from '../commands'
import { Scenario } from '../entities/Scenario'
import { Airport } from '../entities/Airport'
import { Runway } from '../entities/Runway'
import { Waypoint } from '../entities/Waypoint'
import { LatLon } from '../../helpers/latlon'
import { AIRCRAFT_TYPES, aircraftProfile } from '../aircraft-types'
import { headingDifference } from '../motion'
let scenery: Scenario
beforeAll(async () => {
  scenery = await makeScenarioGateway().loadScenarioByName('ROME')
}, 20000)
const setup = (name: string) => {
  const sim = new Simulation({ random: seededRandom(42) })
  sim.installScenario(scenery)
  for (const runway of scenery.runways) runway.landing = true
  const route = scenery.atsRoutes.find(
    (r) => r.type === RouteType.FINAL && r.name === name
  )!
  const plane = sim.createPlane()
  plane.airp_dest = route.icao
  plane.setCoordinate(route.legs[0].coordinate!)
  plane.setCurrentAltitudeFeet(route.legs[0].altitude_1!)
  plane.setCurrentSpeedKts(180)
  plane.setCurrentHeadingDegrees(
    new LatLon(plane.latitude, plane.longitude).bearingTo(
      new LatLon(
        route.legs[1].coordinate!.getLatitude(),
        route.legs[1].coordinate!.getLongitude()
      )
    )
  )
  sim.applyCommand({
    planeId: plane.id,
    action: { type: 'approach', runway: route.runwayName!, procedure: name },
  })
  return { sim, plane, route }
}
it('audits available and unsupported approaches, including runway vertical data and MAP boundary', () => {
  const options = approachAvailability(scenery)
  expect(options.find((o) => o.name === 'I16RY')).toMatchObject({
    available: true,
    kind: 'ILS',
  })
  expect(options.find((o) => o.name === 'R34R')).toMatchObject({
    available: true,
    kind: 'RNAV',
  })
  expect(options.find((o) => o.name === 'I16C')).toMatchObject({
    available: false,
    issue: expect.stringMatching(/CD.*reference navaid/),
  })
  const runway = scenery.runways.find(
    (r) => r.icao === 'LIRF' && r.name === '16R'
  )!
  expect([
    runway.elevationFeet,
    runway.glideAngle,
    runway.thresholdCrossingFeet,
    runway.ilsFrequency,
  ]).toEqual([7, 3, 57, 109.75])
  expect(
    scenery.atsRoutes.find(
      (r) => r.name === 'I16RY' && r.type === RouteType.FINAL
    )?.mapFixName
  ).toBe('RW16R')
})
it.each(['I16RY', 'I15-U', 'I15-X'])(
  'lands %s at the assigned runway elevation after separate LAND clearance',
  (name) => {
    const { sim, plane } = setup(name)
    try {
      sim.applyCommand({ planeId: plane.id, action: { type: 'land' } })
      for (let seconds = 0; seconds < 1800; seconds += 2) {
        sim.tick(2)
        if (
          plane.navigation.approach?.phase === 'missed' ||
          plane.motion.PHASE === 'Completed'
        )
          break
      }
      expect(plane.navigation.approach?.reason).toBeUndefined()
      expect(plane.motion.PHASE).toBe('Completed')
      expect(plane.fl).toBe(plane.runway!.elevationFeet)
      expect(plane.motion.contact).toBe('ground')
    } finally {
      sim.dispose()
    }
  }
)
it.each(['I16RY', 'I25', 'I34L', 'I34R', 'R34C', 'R34R', 'I15-U', 'I15-X'])(
  'flies %s to final then automatically executes only its published missed path at MAP',
  (name) => {
    const { sim, plane } = setup(name)
    try {
      let captured = false,
        missed = false
      for (let seconds = 0; seconds < 1200; seconds += 2) {
        sim.tick(2)
        captured ||= plane.navigation.approach?.verticalCaptured ?? false
        if (plane.navigation.approach?.phase === 'missed') {
          missed = true
          break
        }
      }
      expect(plane.navigation.issue).toBeUndefined()
      expect(captured).toBe(true)
      expect(missed).toBe(true)
      expect(plane.motion.PHASE).toBe('Missed')
      for (
        let seconds = 0;
        seconds < 2000 &&
        !plane.navigation.holding.holding &&
        !plane.navigation.completed;
        seconds += 2
      )
        sim.tick(2)
      expect(plane.navigation.issue).toBeUndefined()
      expect(
        plane.navigation.holding.holding || plane.navigation.completed
      ).toBe(true)
      expect(plane.fl).toBeGreaterThanOrEqual(1500)
    } finally {
      sim.dispose()
    }
  }
)
it('keeps the remaining final path before the missed turn on early GA, climbs and preserves runway assignment', () => {
  const { sim, plane } = setup('I16RY')
  try {
    sim.tick(2)
    const map =
      plane.navigation.steps[plane.navigation.approach!.mapIndex].identifier
    const altitude = plane.fl
    goAround(plane)
    expect(
      plane.navigation.steps.findIndex((step) => step.identifier === map)
    ).toBeLessThan(plane.navigation.approach!.missedStartIndex)
    expect(plane.fl_target).toBeGreaterThanOrEqual(altitude)
    expect(plane.runway?.name).toBe('16R')
    expect(() => goAround(plane)).toThrow('active final')
    sim.tick(2)
    expect(plane.navigation.target).toBeDefined()
  } finally {
    sim.dispose()
  }
})
it('selects a named transition and refuses ambiguity, unsupported legs and closed runways atomically', () => {
  const { sim, plane } = setup('R34R')
  try {
    const nav = plane.navigation
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'approach', runway: '34R' },
      })
    ).toThrow('Select approach')
    expect(plane.navigation).toEqual(nav)
    plane.airp_dest = 'LIRF'
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'approach', runway: '16C', procedure: 'I16C' },
      })
    ).toThrow('No executable')
    expect(plane.navigation).toEqual(nav)
    const transition = scenery.atsRoutes.find(
      (r) =>
        r.type === RouteType.APPTR &&
        r.name === 'I16RY' &&
        r.type_number === 'EXAMA'
    )!
    plane.setCoordinate(transition.legs[0].coordinate!)
    plane.setCurrentAltitudeFeet(5000)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: '16R',
        procedure: 'I16RY',
        transition: 'EXAMA',
      },
    })
    expect(plane.navigation.steps[0].identifier).toBe('EXAMA')
    expect(plane.navigation.approach?.transition).toBe('EXAMA')
    expect(() => goAround(plane)).toThrow('active final')
    const current = plane.navigation
    plane.runway!.landing = false
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'approach', runway: '16R', procedure: 'I16RY' },
      })
    ).toThrow('available')
    expect(plane.navigation).toEqual(current)
  } finally {
    sim.dispose()
  }
})
it('parses explicit approach/transition without swallowing the next flight instruction', () => {
  const parsed = parseRadio('TST1 C 16R APP I16RY VIA EXAMA S180 F050')
  expect(parsed).toMatchObject({
    type: 'aircraft',
    actions: [
      {
        action: {
          type: 'approach',
          runway: '16R',
          procedure: 'I16RY',
          transition: 'EXAMA',
        },
      },
      { action: { type: 'speed', knots: 180 } },
      { action: { type: 'altitude', feet: 5000 } },
    ],
  })
  expect(parseRadio('TST1 C 16R H180')).toMatchObject({
    type: 'aircraft',
    actions: [
      { action: { type: 'approach', runway: '16R' } },
      { action: { type: 'heading', heading: 180 } },
    ],
  })
})

it('honors altitude/vector overrides and resets approach ownership on lateral replacement', () => {
  const { sim, plane } = setup('I16RY')
  try {
    sim.tick(2)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 3000 },
    })
    sim.tick(2)
    expect(plane.navigation.approach?.verticalCaptured).toBe(false)
    expect(plane.fl_target).toBe(3000)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'heading', heading: 90 },
    })
    expect(plane.navigation.approach).toBeUndefined()
    expect(plane.navigation.mode).toBe('vector')
  } finally {
    sim.dispose()
  }
})
it('goes missed on closure during final and does not capture a glideslope from far above', () => {
  const { sim, plane } = setup('I16RY')
  try {
    sim.tick(2)
    plane.runway!.landing = false
    sim.tick(2)
    expect(plane.navigation.approach).toMatchObject({
      phase: 'missed',
      reason: 'Arrival runway closed',
    })
  } finally {
    sim.dispose()
  }
  const high = setup('I16RY')
  try {
    high.plane.setCurrentAltitudeFeet(5000)
    high.sim.tick(2)
    expect(high.plane.navigation.approach?.verticalCaptured).toBe(false)
  } finally {
    high.sim.dispose()
  }
})
it('still suspends final descent when the aircraft leaves the resolved final course', () => {
  const { sim, plane } = setup('I15-X')
  try {
    sim.applyCommand({ planeId: plane.id, action: { type: 'land' } })
    for (
      let seconds = 0;
      seconds < 180 && !plane.navigation.approach?.verticalCaptured;
      seconds += 2
    )
      sim.tick(2)
    expect(plane.navigation.approach?.verticalCaptured).toBe(true)
    plane.setCoordinate(new Coordinate(plane.latitude, plane.longitude + 0.02))
    sim.tick(1)
    expect(plane.navigation.approach).toMatchObject({
      verticalCaptured: false,
      reason: 'Final course lost; vertical capture suspended',
    })
  } finally {
    sim.dispose()
  }
})
it.each(['I16RY', 'R34R'])(
  'flies a published transition into %s rather than skipping to final',
  (name) => {
    const { sim, plane, route } = setup(name)
    try {
      const transitionName = name === 'I16RY' ? 'EXAMA' : 'NEVUX'
      const transition = scenery.atsRoutes.find(
        (r) =>
          r.type === RouteType.APPTR &&
          r.name === name &&
          r.type_number === transitionName
      )!
      plane.setCoordinate(transition.legs[0].coordinate!)
      plane.setCurrentAltitudeFeet(transition.legs[0].altitude_1!)
      plane.setCurrentHeadingDegrees(
        new LatLon(plane.latitude, plane.longitude).bearingTo(
          new LatLon(
            transition.legs[1].coordinate!.getLatitude(),
            transition.legs[1].coordinate!.getLongitude()
          )
        )
      )
      sim.applyCommand({
        planeId: plane.id,
        action: {
          type: 'approach',
          runway: route.runwayName!,
          procedure: name,
          transition: transitionName,
        },
      })
      let captured = false
      for (let seconds = 0; seconds < 1600; seconds += 2) {
        sim.tick(2)
        captured ||= plane.navigation.approach?.verticalCaptured ?? false
        if (plane.navigation.approach?.phase === 'missed') break
      }
      expect(plane.navigation.issue).toBeUndefined()
      expect(captured).toBe(true)
      expect(plane.navigation.approach?.phase).toBe('missed')
    } finally {
      sim.dispose()
    }
  }
)
it('does not silently drop an invalid APP/VIA qualifier and clear a different approach', () => {
  expect(parseRadio('TST1 C 16R APP WAYTOOLONGAPPROACHNAME')).toMatchObject({
    type: 'aircraft',
    actions: [],
    error: expect.any(String),
  })
})

it('holds below entry altitude and reports leaving level when the slope is captured', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    plane.setCurrentAltitudeFeet(1800)
    plane.setTargetAltitudeFeet(500)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: route.runwayName!,
        procedure: route.name,
      },
    })
    sim.tick(2)
    expect(plane.fl).toBe(1800)
    let reported = false
    for (let seconds = 0; seconds < 600; seconds += 2) {
      const messages = sim.tick(2).communications
      reported =
        messages.some(
          (c) =>
            c.kind === 'report' && c.text.includes('cleared for the approach')
        ) || reported
      if (plane.navigation.approach?.verticalCaptured && reported) break
    }
    expect(plane.navigation.approach?.verticalCaptured).toBe(true)
    reported =
      sim
        .tick(2)
        .communications.some(
          (c) =>
            c.kind === 'report' && c.text.includes('cleared for the approach')
        ) || reported
    expect(reported).toBe(true)
  } finally {
    sim.dispose()
  }
})

it('waits for confirmation before reversing toward the initial fix and accepts a correction', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const origin = entry.destinationPoint(18520, 180)
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(180)
    const nav = plane.navigation
    const action = {
      type: 'approach' as const,
      runway: route.runwayName!,
      procedure: route.name,
    }
    sim.applyCommand({ planeId: plane.id, action })
    expect(plane.navigation).toEqual(nav)
    expect(plane.pilotRadio.turnQuestion).toContain('inbound to')
    sim.applyCommand({ planeId: plane.id, action: { type: 'confirm' } })
    expect(plane.navigation).not.toBe(nav)
    expect(plane.pilotRadio.pendingApproach).toBeUndefined()
    sim.applyCommand({ planeId: plane.id, action })
    sim.applyCommand({ planeId: plane.id, action: { type: 'correction' } })
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'heading', heading: 90 },
    })
    expect(plane.navigation.mode).toBe('vector')
    expect(plane.pilotRadio.pendingApproach).toBeUndefined()
    expect(parseRadio('TST1 CORRECTION')).toMatchObject({
      actions: [],
      error: expect.any(String),
    })
  } finally {
    sim.dispose()
  }
})

it('calculates descent to the initial fix from above and reports leaving its level', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const origin = entry.destinationPoint(18520, 343)
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
    const altitude = route.legs[0].altitude_1!
    plane.setCurrentAltitudeFeet(altitude + 3000)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: route.runwayName!,
        procedure: route.name,
      },
    })
    const messages = sim.tick(2).communications
    expect(plane.fl).toBeLessThan(altitude + 3000)
    expect(
      messages.some(
        (c) =>
          c.kind === 'report' && c.text.includes('cleared for the approach')
      )
    ).toBe(true)
    for (
      let seconds = 0;
      seconds < 300 && plane.navigation.index === 0;
      seconds += 2
    )
      sim.tick(2)
    expect(Math.abs(plane.fl - altitude)).toBeLessThanOrEqual(500)
    expect(plane.navigation.issue).toBeUndefined()
  } finally {
    sim.dispose()
  }
})

const highProfile = (loss = 8000, distanceNm = 2) => {
  const fixture = setup('I16RY')
  const { sim, plane, route } = fixture
  sim.applyCommand({
    planeId: plane.id,
    action: { type: 'heading', heading: 163 },
  })
  const entry = new LatLon(
    route.legs[0].coordinate!.getLatitude(),
    route.legs[0].coordinate!.getLongitude()
  )
  const origin = entry.destinationPoint(distanceNm * 1852, 343)
  plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
  plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
  plane.setCurrentSpeedKts(180)
  plane.setSpeedKts(180)
  const targetAltitude =
    route.legs[0].glideAltitude ?? route.legs[0].altitude_1!
  plane.setCurrentAltitudeFeet(targetAltitude + loss)
  plane.setTargetAltitudeFeet(plane.fl)
  return { ...fixture, targetAltitude }
}
const requestApproach = ({
  sim,
  plane,
  route,
}: ReturnType<typeof highProfile>) =>
  sim.applyCommand({
    planeId: plane.id,
    action: {
      type: 'approach',
      runway: route.runwayName!,
      procedure: route.name,
    },
  })

it.each([
  [2500, false],
  [2501, true],
])(
  'refuses an approach only above 2500 ft/min (loss %s over one minute)',
  (loss, refused) => {
    const fixture = highProfile(loss, 3)
    try {
      const revision = fixture.plane.operations.clearance.revision
      requestApproach(fixture)
      expect(!!fixture.plane.pilotRadio.descentRecovery).toBe(refused)
      expect(!!fixture.plane.navigation.approach).toBe(!refused)
      if (refused)
        expect(fixture.plane.operations.clearance.revision).toBe(revision)
    } finally {
      fixture.sim.dispose()
    }
  }
)

it('requests altitude recovery without initiating unissued turns or replacing the existing route', () => {
  const fixture = highProfile()
  const { sim, plane } = fixture
  try {
    const navigation = plane.navigation,
      altitude = plane.fl
    requestApproach(fixture)
    expect(plane.navigation).toEqual(navigation)
    expect(plane.fl_target).toBe(altitude)
    expect(plane.pilotRadio.descentRecovery).toMatchObject({
      fix: fixture.route.legs[0].identifier,
    })
    const messages = []
    for (let seconds = 0; seconds < 40; seconds += 2)
      messages.push(...sim.tick(2).communications)
    expect(
      messages.some(
        (m) =>
          m.kind === 'request' &&
          m.text.includes('UNABLE TO I16RY HIGH ON PROFILE')
      )
    ).toBe(true)
    expect(plane.navigation.orbit).toBeUndefined()
    expect(plane.fl).toBe(altitude)
    expect(() =>
      sim.applyCommand({ planeId: plane.id, action: { type: 'roger' } })
    ).toThrow('requesting instructions')
  } finally {
    sim.dispose()
  }
})

it('flies repeated authorized 360 turns, levels off, finishes the circle and resumes the original approach fix', () => {
  const fixture = highProfile()
  const { sim, plane, targetAltitude } = fixture
  try {
    requestApproach(fixture)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'descentTurns', feet: targetAltitude },
    })
    expect(plane.navigation.mode).toBe('orbit')
    const fix = plane.navigation.steps[0].identifier
    const suspendedIndex = plane.navigation.index
    const reports = []
    // 8000 ft at 2000 ft/min takes two full 120-second circuits.
    for (let seconds = 0; seconds < 180; seconds += 2) {
      reports.push(...sim.tick(2).communications)
      expect(plane.navigation.index).toBe(suspendedIndex)
      expect(plane.navigation.mode).toBe('orbit')
      expect(Math.abs(plane.climb)).toBeLessThanOrEqual(2500)
    }
    expect(plane.navigation.orbit!.completedCircuits).toBe(1)
    for (let seconds = 180; seconds < 242; seconds += 2)
      reports.push(...sim.tick(2).communications)
    expect(plane.fl).toBeCloseTo(targetAltitude)
    expect(plane.navigation.orbit).toBeUndefined()
    expect(plane.navigation.mode).toBe('procedure')
    expect(plane.navigation.steps[plane.navigation.index].identifier).toBe(fix)
    expect(plane.navigation.approach?.procedure).toBe('I16RY')
    expect(plane.pilotRadio.descentRecovery).toBeUndefined()
    expect(reports.some((m) => m.text.includes('Completed 360 turns'))).toBe(
      true
    )
  } finally {
    sim.dispose()
  }
})

it('stays in the full circle after reaching level midway and rejects unsafe levels atomically', () => {
  const fixture = highProfile(3000)
  const { sim, plane, targetAltitude } = fixture
  try {
    requestApproach(fixture)
    const navigation = plane.navigation,
      radio = plane.pilotRadio
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'descentTurns', feet: plane.fl + 100 },
      })
    ).toThrow('lower flight level')
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'descentTurns', feet: plane.fl - 100 },
      })
    ).toThrow('too high')
    expect(plane.navigation).toEqual(navigation)
    expect(plane.pilotRadio.descentRecovery).toEqual(radio.descentRecovery)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'descentTurns', feet: targetAltitude },
    })
    for (let seconds = 0; seconds < 100; seconds += 2) sim.tick(2)
    expect(plane.fl).toBeCloseTo(targetAltitude)
    expect(plane.navigation.mode).toBe('orbit')
    for (let seconds = 100; seconds < 122; seconds += 2) sim.tick(2)
    expect(plane.navigation.mode).toBe('procedure')
    expect(plane.navigation.orbit).toBeUndefined()
  } finally {
    sim.dispose()
  }
})

it('accepts a HOLD and descent instead, requiring a new approach clearance to leave holding', () => {
  const fixture = highProfile()
  const { sim, plane, route, targetAltitude } = fixture
  try {
    requestApproach(fixture)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'hold', waypoint: route.legs[0].identifier, radial: 163 },
    })
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: targetAltitude },
    })
    expect(plane.navigation.mode).toBe('hold')
    expect(plane.navigation.approach).toBeUndefined()
    expect(plane.pilotRadio.descentRecovery).toBeUndefined()
    expect(plane.fl_target).toBe(targetAltitude)
  } finally {
    sim.dispose()
  }
})

it('cancels descent turns with new vectors without resuming the refused approach later', () => {
  const fixture = highProfile()
  const { sim, plane, targetAltitude } = fixture
  try {
    requestApproach(fixture)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'descentTurns', feet: targetAltitude },
    })
    sim.tick(2)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'heading', heading: 270 },
    })
    for (let seconds = 0; seconds < 130; seconds += 2) sim.tick(2)
    expect(plane.navigation.mode).toBe('vector')
    expect(plane.navigation.orbit).toBeUndefined()
    expect(plane.navigation.approach).toBeUndefined()
  } finally {
    sim.dispose()
  }
})

it('requests recovery if a later approach leg becomes too high, and resumes that same leg after turns', () => {
  const fixture = highProfile(1000, 3)
  const { sim, plane, targetAltitude } = fixture
  try {
    requestApproach(fixture)
    sim.tick(2)
    const index = plane.navigation.index
    plane.setCurrentAltitudeFeet(targetAltitude + 3000)
    sim.tick(2)
    expect(plane.pilotRadio.descentRecovery?.resumeIndex).toBe(index)
    expect(plane.navigation.approach?.verticalOverride).toBe(true)
    expect(plane.fl_target).toBe(plane.fl)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'descentTurns', feet: targetAltitude },
    })
    expect(plane.actor.getSnapshot().value).toMatchObject({
      Navigation: 'orbit',
    })
    for (let seconds = 0; seconds < 122; seconds += 2) sim.tick(2)
    expect(plane.navigation.mode).toBe('procedure')
    expect(plane.navigation.index).toBe(index)
    expect(plane.navigation.approach?.verticalOverride).toBe(false)
  } finally {
    sim.dispose()
  }
})

it('alternates an unanswered high-profile request with delay-vector phraseology', () => {
  const fixture = highProfile()
  const { sim, plane } = fixture
  try {
    requestApproach(fixture)
    const messages = []
    for (let seconds = 0; seconds < 70; seconds += 2)
      messages.push(...sim.tick(2).communications)
    const requests = messages.filter((m) => m.kind === 'request')
    expect(requests[0].text).toContain('UNABLE TO I16RY HIGH ON PROFILE')
    expect(
      requests
        .slice(1)
        .some((m) => m.text.includes('REQUEST DELAY VECTORS TO LOSE ALTITUDE'))
    ).toBe(true)
  } finally {
    sim.dispose()
  }
})

it.each(AIRCRAFT_TYPES)(
  'slows %s to initial approach speed for holding and 360 descent recovery',
  (aircraft) => {
    const sim = new Simulation({ random: seededRandom(42) })
    sim.installScenario(scenery)
    for (const runway of scenery.runways) runway.landing = true
    const plane = sim.createPlane(aircraft)
    try {
      plane.setCurrentAltitudeFeet(15000)
      plane.setCurrentSpeedKts(320)
      plane.setSpeedKts(320)
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'descentTurns', feet: 5000 },
      })
      const initialSpeed = aircraftProfile(aircraft).approachSpeedKnots
      expect(plane.speed_target).toBe(initialSpeed)
      expect(plane.operations.clearance.speed).toBe(initialSpeed)
      sim.tick(2)
      expect(plane.speed).toBeLessThan(320)
      expect(plane.speed).toBeGreaterThan(initialSpeed)
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'heading', heading: 163 },
      })
      plane.setCurrentSpeedKts(320)
      plane.setSpeedKts(320)
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'hold', waypoint: 'GONGA', radial: 163 },
      })
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'altitude', feet: 5000 },
      })
      expect(plane.speed_target).toBe(initialSpeed)
      expect(plane.operations.clearance.speed).toBe(initialSpeed)
      sim.tick(2)
      expect(plane.speed).toBeLessThan(320)
    } finally {
      sim.dispose()
    }
  }
)

it.each([
  [-90, 180],
  [90, 180],
  [-90, 250],
  [90, 250],
])(
  'anticipates the final turn from side %s at %s kt without crossing the course or circling',
  (side, speed) => {
    const { sim, plane, route } = setup('I16RY')
    try {
      const entry = new LatLon(
        route.legs[0].coordinate!.getLatitude(),
        route.legs[0].coordinate!.getLongitude()
      )
      const next = new LatLon(
        route.legs[1].coordinate!.getLatitude(),
        route.legs[1].coordinate!.getLongitude()
      )
      const course = entry.bearingTo(next)
      const origin = entry.destinationPoint(
        8 * 1852,
        (course + side + 360) % 360
      )
      plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
      plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
      plane.setCurrentAltitudeFeet(route.legs[0].altitude_1!)
      plane.setCurrentSpeedKts(speed)
      plane.setSpeedKts(speed)
      sim.applyCommand({
        planeId: plane.id,
        action: {
          type: 'approach',
          runway: route.runwayName!,
          procedure: route.name,
        },
      })
      const sign = Math.sign(origin.crossTrackDistanceTo(entry, next))
      let last = plane.heading,
        rotation = 0,
        anticipated = false,
        captured = false,
        overshoot = 0
      for (let seconds = 0; seconds < 400; seconds += 2) {
        sim.tick(2)
        rotation += Math.abs(headingDifference(last, plane.heading))
        last = plane.heading
        const here = new LatLon(plane.latitude, plane.longitude)
        anticipated ||=
          !!plane.navigation.flyBy && here.distanceTo(entry) > 0.1 * 1852
        overshoot = Math.max(
          overshoot,
          -sign * here.crossTrackDistanceTo(entry, next)
        )
        expect(plane.navigation.orbit).toBeUndefined()
        expect(plane.pilotRadio.descentRecovery).toBeUndefined()
        if (plane.navigation.approach?.lateralCaptured) {
          captured = true
          break
        }
      }
      expect(anticipated).toBe(true)
      expect(captured).toBe(true)
      expect(rotation).toBeLessThan(180)
      expect(overshoot).toBeLessThan(0.15 * 1852)
      expect(plane.navigation.issue).toBeUndefined()
    } finally {
      sim.dispose()
    }
  }
)

it('sequences an initial fly-by fix already behind an aircraft aligned on final without commanding a reversal', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const next = new LatLon(
      route.legs[1].coordinate!.getLatitude(),
      route.legs[1].coordinate!.getLongitude()
    )
    const course = entry.bearingTo(next),
      origin = entry.destinationPoint(0.2 * 1852, course)
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(course)
    plane.setCurrentAltitudeFeet(route.legs[0].altitude_1!)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: route.runwayName!,
        procedure: route.name,
      },
    })
    expect(plane.pilotRadio.turnQuestion).toBeUndefined()
    sim.tick(2)
    expect(plane.navigation.index).toBeGreaterThan(0)
    expect(Math.abs(headingDifference(plane.heading, course))).toBeLessThan(10)
    expect(plane.navigation.orbit).toBeUndefined()
  } finally {
    sim.dispose()
  }
})

it('requests vectors for an unjoinable lateral intercept without requesting or initiating 360 turns', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const next = new LatLon(
      route.legs[1].coordinate!.getLatitude(),
      route.legs[1].coordinate!.getLongitude()
    )
    const course = entry.bearingTo(next)
    const origin = entry
      .destinationPoint(0.4 * 1852, course)
      .destinationPoint(0.4 * 1852, course + 90)
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(course)
    plane.setCurrentAltitudeFeet(route.legs[0].altitude_1!)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: route.runwayName!,
        procedure: route.name,
      },
    })
    sim.applyCommand({ planeId: plane.id, action: { type: 'confirm' } })
    const messages = []
    for (let seconds = 0; seconds < 40; seconds += 2)
      messages.push(...sim.tick(2).communications)
    expect(plane.navigation.issue).toContain('request vectors for final')
    expect(
      messages.some(
        (m) =>
          m.kind === 'request' && m.text.includes('request vectors for final')
      )
    ).toBe(true)
    expect(messages.some((m) => m.text.includes('360'))).toBe(false)
    expect(plane.navigation.orbit).toBeUndefined()
    expect(plane.pilotRadio.descentRecovery).toBeUndefined()
    expect(Math.abs(headingDifference(plane.heading, course))).toBeLessThan(5)
  } finally {
    sim.dispose()
  }
})

it('retains a published fly-over requirement instead of turning early at that fix', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    plane.actor.send({
      type: 'Initialize navigation',
      navigation: {
        ...plane.navigation,
        steps: plane.navigation.steps.map((step, index) =>
          Object.assign(new Step(), step, {
            flyOver: index === 0 || step.flyOver,
          })
        ),
      },
    })
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const next = new LatLon(
      route.legs[1].coordinate!.getLatitude(),
      route.legs[1].coordinate!.getLongitude()
    )
    const origin = entry.destinationPoint(4 * 1852, entry.bearingTo(next) + 90)
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
    let close = false
    for (let seconds = 0; seconds < 200; seconds += 2) {
      sim.tick(2)
      expect(plane.navigation.flyBy).toBeUndefined()
      if (
        new LatLon(plane.latitude, plane.longitude).distanceTo(entry) <
        0.2 * 1852
      ) {
        expect(plane.navigation.index).toBe(0)
        close = true
        break
      }
    }
    expect(close).toBe(true)
  } finally {
    sim.dispose()
  }
})

it.each(
  [-90, 90, 0, -20, 20].flatMap((side) =>
    ['I05-Y', 'I05-Z'].map((procedure) => ({ side, procedure }))
  )
)(
  'joins LIRQ $procedure from side $side without a full-circle correction',
  ({ side, procedure }) => {
    // Retain the source lateral geometry; a simple missed-climb stub keeps this fixture self-contained.
    const scenario = new Scenario()
    scenario.name = 'LIRQ-entry-regression'
    scenario.minCoordinates = new Coordinate(43, 10)
    scenario.maxCoordinates = new Coordinate(44, 12)
    scenario.latitudeCenter = 43.8
    scenario.longitudeCenter = 11.2
    const airport = Object.assign(new Airport(), {
      icao: 'LIRQ',
      coordinate: new Coordinate(43.80861111, 11.20277778),
    })
    scenario.airports = [airport]
    const runway = Object.assign(new Runway(), {
      icao: 'LIRQ',
      name: '05',
      heading: { degrees: 48.111 },
      strip_length: 5118,
      strip_width: 148,
      coordinate1: new Coordinate(43.80596944, 11.19879167),
      elevationFeet: 122,
      thresholdCrossingFeet: 50,
      glideAngle: 3,
      landing: true,
      takeoff: true,
    })
    scenario.runways = [runway]
    airport.runways = [runway]
    const steps = [
      ['CF05', StepType.IF, 43.68361944, 11.01035833, 3000],
      ['NIBTO', StepType.CF, 43.707, 11.04691667, 3000],
      ['RW05', StepType.CF, 43.80596944, 11.19879167, 172],
    ].map(([identifier, type, lat, lon, altitude]) => {
      scenario.waypoints[identifier as string] = Object.assign(new Waypoint(), {
        name: identifier,
        label: identifier,
        latitude: lat,
        longitude: lon,
      })
      return Object.assign(new Step(), {
        identifier,
        type,
        coordinate: new Coordinate(lat as number, lon as number),
        altitude_constraint:
          type === StepType.CF && identifier === 'RW05' ? 1 : 2,
        altitude_1: altitude,
        heading: type === StepType.CF ? 48.111 : undefined,
      })
    })
    const route = Object.assign(new AtsRoute(), {
      name: procedure,
      icao: 'LIRQ',
      type: RouteType.FINAL,
      runwayName: '05',
      approachKind: 'ILS',
      source: { table: 'tbl_iaps', routeTypes: ['I'], transitions: [] },
      fafIndex: 1,
      mapFixPos: 3,
      legs: [
        ...steps,
        Object.assign(new Step(), {
          type: StepType.CA,
          heading: 48.111,
          altitude_1: 550,
          altitude_constraint: 2,
        }),
      ],
    })
    scenario.atsRoutes = [route]
    const sim = new Simulation({ random: seededRandom(42) })
    try {
      sim.installScenario(scenario)
      runway.landing = true
      runway.takeoff = true
      const plane = sim.createPlane('A319')
      const entry = new LatLon(43.68361944, 11.01035833),
        next = new LatLon(43.707, 11.04691667)
      const origin = entry.destinationPoint(
        8 * 1852,
        entry.bearingTo(next) + side
      )
      plane.airp_dest = 'LIRQ'
      plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
      plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
      plane.setCurrentAltitudeFeet(3000)
      plane.setCurrentSpeedKts(Math.abs(side) < 30 ? 260 : 220)
      plane.setSpeedKts(Math.abs(side) < 30 ? 260 : 220)
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'approach', runway: '05', procedure },
      })
      const reports: string[] = []
      let last = plane.heading,
        rotation = 0,
        early = false,
        captured = false
      for (let seconds = 0; seconds < 400; seconds += 2) {
        const tick = sim.tick(2)
        reports.push(...tick.communications.map((m) => m.text))
        if (
          plane.navigation.approach?.reversal &&
          plane.navigation.approach.reversal.stage !== 'slow'
        ) {
          expect(plane.speed).toBeGreaterThanOrEqual(220)
          expect(plane.speed).toBeLessThanOrEqual(220 + 2)
        }
        rotation += Math.abs(headingDifference(last, plane.heading))
        last = plane.heading
        early ||= !!plane.navigation.flyBy
        if (plane.navigation.approach?.lateralCaptured) {
          captured = true
          break
        }
      }
      expect(early || Math.abs(side) < 30).toBe(true)
      expect(captured).toBe(true)
      expect(rotation).toBeLessThan(Math.abs(side) < 30 ? 300 : 180)
      if (Math.abs(side) < 30) {
        expect(
          reports.filter((text) =>
            /turning (left|right) to \d{3} to intercept/.test(text)
          ).length
        ).toBe(2)
        expect(() =>
          sim.applyCommand({ planeId: plane.id, action: { type: 'roger' } })
        ).not.toThrow()
        sim.applyCommand({
          planeId: plane.id,
          action: { type: 'heading', heading: 270 },
        })
        expect(plane.navigation.approach).toBeUndefined()
        expect(plane.navigation.mode).toBe('vector')
      }
      expect(plane.navigation.orbit).toBeUndefined()
      expect(plane.pilotRadio.descentRecovery).toBeUndefined()
    } finally {
      sim.dispose()
    }
  }
)

it('anticipates the turn while maintaining an already-cleared below-profile entry level', () => {
  const { sim, plane, route } = setup('I16RY')
  try {
    const entry = new LatLon(
      route.legs[0].coordinate!.getLatitude(),
      route.legs[0].coordinate!.getLongitude()
    )
    const next = new LatLon(
      route.legs[1].coordinate!.getLatitude(),
      route.legs[1].coordinate!.getLongitude()
    )
    const origin = entry.destinationPoint(8 * 1852, entry.bearingTo(next) + 90)
    const altitude = route.legs[0].altitude_1! - 500
    plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
    plane.setCurrentHeadingDegrees(origin.bearingTo(entry))
    plane.setCurrentAltitudeFeet(altitude)
    sim.applyCommand({
      planeId: plane.id,
      action: {
        type: 'approach',
        runway: route.runwayName!,
        procedure: route.name,
      },
    })
    let early = false,
      captured = false
    for (let seconds = 0; seconds < 400; seconds += 2) {
      sim.tick(2)
      early ||= !!plane.navigation.flyBy
      expect(plane.fl).toBeLessThanOrEqual(altitude)
      expect(plane.navigation.orbit).toBeUndefined()
      if (plane.navigation.approach?.lateralCaptured) {
        captured = true
        break
      }
    }
    expect(early).toBe(true)
    expect(captured).toBe(true)
    expect(plane.pilotRadio.descentRecovery).toBeUndefined()
  } finally {
    sim.dispose()
  }
})

it('reports a departure level once despite repeated level/descent corrections during glide capture', () => {
  const { sim, plane } = setup('I16RY')
  try {
    const draft = new AircraftDraft({
      ...plane.motion,
      FL: 3000,
      navigation: {
        ...plane.navigation,
        approach: { ...plane.navigation.approach!, holdUntilSlope: true },
      },
      pilotRadio: { ...plane.pilotRadio, descentReports: [] },
    })
    const app = draft.navigation.approach!
    const position = { ...app.threshold, FL: 3000 }
    for (let correction = 0; correction < 20; correction++) {
      app.verticalCaptured = app.lateralCaptured = false
      approachAltitude(draft, position, 2)
      app.verticalCaptured = app.lateralCaptured = true
      approachAltitude(draft, position, 2)
    }
    expect(draft.pilotRadio.descentReports).toEqual([
      'Leaving now flight level 30, cleared for the approach',
    ])
    // A subsequent departure from a different level still gets its own report.
    draft.state.FL = 2000
    app.verticalCaptured = app.lateralCaptured = false
    approachAltitude(draft, { ...position, FL: 2000 }, 2)
    app.verticalCaptured = app.lateralCaptured = true
    approachAltitude(draft, { ...position, FL: 2000 }, 2)
    expect(draft.pilotRadio.descentReports).toHaveLength(2)
    expect(draft.pilotRadio.descentReports[1]).toContain('flight level 20')
  } finally {
    sim.dispose()
  }
})

it.each(['roger', 'heading'] as const)(
  'accepts ATC %s during a final reversal',
  (reply) => {
    const { sim, plane, route } = setup('I16RY')
    try {
      const entry = new LatLon(
        route.legs[0].coordinate!.getLatitude(),
        route.legs[0].coordinate!.getLongitude()
      )
      const next = new LatLon(
        route.legs[1].coordinate!.getLatitude(),
        route.legs[1].coordinate!.getLongitude()
      )
      const course = entry.bearingTo(next)
      const origin = entry.destinationPoint(1852, course)
      plane.setCoordinate(new Coordinate(origin.lat, origin.lon))
      plane.setCurrentHeadingDegrees((course + 180) % 360)
      plane.setCurrentSpeedKts(250)
      sim.applyCommand({
        planeId: plane.id,
        action: {
          type: 'approach',
          runway: route.runwayName!,
          procedure: route.name,
        },
      })
      if (plane.pilotRadio.pendingApproach)
        sim.applyCommand({ planeId: plane.id, action: { type: 'confirm' } })
      const messages: string[] = []
      for (
        let t = 0;
        t < 90 && !messages.some((text) => text.includes('to intercept'));
        t += 2
      )
        messages.push(...sim.tick(2).communications.map((m) => m.text))
      expect(plane.navigation.approach?.reversal).toBeDefined()
      expect(
        messages.some((text) =>
          /turning (left|right) to \d{3} to intercept/.test(text)
        )
      ).toBe(true)
      sim.applyCommand({
        planeId: plane.id,
        action:
          reply === 'roger'
            ? { type: 'roger' }
            : { type: 'heading', heading: 270 },
      })
      sim.tick(2)
      if (reply === 'roger')
        expect(plane.navigation.approach?.reversal).toBeDefined()
      else {
        expect(plane.navigation.approach).toBeUndefined()
        expect(plane.navigation.mode).toBe('vector')
        expect(plane.heading_target).toBe(270)
      }
    } finally {
      sim.dispose()
    }
  }
)
it.each([4, 5, 6])(
  'protects landing traffic at %s NM when a holding departure requests takeoff',
  (miles) => {
    const { sim, plane: arrival } = setup('I16RY')
    try {
      arrival.callsign = 'ARR123'
      sim.applyCommand({ planeId: arrival.id, action: { type: 'land' } })
      sim.applyCommand({
        planeId: arrival.id,
        action: { type: 'handoff', station: 'TWR' },
      })
      const runway = arrival.runway!
      runway.takeoff = true
      const threshold = new LatLon(
        runway.coordinate1!.getLatitude(),
        runway.coordinate1!.getLongitude()
      )
      const position = threshold.destinationPoint(
        miles * 1852,
        (runway.heading!.degrees! + 180) % 360
      )
      arrival.setCoordinate(new Coordinate(position.lat, position.lon))
      const departure = sim.createPlane()
      departure.execute({
        type: 'flight',
        flight: {
          direction: 'departure',
          origin: runway.icao!,
          destination: 'REMOTE',
          route: Object.assign(new AtsRoute(), {
            name: 'SIDTEST',
            type: RouteType.SID,
            legs: [
              Object.assign(new Step(), {
                identifier: 'EXIT',
                type: StepType.TF,
                coordinate: new Coordinate(position.lat, position.lon),
                altitude_1: 5000,
                altitude_constraint: 1,
              }),
            ],
          }),
          runway,
          now: 0,
          groundDuration: 0,
          altitude: 5000,
          speed: 180,
          position: runway.coordinate1!,
          heading: runway.heading!.degrees!,
        },
      })
      departure.actor.send({
        type: 'Simulation step',
        seconds: 1,
        now: 1,
        runwayAvailable: true,
      })
      sim.applyCommand({ planeId: departure.id, action: { type: 'release' } })
      sim.applyCommand({
        planeId: departure.id,
        action: { type: 'altitude', feet: 5000 },
      })
      expect(arrival.control).toBe('tower')
      // Merely holding off the runway must not invalidate the landing clearance.
      expect(departure.motion.PHASE).toBe('Hold')
      if (miles <= 5) {
        expect(() =>
          sim.applyCommand({
            planeId: departure.id,
            action: { type: 'lineup' },
          })
        ).toThrow('5 NM')
        expect(() =>
          sim.applyCommand({
            planeId: departure.id,
            action: { type: 'takeoff' },
          })
        ).toThrow('5 NM')
        expect(arrival.control).toBe('tower')
        expect(departure.motion.PHASE).toBe('Hold')
      } else {
        sim.applyCommand({ planeId: departure.id, action: { type: 'takeoff' } })
        expect(arrival.control).toBe('local')
        expect(arrival.operations.responsibility).toBe('local')
        expect(arrival.navigation.approach?.phase).toBe('missed')
        sim.tick(1)
        expect(
          sim.context.communications.some(
            (c) =>
              c.text.includes('traffic on runway') &&
              c.text.includes('request instructions')
          )
        ).toBe(true)
      }
    } finally {
      sim.dispose()
    }
  }
)
