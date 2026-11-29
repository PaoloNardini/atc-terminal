import type { SocketMsgType } from '../entities/SocketMsgType'
import type {
  CommandResult,
  ServerMessages,
  CommandMetadata,
} from '../../shared/protocol'

export type SocketCallback = (
  msgType: SocketMsgType,
  payload: unknown,
  metadata?: CommandMetadata
) => Promise<CommandResult>
export interface TransportGateway {
  sendMessage<K extends keyof ServerMessages>(
    msgType: K,
    payload: ServerMessages[K]
  ): Promise<void>
  attachHandler(msgType: SocketMsgType, handler: SocketCallback): void
}
