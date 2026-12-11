import type { UseCases } from '..'
import { SocketMsgType } from '../entities/SocketMsgType'
import { Context } from '../entities/Context'
import type { Simulation } from '../Simulation'
import { parseRadio } from '../commands'
import type { CommandResult } from '../../shared/protocol'
import { CoordinationRequest, CommandText } from '../../shared/protocol'
import { aircraftProfile } from '../aircraft-types'

export const useCaseName = 'handle-command'
export type Input = {
  msgType: SocketMsgType
  msgPayload: unknown
  context: Context
  useCases: UseCases
  planeId?: string
}
export type Output = { context: Context; result: CommandResult }
const success = (
  message: string,
  appliedActions: string[] = []
): CommandResult => ({ status: 'success', message, appliedActions })

export const createUseCase =
  (simulation: Simulation, commandPrefix = '!') =>
  async (input: Input): Promise<Output> => {
    const { context, useCases, msgType, msgPayload } = input
    const reset = async () => {
      if (context.scenario.name)
        simulation.startTraffic(context.traffic.complexity)
      else simulation.reset()
      await useCases.dispatch({
        context,
        msgType: SocketMsgType.MSG_GENERAL,
        payload: { type: 'SNAPSHOT' },
      })
      return success('Simulation reset', ['RESET'])
    }
    if (msgType === SocketMsgType.MSG_GENERAL) {
      if (CoordinationRequest.is(msgPayload)) {
        try {
          simulation.coordinateFlight(msgPayload)
          await useCases.dispatch({
            context,
            msgType: SocketMsgType.MSG_GENERAL,
            payload: { type: 'SNAPSHOT' },
          })
          return {
            context,
            result: success(
              'Background controller applied coordinated clearance',
              ['COORDINATE']
            ),
          }
        } catch (error) {
          return {
            context,
            result: {
              status: 'error',
              message:
                error instanceof Error ? error.message : 'Coordination failed',
              appliedActions: [],
            },
          }
        }
      }
      if (msgPayload === 'SYNC' || msgPayload === 'INIT')
        return { context, result: success('Snapshot synchronized') }
      if (msgPayload === 'RESET') return { context, result: await reset() }
    }
    if (msgType === SocketMsgType.MSG_MOUSE)
      return { context, result: success('Mouse input received') }
    if (msgType !== SocketMsgType.MSG_TALK || !CommandText.is(msgPayload)) {
      return {
        context,
        result: {
          status: 'error',
          message: 'Invalid command message',
          appliedActions: [],
        },
      }
    }
    const parsed = parseRadio(msgPayload, commandPrefix)
    if (parsed.type === 'control') {
      const [control, ...arguments_] = parsed.action.split(' ')
      if (
        control !== 'RWY' &&
        arguments_.length &&
        (!['LS', 'LOADSCENARIO', 'START', 'RESET', 'P+', 'ADDPLANE'].includes(
          control
        ) ||
          arguments_.length !== 1 ||
          !/^[A-Z0-9_-]{1,32}$/.test(arguments_[0]))
      )
        return {
          context,
          result: {
            status: 'error',
            message: 'Invalid simulation command arguments',
            appliedActions: [],
          },
        }
      try {
        switch (control) {
          case 'RWY':
            if (
              arguments_.length !== 2 ||
              !/^[A-Z0-9]{4}$/.test(arguments_[0]) ||
              !/^[0-9]{2}[LCRT]?$/.test(arguments_[1])
            )
              return {
                context,
                result: {
                  status: 'error',
                  message: 'Use !RWY ICAO RUNWAY',
                  appliedActions: [],
                },
              }
            simulation.cycleRunway(arguments_[0], arguments_[1])
            await useCases.dispatch({
              context,
              msgType: SocketMsgType.MSG_GENERAL,
              payload: { type: 'SNAPSHOT' },
            })
            return {
              context,
              result: success(
                'Runway status updated; review highlighted conflicts',
                ['RWY']
              ),
            }
          case 'START':
          case 'RESET':
            simulation.startTraffic(
              Number(arguments_[0] ?? context.traffic.complexity)
            )
            await useCases.dispatch({
              context,
              msgType: SocketMsgType.MSG_GENERAL,
              payload: { type: 'SNAPSHOT' },
            })
            return {
              context,
              result: success('Scheduled simulation started', [
                'RESET',
                'START',
              ]),
            }
          case 'LS':
          case 'LOADSCENARIO':
            await useCases.loadScenario({
              context,
              useCases,
              name: arguments_[0],
            })
            return {
              context,
              result: success('Scenario loaded', ['LOADSCENARIO']),
            }
          case 'PAUSE':
          case 'RESUME':
          case 'X1':
          case 'X2':
          case 'X3':
          case 'X5':
            if (control === 'PAUSE' || control === 'RESUME')
              simulation.setPaused(control === 'PAUSE')
            else
              simulation.setRate(
                ({ X1: 1, X2: 2, X3: 3, X5: 5 } as const)[control]
              )
            await useCases.dispatch({
              context,
              msgType: SocketMsgType.MSG_GENERAL,
              payload: { type: 'SNAPSHOT' },
            })
            return {
              context,
              result: success('Simulation timing updated', [control]),
            }
          case 'P+':
          case 'ADDPLANE':
            if (!context.scenario.name)
              throw Error('Select an airport before adding aircraft')
            await useCases.testPlanes({
              context,
              useCases,
              aircraft:
                arguments_[0] && arguments_[0] !== 'AUTO'
                  ? aircraftProfile(arguments_[0]).type
                  : undefined,
            })
            return { context, result: success('Aircraft added', ['ADDPLANE']) }
          default:
            return {
              context,
              result: {
                status: 'error',
                message: 'Unknown simulation command',
                appliedActions: [],
              },
            }
        }
      } catch (error) {
        return {
          context,
          result: {
            status: 'error',
            message:
              ['START', 'RESET', 'RWY'].includes(control) &&
              error instanceof Error
                ? error.message
                : 'Simulation command failed; no completion acknowledged',
            appliedActions: [],
          },
        }
      }
    }
    const callsign = parsed.callsign
    if (
      !input.planeId &&
      !parsed.error &&
      parsed.actions.length === 1 &&
      parsed.actions[0].action.type === 'release'
    ) {
      const flights = context.traffic.flights.filter(
        (f) => !f.planeId && f.status === 'scheduled' && f.callsign === callsign
      )
      if (
        flights.length === 1 &&
        !context.planes.some((p) => p.callsign === callsign)
      ) {
        flights[0].releaseRequested = true
        flights[0].releaseRequestedAt ??= context.elapsedSeconds
        await useCases.dispatch({
          context,
          msgType: SocketMsgType.MSG_GENERAL,
          payload: { type: 'SNAPSHOT' },
        })
        return {
          context,
          result: success(
            'Ready for handoff; awaiting the releasing controller',
            ['REL']
          ),
        }
      }
    }
    if (
      input.planeId &&
      !context.planes.some(
        (p) => p.id === input.planeId && p.callsign === callsign
      )
    )
      return {
        context,
        result: {
          status: 'error',
          message: 'Aircraft identity changed; select the aircraft again',
          appliedActions: [],
        },
      }
    const exact = context.planes.filter((p) =>
      input.planeId ? p.id === input.planeId : p.callsign === callsign
    )
    const matches = exact.length
      ? exact
      : context.planes.filter((p) => p.callsign?.startsWith(callsign))
    if (matches.length !== 1)
      return {
        context,
        result: {
          status: 'error',
          message: matches.length
            ? 'Ambiguous callsign; enter the complete callsign'
            : 'Aircraft not found',
          appliedActions: [],
        },
      }
    const plane = matches[0]
    const appliedActions: string[] = []
    let failure: string | undefined
    for (const item of parsed.actions) {
      try {
        simulation.applyCommand({ planeId: plane.id, action: item.action })
        appliedActions.push(item.text)
      } catch (error) {
        failure = error instanceof Error ? error.message : 'Instruction failed'
        break
      }
    }
    failure ??= parsed.error
    if (appliedActions.length)
      await useCases.dispatch({
        context,
        msgType: SocketMsgType.MSG_PLANES,
        payload: { type: 'UPDATE_PLANE', plane },
      })
    return {
      context,
      result: failure
        ? {
            status: appliedActions.length ? 'partial' : 'error',
            message: failure,
            appliedActions,
          }
        : success(
            plane.pilotRadio.descentRecovery
              ? `Unable approach ${plane.pilotRadio.descentRecovery.request.procedure}: high on profile; awaiting holding, delay vectors or 360 descent clearance`
              : 'Instructions applied; maneuver completion is separate',
            appliedActions
          ),
    }
  }
export type HandleCommand = ReturnType<typeof createUseCase>
