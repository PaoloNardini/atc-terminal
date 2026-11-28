import type {
  TimeMessage,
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
  scenario: ScenarioSnapshot | null = null
  planes = new Map<string, PlaneSnapshot>()

  apply(
    message: SimulationSnapshot | ScenarioMessage | PlaneMessage | TimeMessage
  ): boolean {
    if (message.type === 'SNAPSHOT') {
      if (
        message.simulationId === this.simulationId &&
        message.revision < this.revision
      )
        return false
      this.simulationId = message.simulationId
      this.generation = message.generation
      this.scenario = message.scenario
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
      if (message.type === 'SCENARIO') this.scenario = message.scenario
      else if (message.type !== 'TIME')
        this.planes.set(message.plane.id, message.plane)
    }
    this.time = message.time
    this.revision = message.revision
    return true
  }
}
