import '../scss/main.scss'
import * as socket from './socket'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import { Canvas } from './graphic/canvas'

const canvas = new Canvas()
const socketInstance = socket.SocketFactory(canvas)
const form = document.getElementById('form')
const input = document.getElementById('input') as HTMLInputElement | null
const submit = (event: Event) => {
  event.preventDefault()
  if (input?.value) {
    socketInstance.sendMessage(SocketMsgType.MSG_TALK, input.value)
    input.value = ''
  }
}
form?.addEventListener('submit', submit)
canvas.init(socketInstance)
socketInstance.attachHandler(
  SocketMsgType.MSG_GENERAL,
  socket.handleGeneralMessage
)
socketInstance.attachHandler(
  SocketMsgType.MSG_SCENARIO,
  socket.handleScenarioMessage
)
socketInstance.attachHandler(
  SocketMsgType.MSG_PLANES,
  socket.handlePlanesMessage
)
// Existing initialization semantics are changed by the Phase 2 snapshot protocol.
socketInstance.sendMessage(SocketMsgType.MSG_GENERAL, 'INIT')

const dispose = () => {
  form?.removeEventListener('submit', submit)
  socketInstance.dispose()
  canvas.dispose()
}
window.addEventListener('pagehide', dispose, { once: true })
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('pagehide', dispose)
    dispose()
  })
}
