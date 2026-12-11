import { approachAvailability } from './navigation/approach'
import { LatLon } from '../helpers/latlon'
import { routeKey } from './traffic'
import { procedureSegments } from '../shared/route-preview'
import type { Context } from './entities/Context'
import type { Plane } from './entities/Plane'
import type { Scenario } from './entities/Scenario'
import type { AtsRoute } from './entities/AtsRoute'
import type { Coordinate } from './valueObjects/Coordinate'
import type {
  PlaneSnapshot,
  ScenarioSnapshot,
  SimulationSnapshot,
  Subscription,
} from '../shared/protocol'

const coordinate = (c?: Coordinate) =>
  c ? { latitude: c.getLatitude(), longitude: c.getLongitude() } : undefined
export const planeSnapshot = (p: Plane): PlaneSnapshot => ({
  id: p.id,
  callsign: p.callsign || '',
  completeCallsign: p.completeCallsign,
  aircraft: p.aircraft,
  category: p.category,
  latitude: p.latitude,
  longitude: p.longitude,
  heading: p.heading,
  heading_target: p.heading_target,
  speed: p.speed,
  speed_target: p.speed_target,
  fl: p.fl,
  fl_target: p.fl_target,
  fl_final: p.fl_final,
  fl_initial: p.fl_initial,
  fl_cleared: p.fl_cleared,
  climb: p.climb,
  turn: p.turn,
  status: p.status,
  squack: p.squack,
  control: p.control,
  identifying: p.motion.identifiedUntil !== undefined,
  approach: p.navigation.approach
    ? {
        airport: p.navigation.approach.airport,
        runway: p.navigation.approach.runway,
        procedure: p.navigation.approach.procedure,
        transition: p.navigation.approach.transition,
        kind: p.navigation.approach.kind,
        phase: p.navigation.approach.phase,
        lateralCaptured: p.navigation.approach.lateralCaptured,
        verticalCaptured: p.navigation.approach.verticalCaptured,
        verticalMode: p.navigation.approach.verticalMode,
        reason: p.navigation.approach.reason,
      }
    : undefined,
  departure: p.airp_dep,
  destination: p.airp_dest,
  procedure: p.navigation.route?.name,
  runway: p.runway?.name,
  scheduleId: p.scheduleId,
  schedule: p.schedule ? { ...p.schedule } : undefined,
  phase: p.motion.PHASE,
  operations: {
    revision: p.operations.clearance.revision,
    status: p.operations.clearance.status,
    controller: p.control,
    responsibility: p.operations.responsibility,
    limit: p.operations.clearance.limit,
    altitude: p.operations.clearance.altitude,
    speed: p.operations.clearance.speed,
    nextFix: p.navigation.steps[p.navigation.index]?.identifier,
    handoffFix: p.operations.handoff?.fix,
    handoffAltitude: p.operations.handoff?.altitude,
    handoffSpeed: p.operations.handoff?.speed,
    holdAuthority: p.operations.clearance.fallback
      ? {
          fix: p.operations.clearance.fallback.fix,
          inbound: p.operations.clearance.fallback.inbound,
          altitude: p.operations.clearance.fallback.altitude,
          direction: p.operations.clearance.fallback.direction,
          legMinutes: p.operations.clearance.fallback.legMinutes,
          legNm: p.operations.clearance.fallback.legNm,
        }
      : undefined,
    landingAvailable: !!p.motion.landingProfile,
    landingProfile: p.motion.landingProfile?.name,
    plan: p.operations.plan
      ? {
          rules: 'IFR',
          revision: p.operations.plan.revision,
          complete: p.operations.plan.complete,
          segments: p.operations.plan.segments.map(
            (r) => `${r.name}/${r.name2}`
          ),
        }
      : undefined,
    groundDeadline: p.operations.groundDeadline,
    fallback: p.operations.clearance.fallback?.fix,
    issue: p.operations.issue ?? p.operations.plan?.issue,
    handoffOffered: p.operations.handoff?.offered ?? false,
    handoffOfferedAt: p.operations.handoff?.offeredAt,
    releaseRequested: p.operations.handoff?.readyRequested,
    releaseReadyAt: p.operations.handoff?.readyAt,
  },
  ground: p.motion.GROUND,
  navigation: {
    mode: p.navigation.mode,
    legIndex: p.navigation.index,
    completed: p.navigation.completed,
    issue: p.navigation.issue,
    descentRecovery: p.pilotRadio.descentRecovery
      ? {
          procedure:
            p.pilotRadio.descentRecovery.request.procedure ??
            p.pilotRadio.descentRecovery.request.runway,
          fix: p.pilotRadio.descentRecovery.fix,
          altitude: p.pilotRadio.descentRecovery.altitude,
        }
      : undefined,
    orbit: p.navigation.orbit
      ? {
          altitude: p.navigation.orbit.altitude,
          completedCircuits: p.navigation.orbit.completedCircuits,
        }
      : undefined,
    previewLegs:
      p.navigation.mode === 'procedure' ||
      p.navigation.orbit?.previousMode === 'procedure'
        ? p.navigation.steps.map((step) => ({
            identifier: step.identifier,
            type: step.type,
            coordinate: coordinate(step.coordinate),
            heading: step.heading,
            distance: step.distance,
            center: coordinate(step.center),
            navaidCoordinate: coordinate(step.navaidCoordinate),
            arcRadius: step.arcRadius,
            turn_direction: step.turn_direction,
            legMinutes: step.legMinutes,
            altitude_constraint: step.altitude_constraint,
            altitude_1: step.altitude_1,
            altitude_2: step.altitude_2,
            speed_constraint: step.speed_constraint,
            speed_1: step.speed_1,
            speed_2: step.speed_2,
          }))
        : p.navigation.mode === 'direct' && p.navigation.target
          ? [
              {
                identifier: 'Direct-to target',
                type: 'DF',
                coordinate: { ...p.navigation.target },
              },
            ]
          : [],
    previewSegments:
      p.navigation.mode === 'procedure' ||
      p.navigation.orbit?.previousMode === 'procedure'
        ? procedureSegments(
            p.navigation.steps.map((step) => ({
              type: step.type,
              coordinate: coordinate(step.coordinate),
              center: coordinate(step.center),
              navaidCoordinate: coordinate(step.navaidCoordinate),
              turn_direction: step.turn_direction,
            }))
          )
        : p.navigation.mode === 'direct' && p.navigation.target
          ? [
              [
                { latitude: p.latitude, longitude: p.longitude },
                { ...p.navigation.target },
              ],
            ]
          : p.navigation.mode === 'hold'
            ? [
                p.navigation.holding.holding_points.map((point) => ({
                  latitude: point.lat,
                  longitude: point.lon,
                })),
              ]
            : [],
  },
})
const optionalNumber = (value?: number) =>
  Number.isFinite(value) ? value : undefined
const routeSnapshot = (r: AtsRoute) => ({
  name: r.name,
  name2: r.name2,
  flightLevel: r.flightLevel,
  type: r.type,
  icao: r.icao,
  type_number: r.type_number,
  runwayName: r.runwayName,
  finalFixName: r.finalFixName,
  mapFixName: r.mapFixName,
  mapFixPos: r.mapFixPos,
  fafIndex: r.fafIndex,
  issue: r.issue,
  legs: r.legs.map((s) => ({
    identifier: s.identifier,
    type: s.type,
    coordinate: coordinate(s.coordinate),
    heading: optionalNumber(s.heading),
    distance: optionalNumber(s.distance),
    navaid_id: s.navaid_id,
    turn_direction: s.turn_direction,
    track_bearing: optionalNumber(s.track_bearing),
    track_distance: optionalNumber(s.track_distance),
    altitude_constraint: optionalNumber(s.altitude_constraint),
    altitude_1: optionalNumber(s.altitude_1),
    altitude_2: optionalNumber(s.altitude_2),
    speed_constraint: optionalNumber(s.speed_constraint),
    speed_1: optionalNumber(s.speed_1),
    speed_2: optionalNumber(s.speed_2),
    overfly: optionalNumber(s.overfly),
    leg_distance: optionalNumber(s.leg_distance),
    legMinutes: optionalNumber(s.legMinutes),
    center: coordinate(s.center),
    navaidCoordinate: coordinate(s.navaidCoordinate),
    arcRadius: optionalNumber(s.arcRadius),
    verticalAngle: optionalNumber(s.verticalAngle),
    glideAltitude: optionalNumber(s.glideAltitude),
    change_flight_status: s.change_flight_status,
    inbound: s.inbound,
  })),
})
export const scenarioSnapshot = (s: Scenario): ScenarioSnapshot => ({
  source: s.source,
  diagnostics: s.diagnostics,
  approaches: approachAvailability(s),
  name: s.name,
  weather: s.weather.map((w) => ({ ...w })),
  latitudeCenter: s.latitudeCenter,
  longitudeCenter: s.longitudeCenter,
  airports: s.airports.map((a) => ({
    name: a.name,
    icao: a.icao,
    coordinate: coordinate(a.coordinate),
    minimumSectorAltitudeFeet: a.minimumSectorAltitudeFeet,
    transitionAltitudeFeet: a.transitionAltitudeFeet,
    transitionLevelFeet: a.transitionLevelFeet,
    communications: a.communications?.map((record) => ({ ...record })),
  })),
  runways: s.runways.map((r) => ({
    icao: r.icao,
    name: r.name,
    label1: r.label1,
    label2: r.label2,
    status: r.status,
    active: r.active,
    takeoff: r.takeoff,
    landing: r.landing,
    coordinate1: coordinate(r.coordinate1),
    coordinate2: coordinate(r.coordinate2),
    heading:
      r.heading?.degrees === undefined
        ? undefined
        : { degrees: r.heading.degrees },
    elevationFeet: r.elevationFeet,
    glideAngle: r.glideAngle,
    thresholdCrossingFeet: r.thresholdCrossingFeet,
    ilsFrequency: r.ilsFrequency,
    localizerCourse: r.localizerCourse,
    strip_length: r.strip_length,
    strip_width: r.strip_width,
  })),
  waypoints: Object.fromEntries(
    Object.entries(s.waypoints).map(([key, w]) => [
      key,
      {
        name: w.name,
        label: w.label,
        latitude: w.latitude,
        longitude: w.longitude,
        isNavaid: w.isNavaid,
        isAts: w.isAts,
        isFix: w.isFix,
        useCounter: w.useCounter,
        labelVisibleTemp: w.labelVisibleTemp,
        navaidType: w.navaidType,
        navaidScope: w.navaidScope,
      },
    ])
  ),
  atsRoutes: s.atsRoutes.map(routeSnapshot),
  procedures: s.procedures.map(routeSnapshot),
})
export const stateHeader = (context: Context) => ({
  simulationId: context.simulationId,
  generation: context.generation,
  revision: context.revision,
  time: {
    elapsedSeconds: context.elapsedSeconds,
    utcTime: new Date(
      context.utcStartMillis + context.elapsedSeconds * 1000
    ).toISOString(),
    rate: context.rate,
    paused: context.paused,
    discardedSeconds: context.discardedSeconds,
  },
})
export const simulationSnapshot = (
  context: Context,
  subscriptions: Subscription[] = ['scenario', 'planes', 'communications']
): SimulationSnapshot => ({
  ...stateHeader(context),
  type: 'SNAPSHOT',
  traffic: trafficSnapshot(context),
  subscriptions,
  scenario: subscriptions.includes('scenario')
    ? scenarioSnapshot(context.scenario)
    : null,
  communications: subscriptions.includes('communications')
    ? [...context.communications]
    : [],
  planes: subscriptions.includes('planes')
    ? context.planes.map(planeSnapshot)
    : [],
})

export const trafficSnapshot = (context: Context) => ({
  ...context.traffic,
  flights: context.traffic.flights.map((f) => ({ ...f })),
  issues: [...context.traffic.issues],
  pendingTracks: context.traffic.flights.flatMap((flight) => {
    const remaining = flight.handoffSeconds - context.elapsedSeconds
    if (
      !!flight.planeId ||
      flight.direction !== 'arrival' ||
      flight.status !== 'scheduled' ||
      remaining <= 0 ||
      remaining > context.traffic.previewSeconds
    )
      return []
    const runway = context.scenario.runways.find(
      (r) => r.icao === flight.airport && r.name === flight.runway
    )
    if (!runway?.coordinate1 || !runway.heading) return []
    if (!runway.landing) return []
    const route = context.scenario.atsRoutes.find(
      (r) => routeKey(r) === flight.routeKey
    )
    const entry = route?.legs.find((leg) => leg.coordinate)?.coordinate
    if (!entry) return []
    const origin = new LatLon(entry.getLatitude(), entry.getLongitude())
    const heading = origin.bearingTo(
      new LatLon(
        runway.coordinate1.getLatitude(),
        runway.coordinate1.getLongitude()
      )
    )
    const point = origin.destinationPoint(
      (240 * 1852 * remaining) / 3600,
      (heading + 180) % 360
    )
    const latitude = point.lat,
      longitude = point.lon
    return [
      {
        flightId: flight.id,
        latitude,
        longitude,
        heading,
        speed: 240,
      },
    ]
  }),
})
