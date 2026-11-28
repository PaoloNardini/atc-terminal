import { initializeUseCases } from './core'
import { createNewHttpServer } from './gateways/http'
import * as config from './config'
import D from 'debug'
import { createNewSocket } from './infrastructure/socket'
import { SocketMsgType } from './core/entities'
import { makeScenarioGateway } from './infrastructure/navdata/plainTextGateway/Scenario'
import { makeNavaidsGateway } from './infrastructure/navdata/plainTextGateway/NavaidsLoader'
import { Context } from './core/entities/Context'
import { makeAtsRoutesGateway } from './infrastructure/navdata/plainTextGateway/AtsRoutesLoader'
import { makeProceduresGateway } from './infrastructure/navdata/plainTextGateway/ProceduresLoader'
import { makeAirportGateway } from './infrastructure/navdata/plainTextGateway/AirportLoader'
const debug = D('app:start')

export const createApplication = () => {
  let context = new Context()
  let isShuttingDown = false
  let interval: ReturnType<typeof setInterval> | undefined
  let closing: Promise<void> | undefined
  const httpServer = createNewHttpServer({
    isServerShuttingDown: () => isShuttingDown,
  })
  const { transportGateway, close: closeSocket } = createNewSocket({
    httpServer,
  })

  // Build gateways from factory
  const scenarioGateway = makeScenarioGateway(context)
  const navaidsGateway = makeNavaidsGateway(context)
  const atsRoutesGateway = makeAtsRoutesGateway(context)
  const proceduresGateway = makeProceduresGateway(context)
  const airportGateway = makeAirportGateway(context)

  debug(`Initialize use-cases...`)
  const useCases = initializeUseCases({
    transportGateway,
    scenarioGateway,
    navaidsGateway,
    atsRoutesGateway,
    proceduresGateway,
    airportGateway,
  })
  debug(`Initialize use-cases: ok`)

  for (const messageType of [
    SocketMsgType.MSG_TALK,
    SocketMsgType.MSG_GENERAL,
    SocketMsgType.MSG_MOUSE,
  ]) {
    transportGateway.attachHandler(messageType, async (msgType, payload) => {
      if (isShuttingDown) return
      ;({ context } = await useCases.handleCommand({
        msgType,
        msgPayload: payload,
        context,
        useCases,
      }))
    })
  }

  const close = (): Promise<void> => {
    if (closing) return closing
    isShuttingDown = true
    if (interval) clearInterval(interval)
    for (const plane of context.planes) plane.actor?.stop()
    closing = closeSocket()
    return closing
  }

  const listen = async (port = config.PARAMS.port, host = '127.0.0.1') => {
    if (isShuttingDown) throw new Error('Application is shutting down')
    if (httpServer.listening)
      throw new Error('Application is already listening')
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject)
      httpServer.listen(port, host, () => {
        httpServer.removeListener('error', reject)
        resolve()
      })
    })
    interval = setInterval(() => {
      useCases.timerTick({ context, useCases }).catch((error) => debug(error))
    }, 2000)
    return httpServer.address()
  }

  return { httpServer, context, useCases, listen, close }
}

export const main = async () => {
  const app = createApplication()
  const shutdown = () => {
    const timeout = setTimeout(
      () => process.exit(1),
      config.IS_PRODUCTION ? 25000 : 5000
    )
    timeout.unref()
    app
      .close()
      .then(() => {
        clearTimeout(timeout)
        process.removeListener('SIGTERM', shutdown)
        process.removeListener('SIGINT', shutdown)
      })
      .catch((error) => {
        debug(error)
        process.exitCode = 1
      })
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  try {
    await app.listen(config.PARAMS.port, '0.0.0.0')
    debug(`Ready on port ${config.PARAMS.port}`)
  } catch (error) {
    await app.close()
    process.removeListener('SIGTERM', shutdown)
    process.removeListener('SIGINT', shutdown)
    throw error
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
