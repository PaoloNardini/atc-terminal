import { Coordinator } from '../../application/Coordinator'
import { Scheduler } from './Scheduler'
import { Simulation } from '../../core/Simulation'

it('settles old-rate time before control changes and coalesces a burst behind asynchronous work', async () => {
  const coordinator = new Coordinator()
  const simulation = new Simulation()
  let now = 0
  const tick = jest.fn(async (seconds: number) => simulation.tick(seconds))
  const scheduler = new Scheduler(
    coordinator,
    tick,
    () => now,
    () => simulation.context.generation
  )
  try {
    now = 2000
    await scheduler.pulse()
    now = 3500
    await coordinator.run(async () => {
      await scheduler.settle()
      simulation.setRate(2)
      scheduler.rebase()
    })
    expect(simulation.snapshot().time.elapsedSeconds).toBe(3.5)
    now = 4500
    await scheduler.pulse()
    expect(simulation.snapshot().time.elapsedSeconds).toBe(5.5)
    let release!: () => void
    const blocked = coordinator.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    await Promise.resolve()
    const a = scheduler.pulse()
    const b = scheduler.pulse()
    expect(a).toBe(b)
    now = 6500
    release()
    await blocked
    await a
    expect(simulation.snapshot().time.elapsedSeconds).toBe(9.5)
    expect(tick).toHaveBeenCalledTimes(4)
  } finally {
    simulation.dispose()
  }
})

it('continues after failure and does not run a pulse from an old reset generation', async () => {
  const coordinator = new Coordinator()
  await expect(
    coordinator.run(async () => {
      throw new Error('load failed')
    })
  ).rejects.toThrow('load failed')
  let generation = 0
  let now = 0
  const tick = jest.fn(async (_seconds: number) => undefined)
  const scheduler = new Scheduler(
    coordinator,
    tick,
    () => now,
    () => generation
  )
  let release!: () => void
  const blocked = coordinator.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  await Promise.resolve()
  const reset = coordinator.run(async () => {
    generation++
    scheduler.rebase()
  })
  const oldPulse = scheduler.pulse()
  release()
  await blocked
  await reset
  await oldPulse
  expect(tick).not.toHaveBeenCalled()
  now = 2000
  await scheduler.pulse()
  expect(tick).toHaveBeenCalledWith(2, true)
})
