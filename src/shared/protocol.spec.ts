import { createApplication } from '../start'
import { Plane } from '../core/entities/Plane'
import { simulationSnapshot } from '../core/snapshots'
import {
  SimulationSnapshot,
  GeneralRequest,
  TalkRequest,
  MouseRequest,
} from './protocol'
import { DisplayState } from './display-state'

it('serializes only explicit data fields and gives aircraft stable identities', async () => {
  const app = createApplication()
  const plane = new Plane()
  app.context.planes.push(plane)
  try {
    const data = JSON.parse(JSON.stringify(simulationSnapshot(app.context)))
    expect(SimulationSnapshot.is(data)).toBe(true)
    expect(data.planes[0].id).toBe(plane.id)
    expect(data.planes[0]).not.toHaveProperty('actor')
    expect(data).not.toHaveProperty('parameters')
    expect(data.planes[0]).not.toHaveProperty('route')
    expect(simulationSnapshot(app.context).planes[0].id).toBe(plane.id)
    const scoped = simulationSnapshot(app.context, ['planes'])
    expect(scoped.scenario).toBeNull()
    expect(scoped.planes).toHaveLength(1)
  } finally {
    await app.close()
  }
})

it('rejects malformed input before it reaches the command handler', () => {
  expect(TalkRequest.is({ requestId: 'a', text: 17 })).toBe(false)
  expect(TalkRequest.is({ requestId: 'a', text: ' '.repeat(4) })).toBe(false)
  expect(TalkRequest.is({ requestId: 'a', text: 'X'.repeat(513) })).toBe(false)
  expect(
    GeneralRequest.is({
      type: 'SYNC',
      clientId: 'a',
      subscriptions: ['unknown'],
    })
  ).toBe(false)
  expect(MouseRequest.is({ e: 'click', x: Infinity, y: 0 })).toBe(false)
})

it('replaces snapshot state without duplicates and rejects stale incremental messages', async () => {
  const app = createApplication()
  const plane = new Plane()
  app.context.planes.push(plane)
  try {
    const state = new DisplayState()
    const snapshot = simulationSnapshot(app.context)
    expect(state.apply(snapshot)).toBe(true)
    expect(state.apply(snapshot)).toBe(true)
    expect(state.planes.size).toBe(1)
    const update = {
      simulationId: snapshot.simulationId,
      time: snapshot.time,
      generation: 0,
      revision: 1,
      type: 'UPDATE_PLANE' as const,
      plane: { ...snapshot.planes[0], heading: 90 },
    }
    expect(state.apply(update)).toBe(true)
    expect(state.apply(snapshot)).toBe(false)
    expect(state.planes.get(plane.id)?.heading).toBe(90)
    expect(state.apply({ ...update, generation: -1, revision: 2 })).toBe(false)
    expect(
      state.apply({ ...snapshot, generation: 1, revision: 2, planes: [] })
    ).toBe(true)
    expect(state.planes.size).toBe(0)
  } finally {
    await app.close()
  }
})

it('deduplicates shared command history, rejects stale generations and clears history on replacement', async () => {
  const app = createApplication()
  try {
    const state = new DisplayState(),
      snapshot = simulationSnapshot(app.context)
    state.apply(snapshot)
    const entry = {
      id: 'radio-1',
      generation: snapshot.generation,
      elapsedSeconds: 0,
      text: 'PLANE0 H180',
      result: {
        status: 'success' as const,
        message: 'applied',
        appliedActions: ['H180'],
      },
    }
    const message = {
      ...snapshot,
      type: 'COMMUNICATION' as const,
      revision: 1,
      entry,
    }
    expect(state.apply(message)).toBe(true)
    expect(state.apply({ ...message, revision: 2 })).toBe(true)
    expect(state.communications).toHaveLength(1)
    expect(state.apply({ ...message, generation: -1, revision: 3 })).toBe(false)
    expect(
      state.apply({
        ...snapshot,
        generation: 1,
        revision: 3,
        communications: [],
      })
    ).toBe(true)
    expect(state.communications).toEqual([])
    expect(
      TalkRequest.is({ requestId: 'a', text: 'PLANE0 H180', panelId: 17 })
    ).toBe(false)
    expect(
      TalkRequest.is({ requestId: 'a', text: 'PLANE0 H180', planeId: '' })
    ).toBe(false)
  } finally {
    await app.close()
  }
})
