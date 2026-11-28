import type { SocketMsgType } from '../entities/SocketMsgType'
import type { CommandResult, ServerMessages } from '../../shared/protocol'

export type SocketCallback = (
  msgType: SocketMsgType,
  payload: unknown
) => Promise<CommandResult>
export interface TransportGateway {
  sendMessage<K extends keyof ServerMessages>(
    msgType: K,
    payload: ServerMessages[K]
  ): Promise<void>
  attachHandler(msgType: SocketMsgType, handler: SocketCallback): void
}
