import type { UseCases } from '..'
import type { Context } from '../entities/Context'
import { SocketMsgType } from '../entities/SocketMsgType'
import type { Simulation } from '../Simulation'

export const useCaseName = 'timerTick'
export type Input = {
  context: Context
  useCases: UseCases
  elapsedSeconds: number
}
export const createUseCase =
  (simulation: Simulation) => async (input: Input) => {
    const result = simulation.tick(input.elapsedSeconds)
    for (const plane of result.planes)
      await input.useCases.dispatch({
        context: simulation.context,
        msgType: SocketMsgType.MSG_PLANES,
        payload: { type: 'UPDATE_PLANE', plane },
      })
    for (const entry of result.communications)
      await input.useCases.dispatch({
        context: simulation.context,
        msgType: SocketMsgType.MSG_RADIO,
        payload: { type: 'COMMUNICATION', entry },
      })
    if (result.advancedSeconds > 0)
      await input.useCases.dispatch({
        context: simulation.context,
        msgType: SocketMsgType.MSG_TIME,
        payload: { type: 'TIME' },
      })
    return { context: simulation.context, ...result }
  }
export type TimerTick = ReturnType<typeof createUseCase>
