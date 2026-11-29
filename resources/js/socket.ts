import { io } from 'socket.io-client'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import {
  TimeMessage,
  SimulationSnapshot,
  ScenarioMessage,
  PlaneMessage,
} from '../../src/shared/protocol'
import { CommandResult } from '../../src/shared/protocol'
import type { RadarDisplay } from './display'
import { DisplayState } from '../../src/shared/display-state'

export interface SocketFactoryInterface {
  sendMessage: (
    msgType: SocketMsgType,
    payload: unknown
  ) => Promise<CommandResult>
  dispose: () => void
}

export const SocketFactory = (
  canvas: RadarDisplay,
  status: (text: string) => void
): SocketFactoryInterface => {
  const socket = io({ autoConnect: false })
  const state = new DisplayState()
  const requestId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
  const clientId = requestId()
  const sendMessage = (
    msgType: SocketMsgType,
    payload: unknown
  ): Promise<CommandResult> => {
    if (!socket.connected || !state.synchronized)
      return Promise.resolve({
        status: 'error',
        message: 'Not synchronized; wait for connection',
        appliedActions: [],
      })
    const body =
      msgType === SocketMsgType.MSG_TALK
        ? {
            requestId: requestId(),
            text: typeof payload === 'string' ? payload.toUpperCase() : payload,
          }
        : payload
    return new Promise((resolve) => {
      // Do not buffer control instructions for replay after a disconnect.
      socket
        .timeout(8000)
        .emit(msgType, body, (error: Error | null, result: unknown) => {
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
        })
    })
  }
  const showTime = () => {
    const label = document.getElementById('simulation-time')
    if (label)
      label.textContent = `Simulation ${state.time.elapsedSeconds.toFixed(1)}s · ${state.time.paused ? 'paused' : `×${state.time.rate}`} · discarded ${state.time.discardedSeconds.toFixed(1)}s`
  }
  socket.on('TIME', (payload: unknown) => {
    if (TimeMessage.is(payload) && state.apply(payload)) showTime()
  })
  const redraw = () =>
    canvas.replaceState(state.scenario, [...state.planes.values()])
  socket.on('connect', () => {
    status('Synchronizing…')
    socket.emit('GEN', {
      type: 'SYNC',
      clientId,
      panelId: 'radar',
      subscriptions: ['scenario', 'planes'],
    })
  })
  socket.on('GEN', (payload: unknown) => {
    if (!SimulationSnapshot.is(payload)) {
      state.synchronized = false
      status('Invalid snapshot received; refresh to synchronize')
      return
    }
    if (state.apply(payload)) {
      redraw()
      showTime()
      status('Connected')
    }
  })
  socket.on('SCENARIO', (payload: unknown) => {
    if (!ScenarioMessage.is(payload)) {
      state.synchronized = false
      status('Invalid scenario received; refresh to synchronize')
      return
    }
    if (state.apply(payload)) redraw()
  })
  socket.on('PLANES', (payload: unknown) => {
    if (!PlaneMessage.is(payload)) {
      state.synchronized = false
      status('Invalid aircraft update received; refresh to synchronize')
      return
    }
    if (state.apply(payload)) canvas.upsertPlane(payload.plane)
  })
  socket.on('disconnect', () => {
    socket.sendBuffer = []
    state.synchronized = false
    status('Disconnected; commands disabled')
  })
  socket.on('connect_error', () => {
    state.synchronized = false
    status('Connection failed; retrying…')
  })
  socket.connect()
  return {
    sendMessage,
    dispose: () => {
      socket.removeAllListeners()
      socket.disconnect()
    },
  }
}
