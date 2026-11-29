import * as LoadHandleCommand from './usecases/HandleCommand'
import * as LoadScenario from './usecases/LoadScenario'
import * as LoadDispatch from './usecases/Dispatch'
import * as TimerTick from './usecases/TimerTick'

import * as TestPlanes from './usecases/TestPlanes'

import { Deps } from './gateways'
import { Simulation } from './Simulation'
import { Coordinator } from '../application/Coordinator'

export const initializeUseCases = (
  deps: Deps,
  simulation: Simulation,
  commandPrefix = '!',
  coordinator = new Coordinator(),
  installed: () => void = () => undefined
) => {
  const dispatch = LoadDispatch.createUseCase({
    ...deps,
  })
  const timerTick = TimerTick.createUseCase(simulation)

  const handleCommand = LoadHandleCommand.createUseCase(
    simulation,
    commandPrefix
  )
  const loadScenario = LoadScenario.createUseCase(
    deps,
    simulation,
    coordinator,
    installed
  )

  const testPlanes = TestPlanes.createUseCase(simulation)

  return {
    dispatch,
    timerTick,
    handleCommand,
    loadScenario,
    testPlanes,
  }
}

export type UseCases = ReturnType<typeof initializeUseCases>
