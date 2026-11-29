import { AddressInfo } from 'net'
import fetch from 'node-fetch'
import { io } from 'socket.io-client'
import { createApplication } from './start'
import { Plane } from './core/entities/Plane'

describe('Application lifecycle and packaged frontend', () => {
  it('serves built assets and preserves asset 404s', async () => {
    const app = createApplication()
    try {
      const address = (await app.listen(0)) as AddressInfo
      const base = `http://127.0.0.1:${address.port}`
      expect(await (await fetch(`${base}/healthcheck`)).text()).toBe('OK')
      const html = await (await fetch(base)).text()
      expect(html).toContain('id="workspace"')
      const script = html.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)
      expect(script).not.toBeNull()
      const asset = await fetch(`${base}${script![1]}`)
      expect(asset.status).toBe(200)
      expect(asset.headers.get('content-type')).toMatch(/javascript/)
      expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404)
      expect((await fetch(`${base}/main.js`)).status).toBe(404)
    } finally {
      await app.close()
    }
  })

  it.each(['polling', 'websocket'])(
    'closes %s connections and actors idempotently',
    async (transport) => {
      const app = createApplication()
      const address = (await app.listen(0)) as AddressInfo
      const plane = new Plane()
      const stop = jest.spyOn(plane.actor, 'stop')
      app.context.planes.push(plane)
      const socket = io(`http://127.0.0.1:${address.port}`, {
        transports: [transport],
        reconnection: false,
        timeout: 2000,
      })
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('connect_error', reject)
        })
        const disconnected = new Promise<void>((resolve) =>
          socket.once('disconnect', () => resolve())
        )
        const closing = app.close()
        expect(app.close()).toBe(closing)
        await Promise.all([closing, disconnected])
        expect(stop).toHaveBeenCalledTimes(1)
        expect(app.httpServer.listening).toBe(false)
      } finally {
        socket.disconnect()
        await app.close()
      }
    }
  )
})
