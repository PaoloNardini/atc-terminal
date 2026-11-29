import type { Connection } from '../socket'

export interface SpeechOutput {
  readonly supported: boolean
  speak(text: string): Promise<void>
  cancel(): void
  dispose(): void
}
export class BrowserSpeechOutput implements SpeechOutput {
  readonly supported =
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  private finish?: () => void
  speak(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = 'en-GB'
      utterance.rate = 1
      const voice = speechSynthesis
        .getVoices()
        .find((voice) => voice.lang.toLowerCase().startsWith('en'))
      if (voice) utterance.voice = voice
      this.finish = resolve
      utterance.onend = () => {
        this.finish = undefined
        resolve()
      }
      utterance.onerror = (event) => {
        this.finish = undefined
        event.error === 'canceled' || event.error === 'interrupted'
          ? resolve()
          : reject(Error(`Speech unavailable: ${event.error}`))
      }
      speechSynthesis.speak(utterance)
    })
  }
  cancel() {
    if (this.supported) speechSynthesis.cancel()
    this.finish?.()
    this.finish = undefined
  }
  dispose() {
    this.cancel()
  }
}

/** One user-activated output endpoint per workspace. Only new pilot radio events are spoken. */
export class WorkspaceSpeech {
  enabled = false
  pending = false
  readonly supported: boolean
  private release?: () => void
  private queue: string[] = []
  private speaking = false
  private disposed = false
  private generation = ''
  private seen = new Set<string>()
  private unsubscribe: () => void
  constructor(
    private workspace: string,
    connection: Connection,
    private changed: () => void,
    private notice: (text: string) => void,
    private output: SpeechOutput = new BrowserSpeechOutput()
  ) {
    this.supported = output.supported
    this.unsubscribe = connection.subscribe((change) => {
      const state = connection.state,
        generation = `${state.simulationId}/${state.generation}`
      if (generation !== this.generation || !state.synchronized) {
        this.generation = generation
        this.cancel()
        this.seen.clear()
      }
      if (change !== 'radio') return
      const entry = state.communications[state.communications.length - 1]
      if (!entry || entry.speaker !== 'pilot' || this.seen.has(entry.id)) return
      this.seen.add(entry.id)
      if (this.seen.size > 200)
        this.seen.delete(this.seen.values().next().value!)
      if (!this.enabled) return
      if (this.queue.length >= 20) {
        this.notice(
          'Voice queue is full. Pilot replies remain available in Communications.'
        )
        return
      }
      this.queue.push(entry.text)
      void this.pump()
    })
  }
  enable(): Promise<void> {
    if (this.enabled || this.pending || this.disposed) return Promise.resolve()
    if (!this.supported) {
      this.notice(
        'Speech synthesis is not supported in this browser. Text readbacks remain available.'
      )
      return Promise.resolve()
    }
    this.pending = true
    this.changed()
    return new Promise((resolve) => {
      void navigator.locks
        .request(
          `atc:${this.workspace}:speech-output`,
          { ifAvailable: true },
          async (lock) => {
            this.pending = false
            if (!lock || this.disposed) {
              if (!lock)
                this.notice(
                  'Voice readbacks are active in another workspace window. Disable them there first.'
                )
              this.changed()
              resolve()
              return
            }
            await new Promise<void>((release) => {
              this.release = release
              this.enabled = true
              this.changed()
              resolve()
            })
          }
        )
        .catch((error) => {
          this.pending = false
          this.notice(String(error))
          this.changed()
          resolve()
        })
    })
  }
  disable() {
    this.enabled = false
    this.cancel()
    this.release?.()
    this.release = undefined
    this.changed()
  }
  private cancel() {
    this.queue = []
    this.output.cancel()
  }
  private async pump() {
    if (this.speaking) return
    this.speaking = true
    try {
      while (this.enabled && this.queue.length && !this.disposed) {
        const text = this.queue.shift()!
        try {
          await this.output.speak(text)
        } catch (error) {
          this.notice(String(error))
          this.disable()
        }
      }
    } finally {
      this.speaking = false
    }
  }
  dispose() {
    this.disposed = true
    this.unsubscribe()
    this.disable()
    this.output.dispose()
  }
}
