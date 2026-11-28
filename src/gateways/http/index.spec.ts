import { AddressInfo } from 'net'
import fetch from 'node-fetch'
import { createNewHttpServer } from './index'

it('reports unhealthy when shutdown begins', async () => {
  let shuttingDown = false
  const server = createNewHttpServer({
    isServerShuttingDown: () => shuttingDown,
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect((await fetch(`${base}/healthcheck`)).status).toBe(200)
    shuttingDown = true
    expect((await fetch(`${base}/healthcheck`)).status).toBe(500)
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})
