import http from 'http'
import path from 'path'
import express from 'express'

interface HttpServerConfig {
  isServerShuttingDown: () => boolean
  frontendDirectory?: string
}

export function createNewHttpServer({
  isServerShuttingDown,
  frontendDirectory = path.resolve(__dirname, '../../../dist-client'),
}: HttpServerConfig): http.Server {
  const app = express()
  app.get('/healthcheck', (_, res) => {
    if (isServerShuttingDown()) {
      res.sendStatus(500)
    } else {
      res.send('OK')
    }
  })
  app.use(express.static(frontendDirectory, { index: false }))
  app.get('/', (_, res) => {
    res.sendFile(path.join(frontendDirectory, 'index.html'))
  })
  return http.createServer(app)
}
