import type { UseCases } from '..'
import type { ScenarioGateway } from '../gateways/ScenarioGateway'
import type { Simulation } from '../Simulation'
import { Coordinator } from '../../application/Coordinator'
import { Context } from '../entities/Context'
import { SocketMsgType } from '../entities/SocketMsgType'

export type Input = { context: Context; useCases: UseCases; name?: string }
export const createUseCase = (
  { scenarioGateway }: { scenarioGateway: ScenarioGateway },
  simulation: Simulation,
  coordinator: Coordinator,
  installed: () => void = () => undefined
) => {
  // Requests retain arrival order, including a failed load. Disk work never occupies the mutation queue.
  let pending: Promise<unknown> = Promise.resolve()
  const load = (input: Input): Promise<{ context: Context }> => {
    const next = pending.then(async () => {
      if (!input.name?.trim())
        throw Error('Select an airport before loading a simulation')
      const candidate = await scenarioGateway.loadScenarioByName(input.name)
      return coordinator.run(async () => {
        simulation.installScenario(candidate)
        installed()
        await input.useCases.dispatch({
          context: simulation.context,
          msgType: SocketMsgType.MSG_GENERAL,
          payload: { type: 'SNAPSHOT' },
        })
        return { context: simulation.context }
      })
    })
    pending = next.catch(() => undefined)
    return next
  }
  return Object.assign(load, { drain: () => pending })
}
export type LoadScenario = ReturnType<typeof createUseCase>
