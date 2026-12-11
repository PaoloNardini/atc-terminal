import { checkInMessage } from './core/check-in'
import { atcRadioMessage, radioSpeech, timeGreeting } from './core/phraseology'
import { stationName, awaitPilotAnswer } from './core/pilot-radio'
import { pilotReadback } from './core/readback'
import { radioAirport } from './core/airport-radio'
import { formatRadioAltitudeUnits } from './shared/altitude-units'
import { initializeUseCases } from './core'
import { createNewHttpServer } from './gateways/http'
import * as config from './config'
import D from 'debug'
import { randomUUID } from 'crypto'
import { CoordinationRequest } from './shared/protocol'
import type { CommandMetadata, CommandResult } from './shared/protocol'
import type { Subscription } from './shared/protocol'
import { createNewSocket } from './infrastructure/socket'
import { SocketMsgType } from './core/entities'
import { makeScenarioGateway } from './infrastructure/navdata/sqlLiteGateway/Scenario'
import type { ScenarioGateway } from './core/gateways/ScenarioGateway'
import { Simulation } from './core/Simulation'
import { parseRadio } from './core/commands'
import { Coordinator } from './application/Coordinator'
import { Scheduler } from './infrastructure/timing/Scheduler'
const debug = D('app:start')

export const createApplication = (
  options: {
    scenarioGateway?: ScenarioGateway
    now?: () => number
    random?: () => number
    simulationId?: string
    utcStart?: number
  } = {}
) => {
  const simulation = new Simulation({
    ...options,
    utcStart: options.utcStart ?? Date.now(),
  })
  const context = simulation.context
  let isShuttingDown = false
  let interval: ReturnType<typeof setInterval> | undefined
  let closing: Promise<void> | undefined
  const scenarioGateway =
    options.scenarioGateway ?? makeScenarioGateway(config.PARAMS.sqliteDbPath)
  const httpServer = createNewHttpServer({
    scenarioGateway,
    isServerShuttingDown: () => isShuttingDown,
  })
  const {
    transportGateway,
    setSnapshotHandler,
    close: closeSocket,
  } = createNewSocket({
    httpServer,
  })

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
  const recordCommand = async (
    text: unknown,
    result: CommandResult,
    metadata?: CommandMetadata
  ) => {
    if (typeof text !== 'string') return result
    const parsed = parseRadio(text, config.PARAMS.talk_general_prefix)
    const callsign = parsed.type === 'aircraft' ? parsed.callsign : undefined
    const exact = callsign
      ? context.planes.filter((p) =>
          metadata?.planeId
            ? p.id === metadata.planeId && p.callsign === callsign
            : p.callsign === callsign
        )
      : []
    const matches = !callsign
      ? []
      : metadata?.planeId || exact.length
        ? exact
        : context.planes.filter((p) => p.callsign?.startsWith(callsign))
    const plane = matches.length === 1 ? matches[0] : undefined
    const actions =
      parsed.type === 'aircraft'
        ? parsed.actions
            .slice(0, result.appliedActions.length)
            .map((item) => item.action)
        : []
    const aircraft = plane?.callsign
      ? {
          callsign: plane.callsign,
          runway: plane.runway?.name,
          altitude: plane.fl,
          grounded: plane.motion.GROUND,
          approach: plane.navigation.approach?.procedure,
          turnQuestion: plane.pilotRadio.turnQuestion,
          descentRecovery: plane.pilotRadio.descentRecovery?.request.procedure,
          station: stationName(context, plane),
          towerStation: radioAirport(context, plane)?.communications?.some(
            (record) => record.type === 'TWR'
          )
            ? stationName(context, plane, 'TWR')
            : undefined,
          transitionAltitudeFeet: radioAirport(context, plane)
            ?.transitionAltitudeFeet,
          greeting: timeGreeting(simulation.utcNow),
        }
      : undefined
    const radioText = aircraft
      ? formatRadioAltitudeUnits(
          atcRadioMessage(aircraft, actions, result),
          aircraft
        )
      : ''
    const entry = {
      id: randomUUID(),
      generation: context.generation,
      elapsedSeconds: context.elapsedSeconds,
      recordedAt: new Date(simulation.utcNow).toISOString(),
      text: radioText || text,
      rawCommand: text,
      speechText: radioText
        ? radioSpeech(radioText, aircraft?.callsign, context.scenario.waypoints)
        : undefined,
      callsign: aircraft?.callsign,
      kind: 'command' as const,
      result,
      speaker: 'atc' as const,
      panelId: metadata?.panelId,
      planeId: plane?.id ?? metadata?.planeId,
    }
    context.communications = [...context.communications, entry].slice(-100)
    await useCases.dispatch({
      context,
      msgType: SocketMsgType.MSG_RADIO,
      payload: { type: 'COMMUNICATION', entry },
    })
    if (aircraft && plane && result.status !== 'error' && actions.length) {
      const checkIn = actions.length === 1 && actions[0].type === 'release'
      if (
        checkIn &&
        (plane.control !== 'local' || plane.pilotRadio.checkInSent)
      )
        return result
      const replyText = checkIn
        ? checkInMessage(context, plane, simulation.utcNow)
        : formatRadioAltitudeUnits(
            pilotReadback(aircraft, actions, result),
            aircraft
          )
      if (!replyText) return result
      const altitude = [...actions]
        .reverse()
        .find((action) => action.type === 'altitude')
      if (
        altitude?.type === 'altitude' &&
        !aircraft.grounded &&
        altitude.feet !== aircraft.altitude
      )
        plane.actor.send({ type: 'Altitude read back', target: altitude.feet })
      if (checkIn)
        plane.updateRadio({ awaitingCheckIn: false, checkInSent: true })
      if (checkIn)
        awaitPilotAnswer(context, plane, { kind: 'check-in', key: 'check-in' })
      const recoveryRequest =
        !!aircraft.descentRecovery &&
        actions.some((action) =>
          ['approach', 'procedure', 'confirm'].includes(action.type)
        )
      if (recoveryRequest)
        awaitPilotAnswer(context, plane, {
          kind: 'request',
          key: `descent-recovery:${plane.pilotRadio.descentRecovery!.fix}`,
        })
      const reply = {
        id: randomUUID(),
        generation: context.generation,
        elapsedSeconds: context.elapsedSeconds,
        recordedAt: entry.recordedAt,
        panelId: metadata?.panelId,
        planeId: plane.id,
        speaker: 'pilot' as const,
        callsign: aircraft.callsign,
        replyTo: entry.id,
        kind: checkIn
          ? ('check-in' as const)
          : recoveryRequest
            ? ('request' as const)
            : ('readback' as const),
        requestReason: recoveryRequest ? ('descent' as const) : undefined,
        voiceIndex: plane.voiceIndex,
        result,
        text: replyText,
        speechText: radioSpeech(
          replyText,
          aircraft.callsign,
          context.scenario.waypoints
        ),
      }
      context.communications = [...context.communications, reply].slice(-100)
      await useCases.dispatch({
        context,
        msgType: SocketMsgType.MSG_RADIO,
        payload: { type: 'COMMUNICATION', entry: reply },
      })
    }
    return result
  }
  for (const messageType of [
    SocketMsgType.MSG_TALK,
    SocketMsgType.MSG_GENERAL,
    SocketMsgType.MSG_MOUSE,
  ]) {
    transportGateway.attachHandler(
      messageType,
      (msgType, payload, metadata) => {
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
              .handleCommand({
                msgType,
                msgPayload: payload,
                context,
                useCases,
                planeId: metadata?.planeId,
              })
              .then((output) =>
                coordinator.run(() =>
                  recordCommand(payload, output.result, metadata)
                )
              )
          }
        }
        return coordinator.run(async () => {
          if (isShuttingDown)
            return {
              status: 'error',
              message: 'Server is shutting down',
              appliedActions: [],
            }
          if (
            msgType === SocketMsgType.MSG_TALK ||
            payload === 'RESET' ||
            CoordinationRequest.is(payload)
          )
            await scheduler.settle()
          const output = await useCases.handleCommand({
            msgType,
            msgPayload: payload,
            context,
            useCases,
            planeId: metadata?.planeId,
          })
          // Do not charge pre-command wall time at a newly selected speed or after reset.
          if (
            output.result.appliedActions.some((action) =>
              [
                'RESET',
                'PAUSE',
                'RESUME',
                'X1',
                'X2',
                'X3',
                'X5',
                'LOADSCENARIO',
              ].includes(action)
            )
          )
            scheduler.rebase()
          return msgType === SocketMsgType.MSG_TALK
            ? recordCommand(payload, output.result, metadata)
            : output.result
        })
      }
    )
  }

  const drainLoads = useCases.loadScenario.drain
  const close = (): Promise<void> => {
    if (closing) return closing
    isShuttingDown = true
    if (interval) clearInterval(interval)
    closing = drainLoads()
      .then(() => coordinator.drain())
      .then(async () => {
        await scenarioGateway.close?.()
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
