/** Development-only Vite entry. Not included in the production build or connected to a simulation. */
import { Canvas } from './graphic/canvas'
import type { PlaneSnapshot, ScenarioSnapshot } from '../../src/shared/protocol'
import baseline from '../../docs/validation/rome-baseline.json'

export const benchmarkPlane = (i: number, count = 20): PlaneSnapshot => ({
  id: `fixed${i}`,
  callsign: `T${i}`,
  completeCallsign: `T${i}`,
  aircraft: 'B738',
  latitude:
    41.65 +
    Math.floor(i / (count === 20 ? 5 : 20)) * (count === 20 ? 0.15 : 0.025),
  longitude:
    11.8 + (i % (count === 20 ? 5 : 20)) * (count === 20 ? 0.13 : 0.035),
  heading: (i * 37) % 360,
  heading_target: 0,
  speed: 250,
  speed_target: 250,
  fl: 18000,
  fl_target: 18000,
  fl_cleared: 18000,
  fl_initial: -1,
  fl_final: -1,
  climb: 0,
  turn: 0,
  status: '',
})
const canvas = new Canvas()
const scenario: ScenarioSnapshot = { ...baseline, weather: [] }
const run = async (count: number) => {
  const planes = Array.from({ length: count }, (_, i) =>
    benchmarkPlane(i, count)
  )
  canvas.replaceState(scenario, planes)
  // Warm font atlases, graphics and shader compilation before timing steady-state submission.
  canvas.app.render()
  const samples: number[] = []
  for (let i = 0; i < 80; i++) {
    const start = performance.now()
    for (const plane of planes) canvas.upsertPlane(plane)
    canvas.app.render()
    samples.push(performance.now() - start)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  samples.sort((a, b) => a - b)
  return {
    count,
    medianMs: samples[40],
    p95Ms: samples[76],
    objects: canvas.navigation.children.length + canvas.planes.size * 3,
  }
}
const ready = canvas.init()
const benchmark = { canvas, scenario, run, ready, benchmarkPlane }
Object.assign(window, { radarBenchmark: benchmark })
window.addEventListener('pagehide', canvas.dispose, { once: true })
if (import.meta.hot) import.meta.hot.dispose(canvas.dispose)
