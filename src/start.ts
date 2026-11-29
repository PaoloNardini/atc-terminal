import { initializeUseCases } from './core'
import { createNewHttpServer } from './gateways/http'
import * as config from './config'
import D from 'debug'
import type { Subscription } from './shared/protocol'
import { createNewSocket } from './infrastructure/socket'
import { SocketMsgType } from './core/entities'
import { makeScenarioGateway } from './infrastructure/navdata/plainTextGateway/Scenario'
import { Simulation } from './core/Simulation'
import { parseRadio } from './core/commands'
import { Coordinator } from './application/Coordinator'
import { Scheduler } from './infrastructure/timing/Scheduler'
const debug = D('app:start')

export const createApplication = (
  options: {
    now?: () => number
    random?: () => number
    simulationId?: string
  } = {}
) => {
  const simulation = new Simulation(options)
  const context = simulation.context
  let isShuttingDown = false
  let interval: ReturnType<typeof setInterval> | undefined
  let closing: Promise<void> | undefined
  const httpServer = createNewHttpServer({
    isServerShuttingDown: () => isShuttingDown,
  })
  const {
    transportGateway,
    setSnapshotHandler,
    close: closeSocket,
  } = createNewSocket({
    httpServer,
  })

  const scenarioGateway = makeScenarioGateway()
  const coordinator = new Coordinator()

  debug(`Initialize use-cases...`)
  const useCases = initializeUseCases(
    {
      transportGateway,
      scenarioGateway,
    },
    simulation,
    config.PARAMS.talk_general_prefix,
    coordinator,
    () => scheduler.rebase()
  )
  debug(`Initialize use-cases: ok`)

  const scheduler = new Scheduler(
    coordinator,
    (elapsedSeconds) =>
      useCases.timerTick({ context, useCases, elapsedSeconds }),
    options.now,
    () => context.generation
  )
  setSnapshotHandler((subscriptions: Subscription[]) =>
    coordinator.run(async () => simulation.snapshot(subscriptions))
  )
  for (const messageType of [
    SocketMsgType.MSG_TALK,
    SocketMsgType.MSG_GENERAL,
    SocketMsgType.MSG_MOUSE,
  ]) {
    transportGateway.attachHandler(messageType, (msgType, payload) => {
      // Loading owns its own request queue and joins this coordinator only to install.
      if (msgType === SocketMsgType.MSG_TALK && typeof payload === 'string') {
        const parsed = parseRadio(payload, config.PARAMS.talk_general_prefix)
        if (
          parsed.type === 'control' &&
          ['LS', 'LOADSCENARIO'].includes(parsed.action.split(' ')[0])
        ) {
          if (isShuttingDown)
            return Promise.resolve({
              status: 'error' as const,
              message: 'Server is shutting down',
              appliedActions: [],
            })
          return useCases
            .handleCommand({ msgType, msgPayload: payload, context, useCases })
            .then((output) => output.result)
        }
      }
      return coordinator.run(async () => {
        if (isShuttingDown)
          return {
            status: 'error',
            message: 'Server is shutting down',
            appliedActions: [],
          }
        if (msgType === SocketMsgType.MSG_TALK || payload === 'RESET')
          await scheduler.settle()
        const output = await useCases.handleCommand({
          msgType,
          msgPayload: payload,
          context,
          useCases,
        })
        // Do not charge pre-command wall time at a newly selected speed or after reset.
        if (
          output.result.appliedActions.some((action) =>
            ['RESET', 'PAUSE', 'RESUME', 'X1', 'X2', 'LOADSCENARIO'].includes(
              action
            )
          )
        )
          scheduler.rebase()
        return output.result
      })
    })
  }

  const drainLoads = useCases.loadScenario.drain
  const close = (): Promise<void> => {
    if (closing) return closing
    isShuttingDown = true
    if (interval) clearInterval(interval)
    closing = drainLoads()
      .then(() => coordinator.drain())
      .then(async () => {
        simulation.dispose()
        await closeSocket()
      })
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
    scheduler.rebase()
    interval = setInterval(() => {
      if (!isShuttingDown) scheduler.pulse().catch((error) => debug(error))
    }, 2000)
    return httpServer.address()
  }

  return { httpServer, context, simulation, useCases, listen, close }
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
