import '../scss/main.scss'
import { SocketFactory } from './socket'
import { Workspace } from './workspace/workspace'
const status = document.getElementById('connection-status')
const bootstrap = () => {
  if (
    !window.isSecureContext ||
    !navigator.locks ||
    typeof BroadcastChannel === 'undefined' ||
    typeof crypto.randomUUID !== 'function'
  ) {
    if (status)
      status.textContent =
        'Workspace requires HTTPS or localhost, Web Locks, and BroadcastChannel support.'
    return
  }
  const connection = SocketFactory(
    (text) => {
      if (status) status.textContent = text
    },
    new URLSearchParams(location.search).get('window') ?? 'main'
  )
  let workspace: Workspace
  try {
    workspace = new Workspace(connection)
  } catch (error) {
    connection.dispose()
    if (status) status.textContent = String(error)
    return
  }
  const time = document.getElementById('simulation-time')
  const unsubscribe = connection.subscribe(() => {
    if (time) {
      const t = connection.state.time
      time.textContent = `${t.elapsedSeconds.toFixed(1)} s · ${t.paused ? 'paused' : `×${t.rate}`} · discarded ${t.discardedSeconds.toFixed(1)} s`
    }
  })
  const dispose = () => {
    window.removeEventListener('pagehide', dispose)
    unsubscribe()
    workspace.dispose()
    connection.dispose()
  }
  window.addEventListener('pagehide', dispose, { once: true })
  if (import.meta.hot) import.meta.hot.dispose(dispose)
  void workspace.start().catch((error) => {
    workspace.notice(String(error))
    workspace.dispose()
    connection.dispose()
  })
}
bootstrap()
