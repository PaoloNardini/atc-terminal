import type {
  TrafficSnapshot,
  TimeMessage,
  RadioMessage,
  Communication,
  PlaneMessage,
  PlaneSnapshot,
  ScenarioMessage,
  ScenarioSnapshot,
  SimulationSnapshot,
} from './protocol'

/** Browser-owned display data; no domain instances are reconstructed from messages. */
export class DisplayState {
  simulationId = ''
  generation = -1
  revision = -1
  synchronized = false
  time: SimulationSnapshot['time'] = {
    elapsedSeconds: 0,
    rate: 1,
    paused: false,
    discardedSeconds: 0,
  }
  traffic: TrafficSnapshot = {
    running: false,
    complexity: 1,
    previewSeconds: 180,
    flights: [],
    issues: [],
  }
  communications: Communication[] = []
  scenario: ScenarioSnapshot | null = null
  planes = new Map<string, PlaneSnapshot>()

  apply(
    message:
      | SimulationSnapshot
      | ScenarioMessage
      | PlaneMessage
      | TimeMessage
      | RadioMessage
  ): boolean {
    if (message.type === 'SNAPSHOT') {
      if (
        message.simulationId === this.simulationId &&
        message.revision < this.revision
      )
        return false
      this.simulationId = message.simulationId
      this.generation = message.generation
      this.traffic = message.traffic ?? {
        running: false,
        complexity: 1,
        previewSeconds: 180,
        flights: [],
        issues: [],
      }
      this.scenario = message.scenario
      this.communications = message.communications ?? []
      this.planes = new Map(message.planes.map((p) => [p.id, p]))
      this.synchronized = true
    } else {
      if (
        !this.synchronized ||
        message.simulationId !== this.simulationId ||
        message.generation !== this.generation ||
        message.revision <= this.revision
      )
        return false
      if (message.type === 'COMMUNICATION')
        this.communications = [
          ...this.communications.filter((e) => e.id !== message.entry.id),
          message.entry,
        ].slice(-100)
      else if (message.type === 'SCENARIO') this.scenario = message.scenario
      else if (message.type !== 'TIME')
        this.planes.set(message.plane.id, message.plane)
    }
    if (message.type === 'TIME' && message.traffic)
      this.traffic = message.traffic
    this.time = message.time
    this.revision = message.revision
    return true
  }
}
