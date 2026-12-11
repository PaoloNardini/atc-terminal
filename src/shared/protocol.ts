import * as t from 'io-ts'

const finite = new t.Type<number, number, unknown>(
  'finite number',
  (v): v is number => typeof v === 'number' && Number.isFinite(v),
  (v, c) =>
    typeof v === 'number' && Number.isFinite(v)
      ? t.success(v)
      : t.failure(v, c),
  t.identity
)
const shortText = t.refinement(
  t.string,
  (s) => s.trim().length > 0 && s.length <= 128,
  'identifier'
)
export const CommandText = t.refinement(
  t.string,
  (s) => s.trim().length > 0 && s.length <= 512,
  'command text'
)
export const Subscription = t.keyof({
  scenario: null,
  planes: null,
  communications: null,
})
export type Subscription = t.TypeOf<typeof Subscription>
export const SyncRequest = t.intersection([
  t.type({
    type: t.literal('SYNC'),
    clientId: shortText,
    subscriptions: t.array(Subscription),
  }),
  t.partial({ panelId: shortText }),
])
export type SyncRequest = t.TypeOf<typeof SyncRequest>
export const TalkRequest = t.intersection([
  t.type({ requestId: shortText, text: CommandText }),
  t.partial({ panelId: shortText, planeId: shortText }),
])
export type CommandMetadata = {
  panelId?: string
  planeId?: string
  requestId?: string
}
export const IssuedHold = t.intersection([
  t.type({
    fix: shortText,
    inbound: finite,
    altitude: finite,
    direction: t.keyof({ L: null, R: null }),
  }),
  t.partial({ legMinutes: finite, legNm: finite }),
])
export const CoordinationRequest = t.intersection([
  t.type({
    type: t.literal('COORDINATE'),
    requestId: shortText,
    planeId: shortText,
    generation: finite,
    expectedRevision: finite,
  }),
  t.partial({
    routeKey: shortText,
    runway: shortText,
    fix: shortText,
    altitude: finite,
    speed: finite,
    hold: IssuedHold,
  }),
])
export type CoordinationRequest = t.TypeOf<typeof CoordinationRequest>
export const GeneralRequest = t.union([
  CoordinationRequest,
  SyncRequest,
  t.type({ type: t.literal('RESET'), requestId: shortText }),
])
export const MouseRequest = t.type({
  e: t.literal('click'),
  x: finite,
  y: finite,
})
export const CommandResult = t.intersection([
  t.type({
    status: t.keyof({ success: null, partial: null, error: null }),
    message: t.string,
    appliedActions: t.array(t.string),
  }),
  t.partial({ requestId: t.string }),
])
export type CommandResult = t.TypeOf<typeof CommandResult>
export const CoordinateSnapshot = t.type({
  latitude: finite,
  longitude: finite,
})
export const ScheduledFlight = t.intersection([
  t.type({
    id: t.string,
    callsign: t.string,
    aircraft: t.string,
    direction: t.keyof({ arrival: null, departure: null }),
    airport: t.string,
    departure: t.string,
    destination: t.string,
    runway: t.string,
    procedure: t.string,
    routeKey: t.string,
    scheduledSeconds: finite,
    estimatedSeconds: finite,
    handoffSeconds: finite,
    delaySeconds: finite,
    stand: t.string,
    status: t.keyof({ scheduled: null, active: null, blocked: null }),
  }),
  t.partial({
    planeId: t.string,
    releaseRequested: t.boolean,
    releaseRequestedAt: finite,
    category: t.keyof({ light: null, medium: null, heavy: null }),
    actualHandoffSeconds: finite,
    groundDurationSeconds: finite,
    lifecycle: t.string,
    controller: t.string,
    clearanceRevision: finite,
    issue: t.string,
  }),
])
export type ScheduledFlight = t.TypeOf<typeof ScheduledFlight>
export const PendingTrack = t.type({
  flightId: t.string,
  latitude: finite,
  longitude: finite,
  heading: finite,
  speed: finite,
})
export type PendingTrack = t.TypeOf<typeof PendingTrack>
export const TrafficSnapshot = t.intersection([
  t.type({
    running: t.boolean,
    complexity: finite,
    previewSeconds: finite,
    flights: t.array(ScheduledFlight),
    issues: t.array(t.string),
  }),
  t.partial({ pendingTracks: t.array(PendingTrack) }),
])
export type TrafficSnapshot = t.TypeOf<typeof TrafficSnapshot>
export const RoutePreviewLeg = t.intersection([
  t.type({ identifier: t.string }),
  t.partial({
    type: t.string,
    coordinate: CoordinateSnapshot,
    heading: finite,
    distance: finite,
    navaid_id: t.string,
    turn_direction: t.string,
    track_bearing: finite,
    track_distance: finite,
    altitude_constraint: finite,
    altitude_1: finite,
    altitude_2: finite,
    speed_constraint: finite,
    speed_1: finite,
    speed_2: finite,
    overfly: finite,
    leg_distance: finite,
    legMinutes: finite,
    center: CoordinateSnapshot,
    navaidCoordinate: CoordinateSnapshot,
    arcRadius: finite,
    verticalAngle: finite,
    glideAltitude: finite,
    change_flight_status: t.string,
    inbound: t.boolean,
  }),
])
export const ApproachSnapshot = t.type({
  airport: t.string,
  runway: t.string,
  procedure: t.string,
  kind: t.keyof({ ILS: null, RNAV: null, CONVENTIONAL: null }),
  phase: t.keyof({
    transition: null,
    intercept: null,
    localizer: null,
    final: null,
    missed: null,
  }),
  lateralCaptured: t.boolean,
  verticalCaptured: t.boolean,
  verticalMode: t.keyof({ glideslope: null, advisory: null }),
})
export const ApproachOption = t.intersection([
  t.type({
    airport: t.string,
    runway: t.string,
    name: t.string,
    kind: t.keyof({ ILS: null, RNAV: null, CONVENTIONAL: null }),
    available: t.boolean,
    transitions: t.array(t.string),
  }),
  t.partial({ issue: t.string }),
])
export const PlaneSnapshot = t.intersection([
  t.type({
    id: t.string,
    callsign: t.string,
    completeCallsign: t.string,
    aircraft: t.string,
    latitude: finite,
    longitude: finite,
    heading: finite,
    heading_target: finite,
    speed: finite,
    speed_target: finite,
    fl: finite,
    fl_target: finite,
    fl_final: finite,
    fl_initial: finite,
    fl_cleared: finite,
    climb: finite,
    turn: finite,
    status: t.string,
  }),
  t.partial({
    squack: t.string,
    category: t.keyof({ light: null, medium: null, heavy: null }),
    control: t.keyof({ local: null, tower: null, enroute: null }),
    identifying: t.boolean,
    departure: t.string,
    destination: t.string,
    procedure: t.string,
    scheduleId: t.string,
    schedule: ScheduledFlight,
    runway: t.string,
    phase: t.string,
    operations: t.intersection([
      t.type({
        revision: finite,
        status: t.string,
        controller: t.string,
        responsibility: t.string,
        handoffOffered: t.boolean,
      }),
      t.partial({
        limit: t.string,
        altitude: finite,
        speed: finite,
        nextFix: t.string,
        handoffFix: t.string,
        handoffOfferedAt: finite,
        releaseRequested: t.boolean,
        releaseReadyAt: finite,
        handoffAltitude: finite,
        handoffSpeed: finite,
        holdAuthority: IssuedHold,
        landingAvailable: t.boolean,
        landingProfile: t.string,
        plan: t.type({
          rules: t.literal('IFR'),
          revision: finite,
          complete: t.boolean,
          segments: t.array(t.string),
        }),
        groundDeadline: finite,
        fallback: t.string,
        issue: t.string,
      }),
    ]),
    ground: t.boolean,
    approach: t.intersection([
      ApproachSnapshot,
      t.partial({ transition: t.string, reason: t.string }),
    ]),
    navigation: t.intersection([
      t.type({ mode: t.string, legIndex: finite, completed: t.boolean }),
      t.partial({
        issue: t.string,
        descentRecovery: t.type({
          procedure: t.string,
          fix: t.string,
          altitude: finite,
        }),
        orbit: t.type({ altitude: finite, completedCircuits: finite }),
        previewSegments: t.array(t.array(CoordinateSnapshot)),
        previewLegs: t.array(RoutePreviewLeg),
      }),
    ]),
  }),
])
export type PlaneSnapshot = t.TypeOf<typeof PlaneSnapshot>
export const RunwaySnapshot = t.intersection([
  t.type({ active: t.boolean, takeoff: t.boolean, landing: t.boolean }),
  t.partial({
    icao: t.string,
    name: t.string,
    label1: t.string,
    label2: t.string,
    coordinate1: CoordinateSnapshot,
    coordinate2: CoordinateSnapshot,
    heading: t.type({ degrees: finite }),
    elevationFeet: finite,
    glideAngle: finite,
    thresholdCrossingFeet: finite,
    ilsFrequency: finite,
    localizerCourse: finite,
    strip_length: finite,
    strip_width: finite,
    status: t.string,
  }),
])
export type RunwaySnapshot = t.TypeOf<typeof RunwaySnapshot>
export const WaypointSnapshot = t.intersection([
  t.type({
    name: t.string,
    label: t.string,
    latitude: finite,
    longitude: finite,
    isNavaid: t.boolean,
    isAts: t.boolean,
    isFix: t.boolean,
    useCounter: finite,
    labelVisibleTemp: t.boolean,
  }),
  t.partial({
    navaidType: finite,
    navaidScope: t.keyof({ enroute: null, terminal: null }),
  }),
])
export type WaypointSnapshot = t.TypeOf<typeof WaypointSnapshot>
const StepSnapshot = RoutePreviewLeg
const RouteSnapshot = t.intersection([
  t.type({ name: t.string, name2: t.string, legs: t.array(StepSnapshot) }),
  t.partial({
    type: t.string,
    icao: t.string,
    flightLevel: t.keyof({ L: null, H: null, B: null }),
    type_number: t.string,
    runwayName: t.string,
    finalFixName: t.string,
    mapFixName: t.string,
    mapFixPos: finite,
    fafIndex: finite,
    issue: t.string,
  }),
])
export const WeatherReport = t.type({
  icao: t.string,
  windDirection: finite,
  windSpeed: finite,
  temperature: finite,
  dewpoint: finite,
  qnh: finite,
  visibility: finite,
  condition: t.string,
  observedSeconds: finite,
  metar: t.string,
})
export type WeatherReport = t.TypeOf<typeof WeatherReport>
export const ScenarioSnapshot = t.intersection([
  t.type({
    name: t.string,
    latitudeCenter: finite,
    longitudeCenter: finite,
    airports: t.array(
      t.partial({
        name: t.string,
        icao: t.string,
        coordinate: CoordinateSnapshot,
        minimumSectorAltitudeFeet: finite,
        transitionAltitudeFeet: finite,
        transitionLevelFeet: finite,
        communications: t.array(
          t.intersection([
            t.type({ type: t.string, callsign: t.string }),
            t.partial({ frequency: finite }),
          ])
        ),
      })
    ),
    runways: t.array(RunwaySnapshot),
    waypoints: t.record(t.string, WaypointSnapshot),
    atsRoutes: t.array(RouteSnapshot),
    procedures: t.array(RouteSnapshot),
    weather: t.array(WeatherReport),
  }),
  t.partial({
    approaches: t.array(ApproachOption),
    source: t.type({ cycle: t.string, version: t.string }),
    diagnostics: t.array(t.string),
  }),
])
export type ScenarioSnapshot = t.TypeOf<typeof ScenarioSnapshot>
export const StateHeader = t.type({
  simulationId: t.string,
  generation: finite,
  revision: finite,
  time: t.intersection([
    t.type({
      elapsedSeconds: finite,
      rate: t.union([t.literal(1), t.literal(2), t.literal(3), t.literal(5)]),
      paused: t.boolean,
      discardedSeconds: finite,
    }),
    t.partial({ utcTime: t.string }),
  ]),
})
export const Communication = t.intersection([
  t.type({
    id: t.string,
    generation: finite,
    elapsedSeconds: finite,
    text: t.string,
    result: CommandResult,
  }),
  t.partial({
    panelId: t.string,
    planeId: t.string,
    speaker: t.keyof({ atc: null, pilot: null }),
    callsign: t.string,
    replyTo: t.string,
    recordedAt: t.string,
    voiceIndex: finite,
    rawCommand: t.string,
    speechText: t.string,
    kind: t.keyof({
      command: null,
      readback: null,
      request: null,
      report: null,
      'check-in': null,
    }),
    requestReason: t.keyof({ descent: null, higher: null, onward: null }),
  }),
])
export type Communication = t.TypeOf<typeof Communication>
export const SimulationSnapshot = t.intersection([
  StateHeader,
  t.type({
    type: t.literal('SNAPSHOT'),
    subscriptions: t.array(Subscription),
    scenario: t.union([ScenarioSnapshot, t.null]),
    planes: t.array(PlaneSnapshot),
  }),
  t.partial({
    communications: t.array(Communication),
    traffic: TrafficSnapshot,
  }),
])
export type SimulationSnapshot = t.TypeOf<typeof SimulationSnapshot>
export const ScenarioMessage = t.intersection([
  StateHeader,
  t.type({ type: t.literal('SCENARIO'), scenario: ScenarioSnapshot }),
])
export type ScenarioMessage = t.TypeOf<typeof ScenarioMessage>
export const PlaneMessage = t.intersection([
  StateHeader,
  t.type({
    type: t.union([t.literal('ADD_PLANE'), t.literal('UPDATE_PLANE')]),
    plane: PlaneSnapshot,
  }),
])
export type PlaneMessage = t.TypeOf<typeof PlaneMessage>
export const TimeMessage = t.intersection([
  StateHeader,
  t.type({ type: t.literal('TIME') }),
  t.partial({ traffic: TrafficSnapshot }),
])
export type TimeMessage = t.TypeOf<typeof TimeMessage>
export const RadioMessage = t.intersection([
  StateHeader,
  t.type({ type: t.literal('COMMUNICATION'), entry: Communication }),
])
export type RadioMessage = t.TypeOf<typeof RadioMessage>
export interface ServerMessages {
  RADIO: RadioMessage
  TIME: TimeMessage
  GEN: SimulationSnapshot
  SCENARIO: ScenarioMessage
  PLANES: PlaneMessage
}
