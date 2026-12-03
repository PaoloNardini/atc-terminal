import http from 'http'
import path from 'path'
import express from 'express'
import type { ScenarioGateway } from '../../core/gateways/ScenarioGateway'

interface HttpServerConfig {
  isServerShuttingDown: () => boolean
  scenarioGateway?: ScenarioGateway
  frontendDirectory?: string
}

export function createNewHttpServer({
  isServerShuttingDown,
  scenarioGateway,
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
  app.get('/api/airports', async (req, res) => {
    if (isServerShuttingDown())
      return res.status(503).json({ error: 'Application is shutting down' })
    if (!scenarioGateway?.searchAirports)
      return res
        .status(503)
        .json({ error: 'Airport catalogue is not configured' })
    const offset = Number(req.query.offset ?? 0)
    if (
      (typeof req.query.q !== 'undefined' && typeof req.query.q !== 'string') ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      return res.status(400).json({ error: 'Invalid airport search' })
    try {
      return res.json(
        await scenarioGateway.searchAirports(String(req.query.q ?? ''), offset)
      )
    } catch (error) {
      return res
        .status(503)
        .json({
          error:
            error instanceof Error
              ? error.message
              : 'Airport database unavailable',
        })
    }
  })
  app.get('/api/airports/:icao', async (req, res) => {
    if (isServerShuttingDown())
      return res.status(503).json({ error: 'Application is shutting down' })
    if (!scenarioGateway?.previewAirport)
      return res
        .status(503)
        .json({ error: 'Airport catalogue is not configured' })
    if (!/^[A-Z0-9]{4}$/i.test(req.params.icao))
      return res.status(400).json({ error: 'Invalid airport identifier' })
    try {
      return res.json(
        await scenarioGateway.previewAirport(req.params.icao.toUpperCase())
      )
    } catch (error) {
      return res
        .status(400)
        .json({
          error:
            error instanceof Error
              ? error.message
              : 'Airport preview unavailable',
        })
    }
  })
  app.use(express.static(frontendDirectory, { index: false }))
  app.get('/', (_, res) => {
    res.sendFile(path.join(frontendDirectory, 'index.html'))
  })
  return http.createServer(app)
}
