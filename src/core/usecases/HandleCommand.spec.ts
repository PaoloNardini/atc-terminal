import { createApplication } from '../../start'
import { Plane } from '../entities/Plane'
import { SocketMsgType } from '../entities/SocketMsgType'

it('decodes compact and spaced instructions without changing other aircraft', async () => {
  const app = createApplication()
  const plane = new Plane()
  const other = new Plane()
  plane.callsign = 'PLANE0'
  other.callsign = 'PLANE1'
  app.context.planes.push(plane, other)
  try {
    await app.useCases.handleCommand({
      context: app.context,
      useCases: app.useCases,
      msgType: SocketMsgType.MSG_TALK,
      msgPayload: 'PLANE0 H270 S 250 F120',
    })
    expect(plane.heading_target).toBe(270)
    expect(plane.speed_target).toBe(250)
    expect(plane.actor.getSnapshot().context.TARGET_FL).toBe(12000)
    expect(other.actor.getSnapshot().context.TARGET_FL).toBe(0)
  } finally {
    await app.close()
  }
})
