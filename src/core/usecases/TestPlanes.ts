import type { UseCases } from '..'
import type { Context } from '../entities/Context'
import { SocketMsgType } from '../entities/SocketMsgType'
import type { Simulation } from '../Simulation'

export const useCaseName = 'test-planes'
export type Input = {
  context: Context
  useCases: UseCases
  aircraft?: import('../aircraft-types').AircraftType
}
export const createUseCase =
  (simulation: Simulation) => async (input: Input) => {
    const plane = simulation.createPlane(input.aircraft)
    await input.useCases.dispatch({
      context: simulation.context,
      msgType: SocketMsgType.MSG_PLANES,
      payload: { type: 'ADD_PLANE', plane },
    })
    return { context: simulation.context }
  }
export type TestPlanes = ReturnType<typeof createUseCase>
