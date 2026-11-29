import { WorkspaceSpeech, type SpeechOutput } from './speech'
import type { Connection } from '../socket'

it('speaks only new pilot events, elects one window, cancels on reset and permits ownership transfer', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const held = new Set<string>()
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (
          name: string,
          _options: unknown,
          callback: (lock: unknown) => Promise<void>
        ) => {
          if (held.has(name)) return callback(null)
          held.add(name)
          try {
            await callback({ name })
          } finally {
            held.delete(name)
          }
        },
      },
    },
  })
  const state = {
    simulationId: 'sim',
    generation: 1,
    synchronized: true,
    communications: [] as { id: string; speaker: string; text: string }[],
  }
  let listener: (change: string) => void = () => {}
  const connection = {
    state,
    subscribe: (fn: typeof listener) => {
      listener = fn
      return () => {}
    },
  } as unknown as Connection
  const speak = jest.fn(async (_text: string) => {})
  const cancel = jest.fn()
  const output: SpeechOutput = {
    supported: true,
    speak,
    cancel,
    dispose: () => {},
  }
  const first = new WorkspaceSpeech(
    'test',
    connection,
    () => {},
    () => {},
    output
  )
  // Separate connection subscription, same browser lock namespace.
  const second = new WorkspaceSpeech(
    'test',
    { ...connection, subscribe: () => () => {} },
    () => {},
    () => {},
    output
  )
  try {
    state.communications.push({ id: 'old', speaker: 'pilot', text: 'History' })
    listener('snapshot')
    await first.enable()
    await second.enable()
    expect(first.enabled).toBe(true)
    expect(second.enabled).toBe(false)
    expect(speak).not.toHaveBeenCalled()
    state.communications.push({
      id: 'new',
      speaker: 'pilot',
      text: 'Maintain heading',
    })
    listener('radio')
    listener('radio')
    await Promise.resolve()
    expect(speak).toHaveBeenCalledTimes(1)
    state.generation++
    listener('snapshot')
    expect(cancel).toHaveBeenCalled()
    first.disable()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await second.enable()
    expect(second.enabled).toBe(true)
  } finally {
    first.dispose()
    second.dispose()
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
})
