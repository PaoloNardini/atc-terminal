import { io } from 'socket.io-client'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import {
  TimeMessage,
  SimulationSnapshot,
  ScenarioMessage,
  PlaneMessage,
  RadioMessage,
  CommandResult,
} from '../../src/shared/protocol'
import type { CommandMetadata } from '../../src/shared/protocol'
import { DisplayState } from '../../src/shared/display-state'
export interface SocketFactoryInterface {
  sendMessage: (
    msgType: SocketMsgType,
    payload: unknown,
    metadata?: CommandMetadata
  ) => Promise<CommandResult>
  dispose: () => void
}
export type Change = 'snapshot' | 'plane' | 'time' | 'radio' | 'connection'
export type Connection = SocketFactoryInterface & {
  state: DisplayState
  subscribe: (
    listener: (change: Change, planeId?: string) => void
  ) => () => void
}
/** Exactly one connection and authoritative display store per application window. */
export const SocketFactory = (
  status: (text: string) => void,
  identity: string
): Connection => {
  const socket = io({ autoConnect: false }),
    state = new DisplayState(),
    listeners = new Set<(change: Change, planeId?: string) => void>()
  const notify = (change: Change, planeId?: string) => {
    for (const listener of listeners) listener(change, planeId)
  }
  const clientId = crypto.randomUUID()
  const invalid = (text: string) => {
    state.synchronized = false
    status(text)
    notify('connection')
  }
  socket.on('connect', () => {
    status('Synchronizing…')
    socket.emit('GEN', {
      type: 'SYNC',
      clientId,
      panelId: identity,
      subscriptions: ['scenario', 'planes', 'communications'],
    })
  })
  socket.on('GEN', (payload: unknown) => {
    if (!SimulationSnapshot.is(payload))
      return invalid('Invalid snapshot; reload to synchronize')
    if (state.apply(payload)) {
      status('Connected')
      notify('snapshot')
    }
  })
  socket.on('SCENARIO', (payload: unknown) => {
    if (!ScenarioMessage.is(payload))
      return invalid('Invalid scenario; reload to synchronize')
    if (state.apply(payload)) notify('snapshot')
  })
  socket.on('PLANES', (payload: unknown) => {
    if (!PlaneMessage.is(payload))
      return invalid('Invalid aircraft; reload to synchronize')
    if (state.apply(payload)) notify('plane', payload.plane.id)
  })
  socket.on('TIME', (payload: unknown) => {
    if (TimeMessage.is(payload) && state.apply(payload)) notify('time')
  })
  socket.on('RADIO', (payload: unknown) => {
    if (RadioMessage.is(payload) && state.apply(payload)) notify('radio')
  })
  socket.on('disconnect', () => {
    socket.sendBuffer = []
    invalid('Disconnected; commands disabled')
  })
  socket.on('connect_error', () => invalid('Connection failed; retrying…'))
  socket.connect()
  return {
    state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    sendMessage: (msgType, payload, metadata) => {
      if (!socket.connected || !state.synchronized)
        return Promise.resolve({
          status: 'error',
          message: 'Not synchronized; wait for connection',
          appliedActions: [],
        })
      const body =
        msgType === SocketMsgType.MSG_TALK
          ? {
              ...metadata,
              requestId: crypto.randomUUID(),
              text:
                typeof payload === 'string' ? payload.toUpperCase() : payload,
            }
          : payload
      return new Promise((resolve) =>
        socket
          .timeout(8000)
          .emit(msgType, body, (error: Error | null, result: unknown) =>
            resolve(
              error
                ? {
                    status: 'error',
                    message:
                      'Command result unavailable; synchronize and check state before retrying',
                    appliedActions: [],
                  }
                : CommandResult.is(result)
                  ? result
                  : {
                      status: 'error',
                      message: 'Invalid command result received',
                      appliedActions: [],
                    }
            )
          )
      )
    },
    dispose: () => {
      listeners.clear()
      socket.removeAllListeners()
      socket.disconnect()
    },
  }
}
