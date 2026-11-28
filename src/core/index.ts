import * as LoadHandleCommand from './usecases/HandleCommand'
import * as LoadScenario from './usecases/LoadScenario'
import * as LoadAirlines from './usecases/LoadAirlines'
import * as LoadProcedures from './usecases/LoadProcedures'
import * as LoadAtsRoutes from './usecases/LoadProcedures'
import * as LoadDispatch from './usecases/Dispatch'
import * as TimerTick from './usecases/TimerTick'

import * as TestPlanes from './usecases/TestPlanes'

import { Deps } from './gateways'
import { Simulation } from './Simulation'

export const initializeUseCases = (
  deps: Deps,
  simulation: Simulation,
  commandPrefix = '!'
) => {
  const dispatch = LoadDispatch.createUseCase({
    ...deps,
  })
  const timerTick = TimerTick.createUseCase(simulation)

  const handleCommand = LoadHandleCommand.createUseCase(
    simulation,
    commandPrefix
  )
  const loadScenario = LoadScenario.createUseCase({
    ...deps,
  })
  const loadAirlines = LoadAirlines.createUseCase({
    ...deps,
  })
  const loadProcedures = LoadProcedures.createUseCase({
    ...deps,
  })
  const loadAtsRoutes = LoadAtsRoutes.createUseCase({
    ...deps,
  })

  const testPlanes = TestPlanes.createUseCase(simulation)

  return {
    dispatch,
    timerTick,
    handleCommand,
    loadScenario,
    loadAirlines,
    loadProcedures,
    loadAtsRoutes,
    testPlanes,
  }
}

export type UseCases = ReturnType<typeof initializeUseCases>
