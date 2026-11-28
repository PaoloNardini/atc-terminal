import { createApplication } from '../../start'
import { Scenario } from '../entities/Scenario'
import { SocketMsgType } from '../entities/SocketMsgType'

it('assembles the bundled ROME scenario and broadcasts its navigation data', async () => {
  const app = createApplication()
  const dispatch = jest.spyOn(app.useCases, 'dispatch')
  try {
    await app.useCases.loadScenario({
      context: app.context,
      useCases: app.useCases,
    })
    const { scenario } = app.context
    expect(scenario.airports.map((airport) => airport.icao)).toEqual(
      expect.arrayContaining(['LIRF', 'LIRA'])
    )
    expect(scenario.runways.length).toBeGreaterThan(0)
    expect(Object.keys(scenario.waypoints).length).toBeGreaterThan(0)
    expect(scenario.atsRoutes.length).toBeGreaterThan(0)
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        msgType: SocketMsgType.MSG_SCENARIO,
        payload: { type: 'SCENARIO', scenario },
      })
    )
  } finally {
    await app.close()
  }
})

it('restores the prior scenario and geographic parameters when a loader fails', async () => {
  const { createUseCase } = await import('./LoadScenario')
  const app = createApplication()
  const previous = app.context.scenario
  const latitude = app.context.parameters.latitudeCenter
  const loader = createUseCase({
    scenarioGateway: {
      loadScenarioByName: async () => {
        app.context.parameters.latitudeCenter = 10
        return Object.assign(new Scenario(), { airports: [{ icao: 'TEST' }] })
      },
      loadScenarioByAirportCode: async () => previous,
    },
    airportGateway: {
      loadAirportByIcao: async () => {
        throw new Error('load failed')
      },
    },
    navaidsGateway: {
      loadWaypointsByCoordinates: async () => ({}),
      loadNavaidsByCoordinates: async () => undefined,
    },
    atsRoutesGateway: { loadAtsRoutesByCoordinates: async () => [] },
    proceduresGateway: { loadProceduresByAirport: async () => [] },
    transportGateway: {
      sendMessage: async () => undefined,
      attachHandler: () => undefined,
    },
  })
  try {
    await expect(
      loader({ context: app.context, useCases: app.useCases })
    ).rejects.toThrow('load failed')
    expect(app.context.scenario).toBe(previous)
    expect(app.context.parameters.latitudeCenter).toBe(latitude)
    expect(app.context.revision).toBe(0)
  } finally {
    await app.close()
  }
})
