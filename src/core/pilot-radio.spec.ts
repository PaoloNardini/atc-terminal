import { Simulation } from './Simulation'
import { AtsRoute, RouteType, Step, StepType } from './entities/AtsRoute'
import { Coordinate } from './valueObjects/Coordinate'
import { pilotRadioMessages } from './pilot-radio'
import { seededRandom } from './SimulationClock'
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
it('requests descent before a nominal descent window is lost, without altering targets, and throttles repeats', () => {
  const { sim, plane } = setup('arrival')
  try {
    const targets = [plane.fl_target, plane.heading_target, plane.speed_target]
    const first = pilotRadioMessages(sim.context, sim.utcNow)
    expect(first[0]).toMatchObject({
      kind: 'request',
      requestReason: 'descent',
      text: 'Request descent, BAW1250.',
    })
    expect(first[0].speechText).toContain('B A W one two five zero')
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 119
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 120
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
    plane.navigation.index = 1
    plane.pilotRadio.awaitingCheckIn = true
    const check = pilotRadioMessages(sim.context, sim.utcNow)
    expect(check[0].text).toBe(
      'ROME control, with you, good afternoon, BAW1250.'
    )
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    sim.context.elapsedSeconds = 30
    const onward = pilotRadioMessages(sim.context, sim.utcNow)
    expect(onward[0].text).toBe(
      'Approaching LAST for further instructions, BAW1250.'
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
