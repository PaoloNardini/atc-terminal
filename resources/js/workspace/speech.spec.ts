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
    communications: [] as {
      id: string
      speaker: string
      text: string
      kind?: string
      speechText?: string
      result: { status: string; appliedActions: string[] }
    }[],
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
    state.communications.push({
      id: 'old',
      speaker: 'pilot',
      text: 'History',
      result: { status: 'success', appliedActions: ['H180'] },
    })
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
      result: { status: 'success', appliedActions: ['H180'] },
    })
    listener('radio')
    listener('radio')
    await Promise.resolve()
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenLastCalledWith('Maintain heading', 'pilot')
    await first.enable('atc')
    state.communications.push({
      id: 'atc',
      speaker: 'atc',
      text: 'TST1 H180',
      result: { status: 'success', appliedActions: ['H180'] },
    })
    listener('radio')
    await Promise.resolve()
    expect(speak).toHaveBeenLastCalledWith('TST1 H180', 'atc')
    const before = speak.mock.calls.length
    state.communications.push({
      id: 'invalid',
      speaker: 'atc',
      text: 'TST1 BAD',
      result: { status: 'error', appliedActions: [] },
    })
    listener('radio')
    expect(speak).toHaveBeenCalledTimes(before)
    first.disable('pilot')
    expect(first.enabled).toBe(false)
    expect(first.atcEnabled).toBe(true)
    state.communications.push({
      id: 'pilot-request',
      speaker: 'pilot',
      text: 'Request descent, BAW1250.',
      kind: 'request',
      speechText: 'Request descent, B A W one two five zero.',
      result: { status: 'success', appliedActions: [] },
    })
    await first.enable('pilot')
    listener('radio')
    await Promise.resolve()
    expect(speak).toHaveBeenLastCalledWith(
      'Request descent, B A W one two five zero.',
      'pilot'
    )
    state.communications.push({
      id: 'holding-report',
      speaker: 'pilot',
      text: 'TST1, maintain FL 75, inbound to GONGA holding.',
      speechText:
        'T S T one, maintain flight level seven five, inbound to gonga holding.',
      kind: 'report',
      result: { status: 'success', appliedActions: [] },
    })
    listener('radio')
    await Promise.resolve()
    expect(speak).toHaveBeenLastCalledWith(
      'T S T one, maintain flight level seven five, inbound to gonga holding.',
      'pilot'
    )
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

it('uses different installed English voices for ATC and pilots', async () => {
  const names = [
    'window',
    'speechSynthesis',
    'SpeechSynthesisUtterance',
  ] as const
  const originals = names.map((name) =>
    Object.getOwnPropertyDescriptor(globalThis, name)
  )
  const voices = [
    { lang: 'en-GB', name: 'Pilot' },
    { lang: 'en-US', name: 'Controller' },
    { lang: 'en-GB', name: 'Pilot two' },
  ]
  const spoken: { voice?: unknown; rate?: number; onend?: () => void }[] = []
  class Utterance {
    constructor(readonly text: string) {}
  }
  const synthesis = {
    getVoices: () => voices,
    cancel: () => {},
    speak: (utterance: (typeof spoken)[number]) => {
      spoken.push(utterance)
      utterance.onend?.()
    },
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { speechSynthesis: synthesis, SpeechSynthesisUtterance: Utterance },
  })
  Object.defineProperty(globalThis, 'speechSynthesis', {
    configurable: true,
    value: synthesis,
  })
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
    configurable: true,
    value: Utterance,
  })
  try {
    const { BrowserSpeechOutput } = await import('./speech')
    const output = new BrowserSpeechOutput()
    await output.speak('ATC clearance', 'atc')
    await output.speak('Pilot readback', 'pilot', {
      key: 'generation/plane1',
      index: 0,
    })
    await output.speak('Other pilot', 'pilot', {
      key: 'generation/plane2',
      index: 1,
    })
    await output.speak('First pilot again', 'pilot', {
      key: 'generation/plane1',
      index: 0,
    })
    expect(spoken[0].rate).toBeCloseTo(0.8 * 1.3)
    expect(spoken[1].rate).toBeCloseTo(0.95 * 1.3)
    expect(spoken[2].rate).toBeCloseTo(0.99 * 1.3)
    expect(spoken[3].rate).toBe(spoken[1].rate)
    expect(spoken[0].voice).toBe(voices[1])
    expect(spoken[1].voice).toBe(voices[0])
    expect(spoken[2].voice).toBe(voices[2])
    expect(spoken[3].voice).toBe(spoken[1].voice)
  } finally {
    names.forEach((name, index) => {
      if (originals[index])
        Object.defineProperty(globalThis, name, originals[index]!)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
})
