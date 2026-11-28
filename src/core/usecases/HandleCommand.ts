import type { UseCases } from '..'
import { SocketMsgType } from '../entities/SocketMsgType'
import { Context } from '../entities/Context'
import { Parameters } from '../entities/Parameters'
import { Scenario } from '../entities/Scenario'
import { planeHoldingPattern, planeInterceptRadial } from '../entities/Plane'
import type { Deps } from '../gateways'
import type { CommandResult } from '../../shared/protocol'
import { CommandText } from '../../shared/protocol'
import * as config from '../../config'

export const useCaseName = 'handle-command'
export type Input = {
  msgType: SocketMsgType
  msgPayload: unknown
  context: Context
  useCases: UseCases
}
export type Output = { context: Context; result: CommandResult }
const success = (
  message: string,
  appliedActions: string[] = []
): CommandResult => ({ status: 'success', message, appliedActions })

export const createUseCase =
  (_deps: Deps) =>
  async (input: Input): Promise<Output> => {
    const { context, useCases, msgType, msgPayload } = input
    const reset = async () => {
      for (const plane of context.planes) plane.actor.stop()
      context.planes = []
      context.scenario = new Scenario()
      context.parameters = new Parameters()
      context.mainTimer = context.lastTimer = 0
      context.generation++
      await useCases.dispatch({
        context,
        msgType: SocketMsgType.MSG_GENERAL,
        payload: { type: 'SNAPSHOT' },
      })
      return success('Simulation reset', ['RESET'])
    }
    if (msgType === SocketMsgType.MSG_GENERAL) {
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
    const command = msgPayload.trim().toUpperCase().replace(/\s+/g, ' ')
    if (command.startsWith(config.PARAMS.talk_general_prefix)) {
      const control = command.slice(config.PARAMS.talk_general_prefix.length)
      try {
        switch (control) {
          case 'RESET':
            return { context, result: await reset() }
          case 'LS':
          case 'LOADSCENARIO':
            await useCases.loadScenario({ context, useCases })
            return {
              context,
              result: success('Scenario loaded', ['LOADSCENARIO']),
            }
          case 'P+':
          case 'ADDPLANE':
            await useCases.testPlanes({ context, useCases })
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
      } catch {
        return {
          context,
          result: {
            status: 'error',
            message: 'Simulation command failed; no completion acknowledged',
            appliedActions: [],
          },
        }
      }
    }
    const [callsign, ...words] = command.split(' ')
    const exact = context.planes.filter((p) => p.callsign === callsign)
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
    let remaining = words.join(' ')
    const appliedActions: string[] = []
    let failure: string | undefined
    const number = (value: string, maximum: number) => {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 0 || n > maximum)
        throw new Error(`Value must be between 0 and ${maximum}`)
      return n
    }
    const waypoint = (name: string) => {
      const fix = context.findWaypointByName(name)
      if (!fix) throw new Error(`Waypoint ${name} not found`)
      return fix
    }
    if (!remaining) failure = 'Aircraft instruction is required'
    while (remaining && appliedActions.length < 50) {
      try {
        const match =
          remaining.match(
            /^(HDG|SPD|LEFT|RIGHT|H|S|FL|F|L|R)\s*(\d{1,3})(?=\s|$)/
          ) ||
          remaining.match(/^(PROC|TO)\s*([A-Z0-9]{1,10})(?=\s|$)/) ||
          remaining.match(
            /^(RAD)\s+(\d{1,3})\s+(TO|FROM)\s+([A-Z0-9]{1,10})(?=\s|$)/
          ) ||
          remaining.match(/^(HOLD)\s+([A-Z0-9]{1,10})\s+(\d{1,3})(?=\s|$)/)
        if (!match)
          throw new Error(`Invalid instruction: ${remaining.split(' ')[0]}`)
        const [text, action, a, b, c] = match
        switch (action) {
          case 'H':
          case 'HDG':
            plane.turnToHeading(number(a, 360) % 360, undefined)
            break
          case 'L':
          case 'LEFT':
          case 'R':
          case 'RIGHT':
            plane.turnToHeading(
              number(a, 360) % 360,
              action.startsWith('L') ? 'L' : 'R'
            )
            break
          case 'S':
          case 'SPD':
            plane.setNewSpeed(number(a, 999))
            break
          case 'F':
          case 'FL':
            plane.setNewFL(number(a, 999) * 100)
            break
          case 'TO':
            plane.goToFix(waypoint(a))
            break
          case 'PROC': {
            const routes = context.scenario.atsRoutes.filter(
              (route) => route.name === a
            )
            if (routes.length !== 1)
              throw new Error(
                routes.length
                  ? `Procedure ${a} is ambiguous`
                  : `Procedure ${a} not found`
              )
            plane.followProcedure(routes[0])
            break
          }
          case 'RAD': {
            const radial = number(a, 360) % 360
            const fix = waypoint(c)
            plane.intercept.intercepting = false
            planeInterceptRadial(plane, fix, radial, b === 'TO')
            break
          }
          case 'HOLD': {
            const fix = waypoint(a)
            const radial = number(b, 360) % 360
            planeHoldingPattern(plane, fix, radial, 10, 'R')
            break
          }
        }
        appliedActions.push(text)
        remaining = remaining.slice(text.length).trimStart()
      } catch (error) {
        failure = error instanceof Error ? error.message : 'Instruction failed'
        break
      }
    }
    if (remaining && !failure) failure = 'Maximum 50 actions per command'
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
            'Instructions applied; maneuver completion is separate',
            appliedActions
          ),
    }
  }
export type HandleCommand = ReturnType<typeof createUseCase>
