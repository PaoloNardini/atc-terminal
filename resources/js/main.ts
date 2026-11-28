import '../scss/main.scss'
import { SocketFactory } from './socket'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import { Canvas } from './graphic/canvas'

const canvas = new Canvas()
const status = document.getElementById('connection-status')
const result = document.getElementById('command-status')
const socket = SocketFactory(canvas, (text) => {
  if (status) status.textContent = text
})
const form = document.getElementById('form')
const input = document.getElementById('input') as HTMLInputElement | null
let pending = false
const submit = async (event: Event) => {
  event.preventDefault()
  if (pending || !input?.value.trim()) return
  const text = input.value
  pending = true
  if (result) result.textContent = 'Processing…'
  try {
    const reply = await socket.sendMessage(SocketMsgType.MSG_TALK, text)
    if (result)
      result.textContent = `${reply.status}: ${reply.message}${reply.appliedActions.length ? ' — ' + reply.appliedActions.join('; ') : ''}`
    if (reply.status === 'success' && input.value === text) input.value = ''
  } finally {
    pending = false
  }
}
form?.addEventListener('submit', submit)
canvas.init(socket)
const dispose = () => {
  form?.removeEventListener('submit', submit)
  socket.dispose()
  canvas.dispose()
}
window.addEventListener('pagehide', dispose, { once: true })
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    window.removeEventListener('pagehide', dispose)
    dispose()
  })
