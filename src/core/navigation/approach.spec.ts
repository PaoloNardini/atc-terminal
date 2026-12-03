import { Simulation } from '../Simulation'
import { seededRandom } from '../SimulationClock'
import { makeScenarioGateway } from '../../infrastructure/navdata/plainTextGateway/Scenario'
import { approachAvailability, goAround } from './approach'
import { RouteType } from '../entities/AtsRoute'
import { Coordinate } from '../valueObjects/Coordinate'
import { parseRadio } from '../commands'
import type { Scenario } from '../entities/Scenario'
import { LatLon } from '../../helpers/latlon'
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
            c.kind === 'request' && c.text.includes('cleared for the approach')
        ) || reported
      if (plane.navigation.approach?.verticalCaptured && reported) break
    }
    expect(plane.navigation.approach?.verticalCaptured).toBe(true)
    reported =
      sim
        .tick(2)
        .communications.some(
          (c) =>
            c.kind === 'request' && c.text.includes('cleared for the approach')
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
          c.kind === 'request' && c.text.includes('cleared for the approach')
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
