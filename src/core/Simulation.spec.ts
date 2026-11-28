import { Coordinate } from './valueObjects/Coordinate'
import { Simulation } from './Simulation'
import { seededRandom, SimulationClock } from './SimulationClock'
import { parseRadio } from './commands'
import { AtsRoute, Step, StepType } from './entities/AtsRoute'
import * as constants from './constants'

const advance = (simulation: Simulation, seconds: number) => {
  while (seconds > 0) {
    const step = Math.min(2, seconds)
    simulation.tick(step)
    seconds -= step
  }
}

it('replays the same initial identity, seed, commands and elapsed times without services or real timers', () => {
  const replay = () => {
    const simulation = new Simulation({
      simulationId: 'replay',
      random: seededRandom(42),
    })
    try {
      const plane = simulation.createPlane()
      simulation.applyCommand({
        planeId: plane.id,
        action: { type: 'altitude', feet: 18000 },
      })
      simulation.tick(2)
      simulation.setRate(2)
      simulation.tick(2)
      simulation.setPaused(true)
      simulation.tick(60)
      simulation.setPaused(false)
      simulation.tick(1)
      return simulation.snapshot()
    } finally {
      simulation.dispose()
    }
  }
  const a = replay()
  expect(replay()).toEqual(a)
  expect(a.time.elapsedSeconds).toBe(8)
  expect(a.planes).toHaveLength(1)
  expect(a.planes[0].id).toBe('replay:0:0')
  expect(a.planes[0].fl_target).toBe(18000)
})

it('scales elapsed time without timestamp jumps and ignores paused wall time', () => {
  const simulation = new Simulation()
  try {
    simulation.tick(2)
    simulation.setRate(2)
    simulation.tick(3)
    expect(simulation.snapshot().time.elapsedSeconds).toBe(8)
    simulation.setPaused(true)
    expect(simulation.tick(100).advancedSeconds).toBe(0)
    expect(simulation.snapshot().time.elapsedSeconds).toBe(8)
    simulation.setPaused(false)
    simulation.setRate(1)
    simulation.tick(1)
    expect(simulation.snapshot().time.elapsedSeconds).toBe(9)
    expect(simulation.snapshot().time.discardedSeconds).toBe(0)
  } finally {
    simulation.dispose()
  }
})

it('caps catch-up, reports discarded wall seconds, and does not advance route legs per substep', () => {
  const simulation = new Simulation({ random: seededRandom(1) })
  try {
    const plane = simulation.createPlane()
    const route = new AtsRoute()
    for (let i = 0; i < 6; i++) {
      const step = new Step()
      step.type = StepType.IF
      step.identifier = `FIX${i}`
      step.coordinate = new Coordinate(45 + i, 12)
      route.addLeg(step)
    }
    plane.followProcedure(route)
    const result = simulation.tick(100)
    expect(result.advancedSeconds).toBe(10)
    expect(result.discardedSeconds).toBe(90)
    expect(simulation.snapshot().time.discardedSeconds).toBe(90)
    expect(plane.step_current).toBe(0)
    simulation.setRate(2)
    expect(simulation.tick(20).advancedSeconds).toBe(20)
    expect(simulation.snapshot().time.discardedSeconds).toBe(100)
    expect(() => simulation.tick(-1)).toThrow()
    expect(() => simulation.tick(Infinity)).toThrow()
  } finally {
    simulation.dispose()
  }
})

it('runs XState delayed transitions only on simulation time and stops them on disposal', () => {
  const simulation = new Simulation({ random: seededRandom(3) })
  const plane = simulation.createPlane()
  plane.setCurrentAltitudeFeet(0)
  plane.actor.send({ type: 'Level' })
  plane.setCurrentSpeedKts(0)
  plane.actor.send({ type: 'Clear to Taxi' })
  expect(plane.actor.getSnapshot().value.FlightPhase).toBe('Taxi')
  advance(simulation, 179)
  simulation.setPaused(true)
  simulation.tick(1000)
  expect(plane.actor.getSnapshot().value.FlightPhase).toBe('Taxi')
  simulation.setPaused(false)
  simulation.tick(1)
  expect(plane.actor.getSnapshot().value.FlightPhase).toBe('Hold')
  simulation.setRate(2)
  advance(simulation, 30)
  expect(plane.actor.getSnapshot().value.FlightPhase).toBe('Take-Off-Run')
  simulation.dispose()
  expect(simulation.clock.pendingCount).toBe(0)
  expect(() => simulation.tick(1)).toThrow('disposed')
})

it('runs seeded legacy takeoff/radio callbacks on the same clock and cancels them on reset', () => {
  const simulation = new Simulation({ random: () => 0 })
  try {
    const plane = simulation.createPlane()
    plane.addStatus(constants.STATUS_CLEARED_TAKEOFF)
    advance(simulation, 9)
    expect(plane.hasStatus(constants.STATUS_TAKEOFF)).toBe(false)
    simulation.setPaused(true)
    simulation.tick(100)
    expect(plane.hasStatus(constants.STATUS_TAKEOFF)).toBe(false)
    simulation.setPaused(false)
    simulation.tick(1)
    expect(plane.hasStatus(constants.STATUS_TAKEOFF)).toBe(true)
    advance(simulation, 20)
    expect(plane.hasStatus(constants.STATUS_RADIO_CONTACT_YOU)).toBe(true)
    plane.addStatus(constants.STATUS_CLEARED_TAKEOFF)
    simulation.reset()
    expect(simulation.clock.pendingCount).toBe(0)
    expect(simulation.snapshot().time.elapsedSeconds).toBe(0)
    expect(simulation.snapshot().planes).toEqual([])
    expect(simulation.createPlane().id).not.toBe(plane.id)
  } finally {
    simulation.dispose()
  }
})

it('parses before applying and retains the Phase 2 partial-command contract', () => {
  const parsed = parseRadio('PLANE0 H90 S250 F1000')
  expect(parsed.type).toBe('aircraft')
  if (parsed.type !== 'aircraft') throw new Error('Wrong parse')
  expect(parsed.actions.map((item) => item.action.type)).toEqual([
    'heading',
    'speed',
  ])
  expect(parsed.error).toBeDefined()
  expect(parseRadio('~PAUSE', '~')).toEqual({
    type: 'control',
    action: 'PAUSE',
  })
})

it('orders equal-deadline timers and schedules chained callbacks at their own simulation deadlines', () => {
  const clock = new SimulationClock()
  const calls: number[] = []
  clock.setTimeout(() => {
    calls.push(clock.now)
    clock.setTimeout(() => calls.push(clock.now), 50)
  }, 100)
  clock.setTimeout(() => calls.push(-clock.now), 100)
  clock.advance(200)
  expect(calls).toEqual([100, -100, 150])
  expect(clock.now).toBe(200)
  expect(clock.pendingCount).toBe(0)
})

it('applies low altitudes in feet and avoids extra route advancement during command settling', () => {
  const simulation = new Simulation({ random: seededRandom(1) })
  try {
    const plane = simulation.createPlane()
    simulation.applyCommand({
      planeId: plane.id,
      action: { type: 'altitude', feet: 100 },
    })
    expect(plane.actor.getSnapshot().context.TARGET_FL).toBe(100)
    const step = new Step()
    step.type = StepType.IF
    step.coordinate = new Coordinate(45, 15)
    plane.assignRouteBySteps([step])
    simulation.tick(0.1)
    expect(plane.step_current).toBe(0)
    simulation.tick(2)
    expect(plane.step_current).toBe(0)
  } finally {
    simulation.dispose()
  }
})
