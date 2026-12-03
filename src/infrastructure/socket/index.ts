import http from 'http'
import { Server } from 'socket.io'
import D from 'debug'
import type {
  TransportGateway,
  SocketCallback,
} from '../../core/gateways/TransportGateway'
import { SocketMsgType } from '../../core/entities/SocketMsgType'
import {
  GeneralRequest,
  CoordinationRequest,
  SyncRequest,
  TalkRequest,
  CommandText,
  MouseRequest,
} from '../../shared/protocol'
import type {
  CommandResult,
  CommandMetadata,
  SimulationSnapshot,
  Subscription,
} from '../../shared/protocol'

const debug = D('app:gateways:socket')
const room = (topic: Subscription) => `simulation:shared:${topic}`

export function createNewSocket({ httpServer }: { httpServer: http.Server }) {
  const io = new Server(httpServer, { maxHttpBufferSize: 8192 })
  const handlers = new Map<SocketMsgType, SocketCallback>()
  let snapshotHandler: (
    subscriptions: Subscription[]
  ) => Promise<SimulationSnapshot>
  io.on('connection', (socket) => {
    let subscriptions: Subscription[] = ['scenario', 'planes', 'communications']
    let identified = false
    for (const topic of subscriptions) socket.join(room(topic))
    const sync = async () => {
      const snapshot = await snapshotHandler(subscriptions)
      if (socket.connected) socket.emit('GEN', snapshot)
    }
    sync().catch((error) => debug(error))
    for (const msgType of [
      SocketMsgType.MSG_GENERAL,
      SocketMsgType.MSG_TALK,
      SocketMsgType.MSG_MOUSE,
    ]) {
      socket.on(
        msgType,
        async (raw: unknown, ack?: (result: CommandResult) => void) => {
          let requestId: string | undefined
          const reply = (result: CommandResult) => {
            const message = { ...result, requestId }
            if (typeof ack === 'function') ack(message)
            else socket.emit('RESULT', message)
          }
          try {
            let payload: unknown = raw
            let metadata: CommandMetadata | undefined
            if (msgType === SocketMsgType.MSG_TALK) {
              if (TalkRequest.is(raw)) {
                requestId = raw.requestId
                payload = raw.text
                metadata = {
                  panelId: raw.panelId,
                  planeId: raw.planeId,
                  requestId: raw.requestId,
                }
              } else if (!CommandText.is(raw))
                throw new Error('Expected command text (1–512 characters)')
            } else if (msgType === SocketMsgType.MSG_GENERAL) {
              if (raw === 'INIT' || raw === 'SYNC') payload = 'SYNC'
              else if (raw === 'RESET') payload = 'RESET'
              else if (GeneralRequest.is(raw)) {
                if (SyncRequest.is(raw)) {
                  const next = [...new Set(raw.subscriptions)]
                  if (next.length === 0)
                    throw new Error('Select at least one subscription')
                  if (
                    identified &&
                    (socket.data.clientId !== raw.clientId ||
                      socket.data.panelId !== raw.panelId)
                  )
                    throw new Error(
                      'Client identity cannot change on an existing connection'
                    )
                  socket.data.clientId = raw.clientId
                  socket.data.panelId = raw.panelId
                  identified = true
                  for (const topic of subscriptions) socket.leave(room(topic))
                  subscriptions = next
                  for (const topic of subscriptions) socket.join(room(topic))
                  payload = 'SYNC'
                } else if (CoordinationRequest.is(raw)) {
                  requestId = raw.requestId
                  payload = raw
                } else {
                  requestId = raw.requestId
                  payload = 'RESET'
                }
              } else throw new Error('Expected SYNC or RESET request')
            } else if (!MouseRequest.is(raw))
              throw new Error('Unsupported mouse payload')
            const handler = handlers.get(msgType)
            if (!handler) throw new Error('Handler unavailable')
            const result = await handler(msgType, payload, metadata)
            if (msgType === SocketMsgType.MSG_GENERAL && payload === 'SYNC')
              await sync()
            reply(result)
          } catch (error) {
            debug(error)
            reply({
              status: 'error',
              message:
                'Request could not be processed: ' +
                (error instanceof Error ? error.message : 'unknown error'),
              appliedActions: [],
            })
          }
        }
      )
    }
  })
  const transportGateway: TransportGateway = {
    sendMessage: async (msgType, payload) => {
      if (msgType === 'GEN') {
        // Each connection receives only its selected topics, including after reset.
        for (const socket of io.sockets.sockets.values()) {
          const snapshot = payload as SimulationSnapshot
          const selected = (
            ['scenario', 'planes', 'communications'] as Subscription[]
          ).filter((t) => socket.rooms.has(room(t)))
          socket.emit('GEN', {
            ...snapshot,
            subscriptions: selected,
            scenario: selected.includes('scenario') ? snapshot.scenario : null,
            planes: selected.includes('planes') ? snapshot.planes : [],
            communications: selected.includes('communications')
              ? snapshot.communications
              : [],
          })
        }
      } else if (msgType === 'TIME') io.emit('TIME', payload)
      else
        io.to(
          room(
            msgType === 'PLANES'
              ? 'planes'
              : msgType === 'RADIO'
                ? 'communications'
                : 'scenario'
          )
        ).emit(msgType, payload)
    },
    attachHandler: (msgType, handler) => {
      handlers.set(msgType, handler)
    },
  }
  return {
    transportGateway,
    setSnapshotHandler: (handler: typeof snapshotHandler) => {
      snapshotHandler = handler
    },
    close: () => new Promise<void>((resolve) => io.close(() => resolve())),
  }
}
