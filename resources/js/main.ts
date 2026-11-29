import '../scss/main.scss'
import { SocketFactory } from './socket'
import type { SocketFactoryInterface } from './socket'
import { SocketMsgType } from '../../src/core/entities/SocketMsgType'
import { Canvas } from './graphic/canvas'

const bootstrap = async () => {
  const canvas = new Canvas()
  const status = document.getElementById('connection-status')
  const result = document.getElementById('command-status')
  const form = document.getElementById('form')
  const input = document.getElementById('input') as HTMLInputElement | null
  let socket: SocketFactoryInterface | undefined
  let pending = false
  let disposed = false
  const submit = async (event: Event) => {
    event.preventDefault()
    if (pending || !socket || !input?.value.trim()) return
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
  const dispose = () => {
    if (disposed) return
    disposed = true
    form?.removeEventListener('submit', submit)
    window.removeEventListener('pagehide', dispose)
    socket?.dispose()
    canvas.dispose()
  }
  form?.addEventListener('submit', submit)
  window.addEventListener('pagehide', dispose, { once: true })
  if (import.meta.hot) import.meta.hot.dispose(dispose)
  try {
    await canvas.init()
    if (disposed) return
    socket = SocketFactory(canvas, (text) => {
      if (status) status.textContent = text
    })
    canvas.connect(socket)
  } catch (error) {
    dispose()
    console.error(error)
    if (status)
      status.textContent =
        'Radar initialization failed. A WebGL-capable browser is required.'
  }
}
void bootstrap()
