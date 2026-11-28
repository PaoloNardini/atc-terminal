import type {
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
  scenario: ScenarioSnapshot | null = null
  planes = new Map<string, PlaneSnapshot>()

  apply(message: SimulationSnapshot | ScenarioMessage | PlaneMessage): boolean {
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
      else this.planes.set(message.plane.id, message.plane)
    }
    this.revision = message.revision
    return true
  }
}
