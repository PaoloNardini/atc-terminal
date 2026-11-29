import { Context } from '../entities/Context'
import { SocketMsgType } from '../entities/SocketMsgType'
import type { Plane } from '../entities/Plane'
import type { Scenario } from '../entities/Scenario'
import type { Communication } from '../../shared/protocol'
import type { Deps } from '../gateways'
import {
  planeSnapshot,
  scenarioSnapshot,
  simulationSnapshot,
  stateHeader,
  trafficSnapshot,
} from '../snapshots'

export const useCaseName = 'dispatch'
export type Input = { context: Context } & (
  | { msgType: SocketMsgType.MSG_GENERAL; payload: { type: 'SNAPSHOT' } }
  | { msgType: SocketMsgType.MSG_TIME; payload: { type: 'TIME' } }
  | {
      msgType: SocketMsgType.MSG_RADIO
      payload: { type: 'COMMUNICATION'; entry: Communication }
    }
  | {
      msgType: SocketMsgType.MSG_SCENARIO
      payload: { type: 'SCENARIO'; scenario: Scenario }
    }
  | {
      msgType: SocketMsgType.MSG_PLANES
      payload: { type: 'ADD_PLANE' | 'UPDATE_PLANE'; plane: Plane }
    }
)
export const createUseCase =
  ({ transportGateway }: Deps) =>
  async (input: Input) => {
    const context = input.context
    context.revision++
    switch (input.msgType) {
      case SocketMsgType.MSG_RADIO:
        await transportGateway.sendMessage('RADIO', {
          ...stateHeader(context),
          type: 'COMMUNICATION',
          entry: input.payload.entry,
        })
        break
      case SocketMsgType.MSG_TIME:
        await transportGateway.sendMessage('TIME', {
          ...stateHeader(context),
          type: 'TIME',
          traffic: trafficSnapshot(context),
        })
        break
      case SocketMsgType.MSG_GENERAL:
        await transportGateway.sendMessage('GEN', simulationSnapshot(context))
        break
      case SocketMsgType.MSG_SCENARIO:
        await transportGateway.sendMessage('SCENARIO', {
          ...stateHeader(context),
          type: 'SCENARIO',
          scenario: scenarioSnapshot(input.payload.scenario),
        })
        break
      case SocketMsgType.MSG_PLANES:
        await transportGateway.sendMessage('PLANES', {
          ...stateHeader(context),
          type: input.payload.type,
          plane: planeSnapshot(input.payload.plane),
        })
        break
    }
    return { context }
  }
export type Dispatch = ReturnType<typeof createUseCase>
