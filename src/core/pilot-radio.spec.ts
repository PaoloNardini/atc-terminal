import { Simulation } from './Simulation'
import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import { Coordinate } from './valueObjects/Coordinate'
import { pilotRadioMessages, stationName } from './pilot-radio'
import { seededRandom } from './SimulationClock'
import { planeMove } from './entities/Plane'
import { Runway } from './entities/Runway'
import { Waypoint } from './entities/Waypoint'
const setup = (direction: 'arrival' | 'departure') => {
  const sim = new Simulation({
    simulationId: 'radio',
    random: seededRandom(42),
    utcStart: Date.UTC(2026, 10, 29, 14),
  })
  const plane = sim.createPlane()
  plane.callsign = 'BAW1250'
  plane.airp_dest = 'TEST'
  sim.context.scenario.name = 'ROME'
  sim.context.scenario.airports = [
    { icao: 'TEST', coordinate: new Coordinate(42, 12) },
  ]
  sim.context.scenario.runways = [
    Object.assign(new Runway(), {
      icao: 'TEST',
      name: '09',
      coordinate1: new Coordinate(42, 12),
      heading: { degrees: 90 },
      strip_length: 12000,
      strip_width: 148,
      thresholdCrossingFeet: 50,
    }),
  ]
  const route = Object.assign(new AtsRoute(), {
    name: 'TEST1',
    type: direction === 'arrival' ? RouteType.STAR : RouteType.SID,
    legs: [
      Object.assign(new Step(), {
        type: StepType.IF,
        identifier: 'FIRST',
        coordinate: new Coordinate(42.2, 12),
      }),
      Object.assign(new Step(), {
        type: StepType.TF,
        identifier: 'LAST',
        coordinate: new Coordinate(42.1, 12),
      }),
    ],
  })
  plane.followProcedure(route)
  plane.setCoordinate(new Coordinate(42.3, 12))
  plane.setCurrentSpeedKts(240)
  plane.setCurrentAltitudeFeet(direction === 'arrival' ? 12000 : 4700)
  plane.setTargetAltitudeFeet(direction === 'arrival' ? 12000 : 5000)
  return { sim, plane }
}
it('requests instructions before a direct fix, repeats unanswered calls, and internally holds there', () => {
  const { sim, plane } = setup('arrival')
  try {
    sim.context.scenario.waypoints.LAST = Object.assign(new Waypoint(), {
      name: 'LAST',
      label: 'LAST',
      latitude: 42.1,
      longitude: 12,
    })
    plane.setCoordinate(new Coordinate(42.11, 12))
    plane.setCurrentHeadingDegrees(180)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'direct', waypoint: 'LAST' },
    })
    expect(plane.navigation.completed).toBe(false)
    sim.context.elapsedSeconds = 30
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0]).toMatchObject({
      requestReason: 'onward',
      text: 'BAW1250, Approaching LAST for further instructions.',
    })
    sim.context.elapsedSeconds = 59
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 60
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].requestReason).toBe(
      'onward'
    )
    for (let i = 0; i < 120; i++) planeMove(plane, 1)
    expect(plane.operations.clearance.status).toBe('holding')
    expect(plane.navigation.holding.holding).toBe(true)
    expect(plane.navigation.steps[0].identifier).toBe('LAST')
    expect(plane.fl_target).toBe(12000)
    sim.context.elapsedSeconds = 90
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].text).toBe(
      'BAW1250, Holding at LAST, request further instructions.'
    )
  } finally {
    sim.dispose()
  }
})
it('requests descent before a nominal descent window is lost, without altering targets, and throttles repeats', () => {
  const { sim, plane } = setup('arrival')
  try {
    const targets = [plane.fl_target, plane.heading_target, plane.speed_target]
    const first = pilotRadioMessages(sim.context, sim.utcNow)
    expect(first[0]).toMatchObject({
      kind: 'request',
      requestReason: 'descent',
      text: 'BAW1250, Request descent.',
    })
    expect(first[0].speechText).toContain('B A W one two five zero')
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 9
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 10
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 29
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 30
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toHaveLength(1)
    expect([plane.fl_target, plane.heading_target, plane.speed_target]).toEqual(
      targets
    )
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 3000 },
    })
    sim.context.elapsedSeconds = 250
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
  } finally {
    sim.dispose()
  }
})
it('requests a higher departure level near an intermediate clearance and respects off-frequency control', () => {
  const { sim, plane } = setup('departure')
  try {
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].requestReason).toBe(
      'higher'
    )
    plane.control = 'enroute'
    sim.context.elapsedSeconds = 200
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.applyCommand({ planeId: plane.id, action: { type: 'release' } })
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 18000 },
    })
    sim.context.elapsedSeconds = 400
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
  } finally {
    sim.dispose()
  }
})
it('requests onward instructions approaching the terminal fix, checks in once, and suppresses radio during pause', () => {
  const { sim, plane } = setup('arrival')
  try {
    plane.setCoordinate(new Coordinate(42.11, 12))
    plane.actor.send({
      type: 'Initialize navigation',
      navigation: { ...plane.navigation, index: 1 },
    })
    plane.updateRadio({ awaitingCheckIn: true })
    const check = pilotRadioMessages(sim.context, sim.utcNow)
    expect(check[0].text).toBe(
      'ROME control, BAW1250, with you, good afternoon, 1 mile north of LAST inbound to LAST, maintaining flight level 120.'
    )
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.applyCommand({ planeId: plane.id, action: { type: 'continue' } })
    sim.context.elapsedSeconds = 30
    const onward = pilotRadioMessages(sim.context, sim.utcNow)
    expect(onward[0].text).toBe(
      'BAW1250, Approaching LAST for further instructions.'
    )
    const before = sim.context.communications.length
    sim.setPaused(true)
    sim.tick(500)
    expect(sim.context.communications).toHaveLength(before)
    sim.reset()
    expect(sim.context.communications).toEqual([])
  } finally {
    sim.dispose()
  }
})

it('does not question a departure descent or arrival climb while that explicit maneuver is in progress', () => {
  const departure = setup('departure'),
    arrival = setup('arrival')
  try {
    departure.plane.setCurrentAltitudeFeet(10000)
    departure.plane.setTargetAltitudeFeet(5000)
    expect(
      pilotRadioMessages(departure.sim.context, departure.sim.utcNow)
    ).toEqual([])
    arrival.plane.setTargetAltitudeFeet(15000)
    expect(pilotRadioMessages(arrival.sim.context, arrival.sim.utcNow)).toEqual(
      []
    )
  } finally {
    departure.sim.dispose()
    arrival.sim.dispose()
  }
})

it('reserves ten seconds for an ATC answer and gives another waiting aircraft a fair turn before a repeat', () => {
  const { sim, plane } = setup('arrival')
  try {
    const other = sim.createPlane()
    other.callsign = 'DLH321'
    other.updateRadio({ awaitingCheckIn: true })
    expect(
      pilotRadioMessages(sim.context, sim.utcNow).map((entry) => entry.planeId)
    ).toEqual([plane.id])
    sim.context.elapsedSeconds = 9
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 10
    expect(
      pilotRadioMessages(sim.context, sim.utcNow).map((entry) => entry.planeId)
    ).toEqual([other.id])
    sim.context.elapsedSeconds = 19
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 20
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 30
    expect(
      pilotRadioMessages(sim.context, sim.utcNow).map((entry) => entry.planeId)
    ).toEqual([plane.id])
    expect(sim.context.communications).toHaveLength(3)
  } finally {
    sim.dispose()
  }
})
it('releases the blank only for a valid answer to its owner and preserves it on pause/reset', () => {
  const { sim, plane } = setup('arrival')
  try {
    const other = sim.createPlane()
    other.callsign = 'DLH321'
    other.updateRadio({ awaitingCheckIn: true })
    pilotRadioMessages(sim.context, sim.utcNow)
    sim.applyCommand({ planeId: other.id, action: { type: 'identify' } })
    expect(sim.context.radioChannel.waitingFor).toBe(plane.id)
    expect(() =>
      sim.applyCommand({
        planeId: plane.id,
        action: { type: 'heading', heading: 999 },
      })
    ).toThrow()
    expect(sim.context.radioChannel.waitingFor).toBe(plane.id)
    sim.setPaused(true)
    sim.tick(100)
    expect(sim.context.radioChannel.until).toBe(10)
    sim.setPaused(false)
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 3000 },
    })
    expect(sim.context.radioChannel.waitingFor).toBeUndefined()
    other.updateRadio({ awaitingCheckIn: true })
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 10
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].planeId).toBe(
      other.id
    )
    sim.reset()
    expect(sim.context.radioChannel).toEqual({ until: 0 })
  } finally {
    sim.dispose()
  }
})

it('waits at least thirty seconds before repeating unanswered check-ins', () => {
  const { sim, plane } = setup('arrival')
  try {
    plane.updateRadio({ awaitingCheckIn: true })
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].kind).toBe('check-in')
    sim.context.elapsedSeconds = 29
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 30
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].kind).toBe('check-in')
  } finally {
    sim.dispose()
  }
})

it('defers an unanswered repeat while ATC continues an exchange with another aircraft', () => {
  const { sim, plane } = setup('arrival')
  try {
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].planeId).toBe(
      plane.id
    )
    const other = sim.createPlane()
    other.callsign = 'OTHER'
    sim.context.elapsedSeconds = 29
    sim.applyCommand({ planeId: other.id, action: { type: 'identify' } })
    sim.context.elapsedSeconds = 30
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 38
    sim.applyCommand({
      planeId: other.id,
      action: { type: 'speed', knots: 210 },
    })
    sim.context.elapsedSeconds = 39
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 47
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 48
    expect(pilotRadioMessages(sim.context, sim.utcNow)[0].planeId).toBe(
      plane.id
    )
  } finally {
    sim.dispose()
  }
})

it.each(['arrival', 'departure'] as const)(
  'uses the direction-specific published facility for %s on a shared frequency',
  (direction) => {
    const { sim, plane } = setup(direction)
    try {
      sim.context.scenario.airports[0].communications = [
        { type: 'APP', callsign: 'FLORENCE', frequency: 125.82 },
        { type: 'RDR', callsign: 'FLORENCE', frequency: 125.82 },
        { type: 'TWR', callsign: 'FLORENCE', frequency: 118.3 },
      ]
      plane.schedule = { ...plane.schedule!, direction, airport: 'TEST' }
      expect(stationName(sim.context, plane)).toBe(
        `Florence ${direction === 'arrival' ? 'Approach' : 'Radar'}`
      )
      expect(stationName(sim.context, plane, 'TWR')).toBe('Florence Tower')
    } finally {
      sim.dispose()
    }
  }
)
it('calls before REL when an incoming offer is available, without repeating the initial greeting on acceptance', () => {
  const { sim, plane } = setup('arrival')
  try {
    const route = Object.assign(new AtsRoute(), plane.navigation.route, {
      legs: [...plane.navigation.steps],
    })
    plane.execute({
      type: 'flight',
      flight: {
        direction: 'arrival',
        origin: 'REMOTE',
        destination: 'TEST',
        route,
        runway: sim.context.scenario.runways[0],
        now: 0,
        groundDuration: 0,
        altitude: 12000,
        speed: 240,
        position: route.legs[0].coordinate!,
        heading: 180,
        handoffFix: 'FIRST',
      },
    })
    sim.tick(1)
    expect(plane.control).toBe('enroute')
    expect(sim.context.communications[0]).toMatchObject({ kind: 'check-in' })
    expect(sim.context.communications[0].text).toContain('good afternoon')
    expect(plane.pilotRadio.checkInSent).toBe(true)
    sim.applyCommand({ planeId: plane.id, action: { type: 'release' } })
    expect(plane.control).toBe('local')
    expect(plane.pilotRadio.awaitingCheckIn).toBe(false)
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
  } finally {
    sim.dispose()
  }
})
it('does not repeat queued reports or immediately follow one with a check-in', () => {
  const { sim, plane } = setup('arrival')
  try {
    plane.updateRadio({
      interceptReports: ['turning right to 270 to intercept'],
    })
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toHaveLength(1)
    plane.updateRadio({ awaitingCheckIn: true })
    sim.context.elapsedSeconds = 1
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
  } finally {
    sim.dispose()
  }
})
it('waits before retransmitting an identical queued report', () => {
  const { sim, plane } = setup('arrival')
  try {
    plane.updateRadio({
      interceptReports: ['turning right to 270', 'turning right to 270'],
    })
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toHaveLength(1)
    sim.context.elapsedSeconds = 1
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 30
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toHaveLength(1)
  } finally {
    sim.dispose()
  }
})
it('omits level and inbound fixes from ground departure check-ins', () => {
  const { sim, plane } = setup('departure')
  try {
    plane.setGroundContact(true, 450)
    plane.updateRadio({ awaitingCheckIn: true })
    const [message] = pilotRadioMessages(sim.context, sim.utcNow)
    expect(message.text).toContain('holding point runway')
    expect(message.text).not.toMatch(
      /flight level|feet|maintaining|crossing|inbound/
    )
  } finally {
    sim.dispose()
  }
})
