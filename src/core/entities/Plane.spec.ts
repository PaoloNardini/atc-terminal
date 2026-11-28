import { Plane, planeMove, planeAdvance2NextStep } from './Plane'
import { Context } from './Context'
import { AtsRoute, Step, StepType } from './AtsRoute'

describe('Plane', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('Should assign flight parameters', () => {
    const plane = new Plane()
    plane.setHeading(90, undefined)
    plane.setCurrentFL(170000)
    plane.setCurrentSpeedKts(250)

    const ctx = plane.actor.getSnapshot().context
    expect(ctx.FL).toBe(170000)
    expect(ctx.KTS).toBe(250)
    expect(ctx.HDG).toBe(90)
  })

  it('Should move', () => {
    const plane = new Plane()
    plane.setHeading(90, undefined)
    plane.setCurrentFL(170000)
    plane.setCurrentSpeedKts(250)

    plane.setHeading(270, 3)
    plane.setNewFL(180000)
    plane.setSpeedKts(270)

    planeMove(plane, 10)

    const ctx = plane.actor.getSnapshot().context
    expect(ctx.FL).toBe(170333)
    expect(ctx.KTS).toBe(265)
    expect(ctx.HDG).toBe(120)
  })

  it('wraps a right turn through north and captures a nearby heading target', () => {
    const plane = new Plane()
    try {
      plane.setCurrentSpeedKts(250)
      plane.setHeading(358, undefined)
      plane.setHeading(90, 3)
      planeMove(plane, 2)
      expect(plane.getHeading()).toBe(4)
      plane.setHeading(85, undefined)
      planeMove(plane, 2)
      expect(plane.getHeading()).toBe(90)
      expect(plane.actor.getSnapshot().context.ROT).toBe(0)
    } finally {
      plane.actor.stop()
    }
  })

  it('selects the first assigned procedure leg', () => {
    const plane = new Plane()
    const route = new AtsRoute()
    const step = new Step()
    step.type = StepType.IF
    step.identifier = 'TEST'
    route.addLeg(step)
    try {
      plane.followProcedure(route)
      expect(plane.step_current).toBe(-1)
      planeAdvance2NextStep(plane, new Context())
      expect(plane.step_current).toBe(0)
      expect(plane.steps[0].identifier).toBe('TEST')
    } finally {
      plane.actor.stop()
    }
  })
})
