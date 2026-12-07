import type { AircraftDraft } from './draft'
import { MAX_APPROACH_DESCENT_FPM, nextApproachDescent } from './approach'

/** ATC-authorized right-hand standard-rate circles; leave only at a full circuit boundary. */
export const guideDescentTurns = (plane: AircraftDraft) => {
  const nav = plane.navigation,
    orbit = nav.orbit
  if (!orbit) return
  if (orbit.remainingDegrees <= 1e-6) {
    orbit.completedCircuits++
    const descent = nav.approach ? nextApproachDescent(plane) : undefined
    if (
      plane.fl <= orbit.altitude + 1 &&
      (!descent || descent.rate <= MAX_APPROACH_DESCENT_FPM + 1e-6)
    ) {
      nav.mode = orbit.previousMode
      nav.orbit = undefined
      plane.pilotRadio.descentRecovery = undefined
      if (nav.mode === 'vector') plane.turnToHeading(orbit.resumeHeading)
      plane.pilotRadio.descentReports.push(
        `Completed 360 turns at flight level ${Math.round(plane.fl / 100)}, resuming ${nav.steps[Math.max(0, nav.index)]?.identifier ?? 'previous route'}`
      )
      return
    }
    if (plane.fl <= orbit.altitude + 1 && descent && nav.approach) {
      plane.pilotRadio.descentRecovery = {
        request: {
          runway: nav.approach.runway,
          procedure: nav.approach.procedure,
          transition: nav.approach.transition,
        },
        fix: descent.fix,
        altitude: descent.altitude,
        resumeIndex: nav.index,
      }
    }
    orbit.remainingDegrees += 360
  }
  // Keep the heading target ahead so integrateMotion cannot capture it midway through a circle.
  plane.turnToHeading((plane.heading + 180) % 360, 'R')
}
