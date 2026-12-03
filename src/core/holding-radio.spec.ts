import { Simulation } from './Simulation'
import { seededRandom } from './SimulationClock'
import { Coordinate } from './valueObjects/Coordinate'
import { Waypoint } from './entities/Waypoint'
import { pilotRadioMessages } from './pilot-radio'
import { parseRadio } from './commands'
import { Communication } from '../shared/protocol'

const setup = (altitude = 10000, speed = 180) => {
  const sim = new Simulation({ random: seededRandom(42) })
  const plane = sim.createPlane()
  plane.callsign = 'TST1'
  plane.setCoordinate(new Coordinate(0, -0.05))
  plane.setCurrentHeadingDegrees(90)
  plane.setCurrentSpeedKts(speed)
  plane.setSpeedKts(speed)
  plane.setCurrentAltitudeFeet(altitude)
  sim.context.scenario.waypoints['tbl_terminal_waypoints|LIRQLIGONGA'] =
    Object.assign(new Waypoint(), {
      name: 'tbl_terminal_waypoints|LIRQLIGONGA',
      label: 'GONGA',
      latitude: 0,
      longitude: 0,
    })
  sim.applyCommand({
    planeId: plane.id,
    action: { type: 'hold', waypoint: 'GONGA', radial: 90 },
  })
  sim.applyCommand({
    planeId: plane.id,
    action: { type: 'altitude', feet: 7500 },
  })
  // The application sends this after the combined altitude acknowledgment.
  plane.actor.send({ type: 'Altitude read back', target: 7500 })
  return { sim, plane }
}

it('slows to standard approach speed inbound and maintains it on entry and through holding', () => {
  const { sim, plane } = setup(7500, 400)
  try {
    plane.setCoordinate(new Coordinate(0, -0.3))
    expect(plane.speed).toBe(400)
    expect(plane.speed_target).toBe(250)
    expect(plane.operations.clearance.speed).toBe(250)
    sim.tick(2)
    expect(plane.speed).toBe(397)
    expect(plane.navigation.holding.entered).toBe(false)
    for (
      let seconds = 0;
      seconds < 1800 && !plane.navigation.holding.entered;
      seconds += 2
    )
      sim.tick(2)
    expect(plane.navigation.holding.entered).toBe(true)
    expect(plane.speed).toBe(250)
    for (
      let seconds = 0;
      seconds < 1800 && plane.navigation.holding.completedCircuits < 1;
      seconds += 2
    ) {
      sim.tick(2)
      expect(plane.speed).toBe(250)
      expect(plane.speed_target).toBe(250)
    }
    expect(plane.navigation.holding.completedCircuits).toBe(1)
  } finally {
    sim.dispose()
  }
})

it('honors a subsequent explicit speed clearance while continuing to hold', () => {
  const { sim, plane } = setup(7500, 250)
  try {
    sim.applyCommand({
      planeId: plane.id,
      action: { type: 'speed', knots: 210 },
    })
    for (let seconds = 0; seconds < 60; seconds += 2) sim.tick(2)
    expect(plane.speed).toBe(210)
    expect(plane.speed_target).toBe(210)
    expect(plane.navigation.mode).toBe('hold')
  } finally {
    sim.dispose()
  }
})

it('reports entering while descending and never asks onward before completing a circuit at its assigned level', () => {
  const { sim, plane } = setup()
  try {
    let entry = false,
      onward = false
    for (let seconds = 0; seconds < 1800 && !onward; seconds += 2) {
      const messages = sim.tick(2).communications
      for (const message of messages) {
        expect(Communication.is(message)).toBe(true)
        if (message.text.includes('entering holding')) {
          entry = true
          expect(message).toMatchObject({
            kind: 'report',
            text: 'TST1, entering holding over GONGA, descending to FL 75.',
          })
          expect(plane.navigation.holding.entered).toBe(true)
          expect(message.speechText).toContain('over gonga')
          expect(message.speechText).not.toContain('tbl_terminal_waypoints')
          expect(plane.pilotRadio.awaitingReply).toBeUndefined()
        }
        if (message.requestReason === 'onward') {
          onward = true
          expect(
            plane.navigation.holding.completedCircuits
          ).toBeGreaterThanOrEqual(1)
          expect(plane.fl).toBe(7500)
          expect(message.text).toBe(
            'TST1, maintaining GONGA holding pattern at FL 75. Request further instructions when possible.'
          )
        }
      }
    }
    expect(entry).toBe(true)
    expect(onward).toBe(true)
  } finally {
    sim.dispose()
  }
})

it('reports reaching the assigned level inbound without requesting instructions or demanding a reply', () => {
  const { sim, plane } = setup(7500)
  try {
    sim.context.elapsedSeconds = 30
    const reports = pilotRadioMessages(sim.context, sim.utcNow)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      kind: 'report',
      text: 'TST1, maintain FL 75, inbound to GONGA holding.',
    })
    expect(plane.pilotRadio.awaitingReply).toBeUndefined()
    expect(sim.context.radioChannel.waitingFor).toBeUndefined()
    const navigation = plane.navigation,
      operations = plane.operations,
      targets = [plane.fl_target, plane.speed_target, plane.heading_target],
      holdingRadio = plane.pilotRadio.holding
    sim.applyCommand({ planeId: plane.id, action: { type: 'roger' } })
    expect(plane.navigation).toEqual(navigation)
    expect(plane.operations).toEqual(operations)
    expect([plane.fl_target, plane.speed_target, plane.heading_target]).toEqual(
      targets
    )
    expect(plane.pilotRadio.holding).toEqual(holdingRadio)
    sim.context.elapsedSeconds = 2000
    expect(pilotRadioMessages(sim.context, sim.utcNow)).toEqual([])
    expect(plane.navigation.holding.completedCircuits).toBe(0)
  } finally {
    sim.dispose()
  }
})

it('waits for the assigned level even when a full holding circuit finishes first', () => {
  const { sim, plane } = setup(50000)
  try {
    let asked = false
    while (
      plane.navigation.holding.completedCircuits < 1 &&
      sim.context.elapsedSeconds < 1800
    ) {
      const messages = sim.tick(2).communications
      expect(
        messages.some((message) => message.requestReason === 'onward')
      ).toBe(false)
    }
    expect(plane.navigation.holding.completedCircuits).toBe(1)
    expect(plane.fl).toBeGreaterThan(7500)
    for (let seconds = 0; seconds < 1800 && !asked; seconds += 2) {
      const messages = sim.tick(2).communications
      if (plane.fl !== 7500)
        expect(
          messages.some((message) => message.requestReason === 'onward')
        ).toBe(false)
      asked ||= messages.some((message) => message.requestReason === 'onward')
    }
    expect(plane.fl).toBe(7500)
    expect(asked).toBe(true)
  } finally {
    sim.dispose()
  }
})

it.each(['CAI', 'MAINTAIN'])(
  'continues the hold after %s and waits for another circuit before asking again',
  (command) => {
    const { sim, plane } = setup(7500)
    try {
      let asked = false
      for (let seconds = 0; seconds < 1800 && !asked; seconds += 2)
        asked = sim
          .tick(2)
          .communications.some((message) => message.requestReason === 'onward')
      expect(asked).toBe(true)
      const pending = plane.pilotRadio.awaitingReply
      expect(() =>
        sim.applyCommand({ planeId: plane.id, action: { type: 'roger' } })
      ).toThrow('requesting instructions')
      expect(plane.pilotRadio.awaitingReply).toEqual(pending)
      const circuits = plane.navigation.holding.completedCircuits,
        navigation = plane.navigation
      const parsed = parseRadio(`TST1 ${command}`)
      if (parsed.type !== 'aircraft') throw Error('Expected aircraft command')
      sim.applyCommand({ planeId: plane.id, action: parsed.actions[0].action })
      expect(plane.navigation).toEqual(navigation)
      expect(plane.fl_target).toBe(7500)
      expect(plane.pilotRadio.awaitingReply).toBeUndefined()
      asked = false
      for (let seconds = 0; seconds < 1800 && !asked; seconds += 2) {
        const messages = sim.tick(2).communications
        if (plane.navigation.holding.completedCircuits <= circuits)
          expect(
            messages.some((message) => message.requestReason === 'onward')
          ).toBe(false)
        asked ||= messages.some((message) => message.requestReason === 'onward')
      }
      expect(asked).toBe(true)
      expect(plane.navigation.holding.completedCircuits).toBeGreaterThan(
        circuits
      )
      expect(plane.navigation.holding.holding).toBe(true)
    } finally {
      sim.dispose()
    }
  }
)
