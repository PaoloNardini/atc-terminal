import { createApplication } from '../../start'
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
