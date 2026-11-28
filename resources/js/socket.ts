import { io } from 'socket.io-client'
import type { Plane } from '../../src/core/entities/Plane'
import type { Scenario } from '../../src/core/entities/Scenario'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import { loadScenario } from './scenario'
import { loadWaypoints } from './waypoints'
import type { Canvas } from './graphic/canvas'
import { addPlane, updatePlane } from './planes'

export type SocketClientCallback = (
  msgType: SocketMsgType,
  payload: any,
  canvas: Canvas
) => Promise<void>

export interface SocketFactoryInterface {
  sendMessage: (msgType: string, payload: any) => void
  attachHandler: (msgType: SocketMsgType, handler: SocketClientCallback) => void
  dispose: () => void
}

export const SocketFactory = (canvas: Canvas): SocketFactoryInterface => {
  const socket = io()
  return {
    sendMessage: (msgType, payload) => {
      socket.emit(
        msgType,
        typeof payload === 'string' ? payload.toUpperCase() : payload
      )
    },
    attachHandler: (msgType, handler) => {
      socket.on(msgType, (payload) => {
        handler(msgType, payload, canvas).catch(console.error)
      })
    },
    dispose: () => {
      socket.removeAllListeners()
      socket.disconnect()
    },
  }
}

export const handleGeneralMessage: SocketClientCallback = async (
  _msgType,
  payload
) => {
  console.log('Received general message', payload)
}

export const handleScenarioMessage: SocketClientCallback = async (
  msgType,
  payload,
  canvas
) => {
  if (msgType === SocketMsgType.MSG_SCENARIO && payload.type === 'SCENARIO') {
    loadScenario(payload.scenario as Scenario, canvas)
    loadWaypoints(payload.scenario.waypoints, canvas)
  }
}

export const handlePlanesMessage: SocketClientCallback = async (
  msgType,
  payload,
  canvas
) => {
  if (msgType !== SocketMsgType.MSG_PLANES) return
  if (payload.type === 'ADD_PLANE') addPlane(payload.plane as Plane, canvas)
  if (payload.type === 'UPDATE_PLANE')
    updatePlane(payload.plane as Plane, canvas)
}
