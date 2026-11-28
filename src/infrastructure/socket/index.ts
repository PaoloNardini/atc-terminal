import http from 'http'
import { Server } from 'socket.io'
import D from 'debug'
import { TransportGateway } from '../../core/gateways/TransportGateway'

const debug = D('app:gateways:socket')

export function createNewSocket({ httpServer }: { httpServer: http.Server }): {
  transportGateway: TransportGateway
  close: () => Promise<void>
} {
  const io = new Server(httpServer)
  return {
    transportGateway: {
      sendMessage: async (msgType, payload) => {
        io.emit(msgType, payload)
      },
      attachHandler: (msgType, handler) => {
        io.on('connection', (socket) => {
          socket.on(msgType, (payload) => {
            handler(msgType, payload).catch((error) => debug(error))
          })
        })
      },
    },
    close: () => new Promise<void>((resolve) => io.close(() => resolve())),
  }
}
