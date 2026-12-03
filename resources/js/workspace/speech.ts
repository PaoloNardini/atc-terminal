export type SpeechRole = 'pilot' | 'atc'
export type AircraftVoice = { key: string; index: number }
import type { Connection } from '../socket'

export interface SpeechOutput {
  readonly supported: boolean
  speak(
    text: string,
    role?: SpeechRole,
    aircraft?: AircraftVoice
  ): Promise<void>
  resetVoices?(): void
  cancel(): void
  dispose(): void
}
export class BrowserSpeechOutput implements SpeechOutput {
  readonly supported =
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  private readonly voices = new Map<
    string,
    { voice?: string; pitch: number; rate: number }
  >()
  private finish?: () => void
  speak(
    text: string,
    role: SpeechRole = 'pilot',
    aircraft?: AircraftVoice
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = 'en-GB'
      const voices = speechSynthesis
        .getVoices()
        .filter((voice) => voice.lang.toLowerCase().startsWith('en'))
        .sort((a, b) =>
          (a.voiceURI || a.name).localeCompare(b.voiceURI || b.name)
        )
      const key = role === 'atc' ? 'atc' : (aircraft?.key ?? 'pilot-default')
      let profile = this.voices.get(key)
      if (!profile) {
        const pool = voices.length > 1 ? voices.slice(1) : voices
        const index = aircraft?.index ?? 0
        const voice =
          role === 'atc' ? voices[0] : pool[index % Math.max(1, pool.length)]
        profile = {
          voice: voice ? voice.voiceURI || voice.name : undefined,
          pitch: role === 'atc' ? 0.8 : 1 + (index % 5) * 0.08,
          rate: role === 'atc' ? 0.8 : 0.95 + (index % 3) * 0.04,
        }
        this.voices.set(key, profile)
      }
      const voice = voices.find(
        (voice) => (voice.voiceURI || voice.name) === profile.voice
      )
      if (voice) utterance.voice = voice
      utterance.pitch = profile.pitch
      utterance.rate = profile.rate * 1.3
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
  resetVoices() {
    this.voices.clear()
  }
  cancel() {
    if (this.supported) speechSynthesis.cancel()
    this.finish?.()
    this.finish = undefined
  }
  dispose() {
    this.cancel()
    this.voices.clear()
  }
}

/** One user-activated output endpoint per workspace. Only new valid aircraft radio events are spoken. */
export class WorkspaceSpeech {
  private owner = false
  private pilot = false
  atcEnabled = false
  get enabled() {
    return this.owner && this.pilot
  }
  pending = false
  readonly supported: boolean
  private release?: () => void
  private queue: {
    text: string
    role: SpeechRole
    aircraft?: AircraftVoice
  }[] = []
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
        if (generation !== this.generation) this.output.resetVoices?.()
        this.generation = generation
        this.cancel()
        this.seen.clear()
      }
      if (change !== 'radio' || !state.synchronized) return
      const entry = state.communications[state.communications.length - 1]
      if (!entry || !entry.speaker || this.seen.has(entry.id)) return
      this.seen.add(entry.id)
      if (this.seen.size > 200)
        this.seen.delete(this.seen.values().next().value!)
      if (
        !this.owner ||
        (entry.speaker === 'pilot' ? !this.pilot : !this.atcEnabled)
      )
        return
      if (
        entry.result.status === 'error' ||
        (entry.speaker === 'atc' &&
          entry.result.status !== 'success' &&
          !entry.speechText) ||
        (!entry.result.appliedActions.length &&
          !(
            entry.speaker === 'pilot' &&
            ['request', 'check-in', 'report'].includes(entry.kind ?? '')
          )) ||
        entry.text.trim().startsWith('!')
      )
        return
      if (this.queue.length >= 20) {
        this.notice(
          'Voice queue is full. Pilot replies remain available in Communications.'
        )
        return
      }
      this.queue.push({
        text: entry.speechText ?? entry.text,
        role: entry.speaker,
        aircraft:
          entry.speaker === 'pilot' && entry.planeId
            ? {
                key: `${generation}/${entry.planeId}`,
                index: entry.voiceIndex ?? 0,
              }
            : undefined,
      })
      void this.pump()
    })
  }
  enable(role: SpeechRole = 'pilot'): Promise<void> {
    if (this.pending || this.disposed) return Promise.resolve()
    if (this.owner) {
      if (role === 'pilot') this.pilot = true
      else this.atcEnabled = true
      this.changed()
      return Promise.resolve()
    }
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
              this.owner = true
              if (role === 'pilot') this.pilot = true
              else this.atcEnabled = true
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
  disable(role?: SpeechRole) {
    if (!role || role === 'pilot') this.pilot = false
    if (!role || role === 'atc') this.atcEnabled = false
    this.cancel()
    if (this.pilot || this.atcEnabled) {
      this.changed()
      return
    }
    this.owner = false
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
      while (this.owner && this.queue.length && !this.disposed) {
        const item = this.queue.shift()!
        try {
          if (item.aircraft)
            await this.output.speak(item.text, item.role, item.aircraft)
          else await this.output.speak(item.text, item.role)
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
