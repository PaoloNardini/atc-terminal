import { aircraftProfile, type AircraftType } from '../../aircraft-types'
import { setup, assign } from 'xstate'
import { newNavigation, type NavigationState } from './navigation'
import { newPilotRadio } from './radio'
import { newOperations, type FlightOperations } from './contracts'
import { reduceAircraft } from './engine'
import type { AircraftOperation } from './draft'
import type { Runway } from '../../entities/Runway'
import type { ScheduledFlight } from '../../../shared/protocol'

const navigationModes = [
  'vector',
  'direct',
  'procedure',
  'radial',
  'hold',
  'orbit',
]

export interface AirplaneContext {
  aircraftType: AircraftType
  navigation: NavigationState
  pilotRadio: ReturnType<typeof newPilotRadio>
  operations: FlightOperations
  flightSeconds: number
  runway?: Runway
  destination?: string
  schedule?: ScheduledFlight
  lastError?: string
  groundElevation: number
  contact: 'ground' | 'airborne'
  landingProfile?: import('./landing').LandingProfile
  landingStage?: 'flare' | 'rollout'
  descentReportedFor?: number
  squawk?: string
  identifiedUntil?: number
  pendingStep?: {
    seconds: number
    now: number
    runwayAvailable: boolean
    previous?: { latitude: number; longitude: number }
  }
  FL: number // altitude in feet
  HDG: number // 0...359
  ROC: number // feet/minute
  ROT: number // degrees/second
  KTS: number // 0...999
  GROUND: boolean
  PHASE:
    | 'Rest'
    | 'Hold'
    | 'Take-Off-Run'
    | 'Take-Off'
    | 'SID'
    | 'Cruise'
    | 'STAR'
    | 'App'
    | 'Final'
    | 'Landing'
    | 'Missed'
    | 'Holding'
    | 'AtGate'
    | 'GroundTransit'
    | 'LinedUp'
    | 'RunwayVacated'
    | 'Completed'
  V2: number
  MAS: number
  isDeparting: boolean
  latitude: number
  longitude: number
  TARGET_HDG: number
  TARGET_FL: number
  TARGET_KTS: number
  legacyStatus?: string
  INITIAL_FL?: number
  FINAL_FL?: number
}

export type AirplaneEvents =
  | {
      type: 'Configure landing profile'
      profile: import('./landing').LandingProfile
    }
  | { type: 'Compute guidance' }
  | { type: 'Integrate motion' }
  | { type: 'Capture navigation' }
  | { type: 'Complete step' }
  | { type: 'Aircraft operation'; operation: AircraftOperation }
  | {
      type: 'Simulation step'
      seconds: number
      now: number
      runwayAvailable: boolean
    }
  | {
      type: 'Configure aircraft'
      runway?: Runway
      destination?: string
      schedule?: ScheduledFlight
      control?: import('./contracts').Controller
    }
  | { type: 'Initialize navigation'; navigation: NavigationState }
  | { type: 'Radio state'; patch: Partial<ReturnType<typeof newPilotRadio>> }
  | { type: 'Altitude read back'; target: number }
  | { type: 'Ground movement'; duration: number; now: number }
  | { type: 'Ground contact'; grounded: boolean; elevation: number }
  | {
      type: 'Update Motion'
      HDG: number
      KTS: number
      FL: number
      latitude: number
      longitude: number
    }
  | { type: 'Update Status'; status: string }
  | { type: 'Climb'; ROC: number; TARGET_FL: number }
  | { type: 'Descent'; ROC: number; TARGET_FL: number }
  | { type: 'Turn Right'; ROT: number; TARGET_HDG: number }
  | { type: 'Turn Left'; ROT: number; TARGET_HDG: number }
  | { type: 'Level' }
  | { type: 'Stop Turn'; HDG: number }
  | { type: 'Increase Speed'; TARGET_KTS: number }
  | { type: 'Decrease Speed'; TARGET_KTS: number }
  | { type: 'Maintain Speed'; TARGET_KTS: number }
  | { type: 'Reached target FL' }
  | { type: 'Reached target HDG' }
  | { type: 'Reached target KTS' }
  | { type: 'Approach Cancelled' }
  | { type: 'Approach Cleared' }
  | { type: 'Approach Final' }
  | { type: 'Go Around' }
  | { type: 'Schedule Departure' }
  | { type: 'Schedule Arrival' }
  | { type: 'Identify'; now: number }
  | { type: 'Update Position'; latitude: number; longitude: number }
  | { type: 'Update Heading'; HDG: number }
  | { type: 'Update Speed'; KTS: number }
  | { type: 'Update Altitude'; FL: number }

export const initialAircraftContext = (
  type: AircraftType = 'B738'
): AirplaneContext => ({
  aircraftType: type,
  landingProfile: aircraftProfile(type).landing,
  navigation: newNavigation(),
  pilotRadio: newPilotRadio(),
  operations: newOperations(),
  flightSeconds: 0,
  groundElevation: 0,
  contact: 'ground' as const,
  FL: 0,
  HDG: 0,
  ROC: 0,
  ROT: 0,
  KTS: 0,
  GROUND: true,
  PHASE: 'Rest',
  V2: aircraftProfile(type).rotationSpeedKnots,
  MAS: aircraftProfile(type).minimumAirborneSpeedKnots,
  isDeparting: true,
  latitude: 0,
  longitude: 0,
  TARGET_HDG: 0,
  TARGET_FL: 0,
  TARGET_KTS: 0,
})

const activeLegState = (c: AirplaneContext) => {
  const n = c.navigation,
    s = n.steps[n.index]
  if (n.issue) return 'Unable'
  if (n.completed) return 'Complete'
  if (!s) return 'AwaitingLeg'
  if (['HM', 'HA', 'HF'].includes(s.type ?? '')) return 'Hold'
  if (['CA', 'VA', 'FA'].includes(s.type ?? '')) return 'Altitude'
  if (['VM', 'FM'].includes(s.type ?? '')) return 'Manual'
  if (['AF', 'RF'].includes(s.type ?? '')) return 'Arc'
  if (['CI', 'VI', 'CR', 'VR', 'CD', 'VD', 'FD', 'FC'].includes(s.type ?? ''))
    return 'Intercept'
  if (s.type === 'PI') return 'Reversal'
  return 'Fix'
}

export const machine = setup({
  types: {
    context: {} as AirplaneContext,
    events: {} as AirplaneEvents,
    input: {} as { aircraftType?: AircraftType } | undefined,
  },
  actions: {
    aircraftOperation: assign(({ context, event }) =>
      reduceAircraft(context, event)
    ),
    computeGuidance: assign(({ context }) =>
      reduceAircraft(context, { type: 'Compute guidance' })
    ),
    integrateMotion: assign(({ context }) =>
      reduceAircraft(context, { type: 'Integrate motion' })
    ),
    captureNavigation: assign(({ context }) =>
      reduceAircraft(context, { type: 'Capture navigation' })
    ),
    completeStep: assign(({ context }) =>
      reduceAircraft(context, { type: 'Complete step' })
    ),
    updateMotion: assign(({ event }) =>
      event.type === 'Update Motion'
        ? {
            HDG: event.HDG,
            KTS: event.KTS,
            FL: event.FL,
            latitude: event.latitude,
            longitude: event.longitude,
            GROUND: false,
            contact: 'airborne',
          }
        : {}
    ),
    updateStatus: assign({
      legacyStatus: ({ context, event }) =>
        event.type === 'Update Status' ? event.status : context.legacyStatus,
    }),
    captureAltitude: assign({
      FL: ({ context }) => context.TARGET_FL,

      ROC: 0,
    }),
    captureSpeed: assign({ KTS: ({ context }) => context.TARGET_KTS }),
    startClimb: assign({
      ROC: ({ event }) => {
        if (event.type === 'Climb') return event.ROC
        return 0
      },
      TARGET_FL: ({ event }) => {
        if (event.type === 'Climb') return event.TARGET_FL
        return 0
      },
    }),
    startDescent: assign({
      ROC: ({ event }) => {
        if (event.type === 'Descent') return event.ROC
        return 0
      },
      TARGET_FL: ({ event }) => {
        if (event.type === 'Descent') return event.TARGET_FL
        return 0
      },
    }),
    levelOff: assign({
      TARGET_FL: ({ context }) => context.FL,
      ROC: 0,
    }),
    startTurnRight: assign({
      ROT: ({ event }) => {
        if (event.type === 'Turn Right') return event.ROT
        return 0
      },
      TARGET_HDG: ({ event }) => {
        if (event.type === 'Turn Right') return event.TARGET_HDG
        return 0
      },
    }),
    startTurnLeft: assign({
      ROT: ({ event }) => {
        if (event.type === 'Turn Left') return event.ROT
        return 0
      },
      TARGET_HDG: ({ event }) => {
        if (event.type === 'Turn Left') return event.TARGET_HDG
        return 0
      },
    }),
    stopTurn: assign({
      ROT: 0,
      TARGET_HDG: ({ context, event }) =>
        event.type === 'Stop Turn' ? event.HDG : context.TARGET_HDG,
      HDG: ({ context, event }) => {
        if (event.type === 'Stop Turn') {
          return event.HDG
        }
        if (event.type === 'Reached target HDG') {
          return context.TARGET_HDG
        }
        return context.HDG
      },
    }),
    setSpeedTarget: assign({
      TARGET_KTS: ({ event }) => {
        if (
          event.type === 'Increase Speed' ||
          event.type === 'Decrease Speed' ||
          event.type === 'Maintain Speed'
        ) {
          return event.TARGET_KTS
        }
        return 0
      },
    }),
    updatePosition: assign({
      latitude: ({ event }) =>
        event.type === 'Update Position' ? event.latitude : 0,
      longitude: ({ event }) =>
        event.type === 'Update Position' ? event.longitude : 0,
    }),
    updateHeading: assign({
      TARGET_HDG: ({ context, event }) =>
        event.type === 'Update Heading' && context.ROT === 0
          ? event.HDG
          : context.TARGET_HDG,
      HDG: ({ event }) => (event.type === 'Update Heading' ? event.HDG : 0),
    }),
    updateSpeed: assign({
      KTS: ({ event }) => (event.type === 'Update Speed' ? event.KTS : 0),
    }),
    updateAltitude: assign({
      TARGET_FL: ({ context, event }) =>
        event.type === 'Update Altitude' && context.ROC === 0
          ? event.FL
          : context.TARGET_FL,
      GROUND: false,
      contact: 'airborne',
      PHASE: ({ context }) =>
        context.PHASE === 'Rest' ? 'Cruise' : context.PHASE,
      FL: ({ event }) => (event.type === 'Update Altitude' ? event.FL : 0),
    }),
  },
  guards: {
    isValidClimb: ({ context, event }) => {
      if (event.type !== 'Climb') return false
      return event.ROC > 0 && event.TARGET_FL > context.FL
    },
    isValidDescent: ({ context, event }) => {
      if (event.type !== 'Descent') return false
      return event.ROC < 0 && event.TARGET_FL < context.FL
    },
    isValidTurnRight: ({ event }) => {
      if (event.type !== 'Turn Right') return false
      return event.ROT > 0
    },
    isValidTurnLeft: ({ event }) => {
      if (event.type !== 'Turn Left') return false
      return event.ROT < 0
    },
    isValidIncreaseSpeed: ({ context, event }) => {
      if (event.type !== 'Increase Speed') return false
      return event.TARGET_KTS > context.KTS
    },
    isValidDecreaseSpeed: ({ context, event }) => {
      if (event.type !== 'Decrease Speed') return false
      return event.TARGET_KTS < context.KTS
    },
  },
}).createMachine({
  id: 'Airplane',
  type: 'parallel',
  context: ({ input }) => initialAircraftContext(input?.aircraftType),

  on: {
    'Configure landing profile': { actions: 'aircraftOperation' },
    Identify: { actions: 'aircraftOperation' },
    'Approach Cleared': { actions: 'aircraftOperation' },
    'Approach Final': { actions: 'aircraftOperation' },
    'Approach Cancelled': { actions: 'aircraftOperation' },
    'Go Around': { actions: 'aircraftOperation' },
    'Schedule Departure': { actions: 'aircraftOperation' },
    'Schedule Arrival': { actions: 'aircraftOperation' },

    'Aircraft operation': { actions: 'aircraftOperation' },
    'Configure aircraft': { actions: 'aircraftOperation' },
    'Initialize navigation': { actions: 'aircraftOperation' },
    'Radio state': { actions: 'aircraftOperation' },
    'Altitude read back': { actions: 'aircraftOperation' },
    'Ground movement': { actions: 'aircraftOperation' },
    'Ground contact': { actions: 'aircraftOperation' },
    'Update Motion': { actions: 'updateMotion' },
    'Update Status': { actions: 'updateStatus' },
    'Update Position': {
      actions: 'updatePosition',
    },
    'Update Heading': {
      actions: 'updateHeading',
    },
    'Update Speed': {
      actions: 'updateSpeed',
    },
    'Update Altitude': {
      actions: 'updateAltitude',
    },
  },
  states: {
    Vertical: {
      initial: 'Rest',
      on: {
        Climb: {
          target: '.Climbing',
          guard: 'isValidClimb',
          actions: 'startClimb',
        },
        Descent: {
          target: '.Descending',
          guard: 'isValidDescent',
          actions: 'startDescent',
        },
        Level: { target: '.Rest', actions: 'levelOff' },
        'Reached target FL': { target: '.Rest', actions: 'captureAltitude' },
      },
      states: {
        Rest: {
          always: [
            {
              target: 'Climbing',
              guard: ({ context }) =>
                context.ROC > 0 && context.TARGET_FL > context.FL,
            },
            {
              target: 'Descending',
              guard: ({ context }) =>
                context.ROC < 0 && context.TARGET_FL < context.FL,
            },
          ],
        },
        Climbing: {
          always: [
            {
              target: 'Descending',
              guard: ({ context }) =>
                context.ROC < 0 && context.TARGET_FL < context.FL,
            },
            {
              guard: ({ context }) =>
                context.ROC === 0 || context.FL === context.TARGET_FL,
              target: 'Rest',
              actions: 'captureAltitude',
            },
          ],
        },
        Descending: {
          always: [
            {
              target: 'Climbing',
              guard: ({ context }) =>
                context.ROC > 0 && context.TARGET_FL > context.FL,
            },
            {
              guard: ({ context }) =>
                context.ROC === 0 || context.FL === context.TARGET_FL,
              target: 'Rest',
              actions: 'captureAltitude',
            },
          ],
        },
      },
    },
    Horizontal: {
      initial: 'Rest',
      on: {
        'Turn Right': {
          target: '.Turning Right',
          guard: 'isValidTurnRight',
          actions: 'startTurnRight',
        },
        'Turn Left': {
          target: '.Turning Left',
          guard: 'isValidTurnLeft',
          actions: 'startTurnLeft',
        },
        'Stop Turn': { target: '.Rest', actions: 'stopTurn' },
        'Reached target HDG': { target: '.Rest', actions: 'stopTurn' },
      },
      states: {
        Rest: {
          always: [
            {
              target: 'Turning Right',
              guard: ({ context }) =>
                context.ROT > 0 && context.HDG !== context.TARGET_HDG,
            },
            {
              target: 'Turning Left',
              guard: ({ context }) =>
                context.ROT < 0 && context.HDG !== context.TARGET_HDG,
            },
          ],
        },
        'Turning Right': {
          always: [
            { target: 'Turning Left', guard: ({ context }) => context.ROT < 0 },
            {
              target: 'Rest',
              guard: ({ context }) =>
                context.ROT === 0 ||
                Math.abs(context.HDG - context.TARGET_HDG) < 1e-9,
              actions: 'stopTurn',
            },
          ],
        },
        'Turning Left': {
          always: [
            {
              target: 'Turning Right',
              guard: ({ context }) => context.ROT > 0,
            },
            {
              target: 'Rest',
              guard: ({ context }) =>
                context.ROT === 0 ||
                Math.abs(context.HDG - context.TARGET_HDG) < 1e-9,
              actions: 'stopTurn',
            },
          ],
        },
      },
    },
    Speed: {
      initial: 'Rest',
      on: {
        'Increase Speed': {
          target: '.Accelerating',
          guard: 'isValidIncreaseSpeed',
          actions: 'setSpeedTarget',
        },
        'Decrease Speed': {
          target: '.Decelerating',
          guard: 'isValidDecreaseSpeed',
          actions: 'setSpeedTarget',
        },
        'Maintain Speed': { target: '.Rest', actions: 'setSpeedTarget' },
        'Reached target KTS': { target: '.Rest', actions: 'captureSpeed' },
      },
      states: {
        Rest: {
          always: [
            {
              target: 'Accelerating',
              guard: ({ context }) => context.TARGET_KTS > context.KTS,
            },
            {
              target: 'Decelerating',
              guard: ({ context }) => context.TARGET_KTS < context.KTS,
            },
          ],
        },
        Accelerating: {
          always: [
            {
              target: 'Decelerating',
              guard: ({ context }) => context.TARGET_KTS < context.KTS,
            },
            {
              target: 'Rest',
              guard: ({ context }) => context.KTS === context.TARGET_KTS,
            },
          ],
        },
        Decelerating: {
          always: [
            {
              target: 'Accelerating',
              guard: ({ context }) => context.TARGET_KTS > context.KTS,
            },
            {
              target: 'Rest',
              guard: ({ context }) => context.KTS === context.TARGET_KTS,
            },
          ],
        },
      },
    },
    FlightPhase: {
      initial: 'Rest',
      states: Object.fromEntries(
        [
          'Rest',
          'Holding',
          'AtGate',
          'GroundTransit',
          'ScheduledHold',
          'LinedUp',
          'Take-Off-Run',
          'Take-Off',
          'SID',
          'Cruise',
          'STAR',
          'App',
          'Final',
          'Landing',
          'Missed',
          'RunwayVacated',
          'Completed',
          'Hold',
        ].map((name) => [
          name,
          {
            id: `phase_${name}`,
            always: [
              'Rest',
              'Holding',
              'AtGate',
              'GroundTransit',
              'LinedUp',
              'Take-Off-Run',
              'Take-Off',
              'SID',
              'Cruise',
              'STAR',
              'App',
              'Final',
              'Landing',
              'Missed',
              'RunwayVacated',
              'Completed',
              'Hold',
            ]
              .filter((target) => target !== name)
              .map((target) => ({
                target: `#phase_${target}`,
                guard: ({ context }: { context: AirplaneContext }) =>
                  context.PHASE === target &&
                  !(
                    name === 'ScheduledHold' &&
                    target === 'Hold' &&
                    context.operations.clearance.status === 'awaiting'
                  ),
              }))
              .concat(
                name === 'ScheduledHold'
                  ? []
                  : [
                      {
                        target: '#phase_ScheduledHold',
                        guard: ({ context }: { context: AirplaneContext }) =>
                          context.PHASE === 'Hold' &&
                          context.operations.clearance.status === 'awaiting',
                      },
                    ]
              ),
          },
        ])
      ),
    },
    FlightProcessing: {
      initial: 'Idle',
      states: {
        Idle: {
          on: {
            'Simulation step': {
              target: 'Guidance',
              actions: 'aircraftOperation',
            },
          },
        },
        Guidance: { entry: 'computeGuidance', always: 'Integration' },
        Integration: { entry: 'integrateMotion', always: 'Capture' },
        Capture: { entry: 'captureNavigation', always: 'Completion' },
        Completion: { entry: 'completeStep', always: 'Idle' },
      },
    },
    Navigation: {
      initial: 'vector',
      states: Object.fromEntries(
        navigationModes.map((name) => [
          name,
          {
            id: `navigation_${name}`,
            ...(name === 'procedure'
              ? {
                  initial: 'AwaitingLeg',
                  states: Object.fromEntries(
                    [
                      'AwaitingLeg',
                      'Fix',
                      'Altitude',
                      'Manual',
                      'Arc',
                      'Intercept',
                      'Reversal',
                      'Hold',
                      'Complete',
                      'Unable',
                    ].map((leg) => [
                      leg,
                      {
                        id: `leg_${leg}`,
                        always: [
                          'AwaitingLeg',
                          'Fix',
                          'Altitude',
                          'Manual',
                          'Arc',
                          'Intercept',
                          'Reversal',
                          'Hold',
                          'Complete',
                          'Unable',
                        ]
                          .filter((next) => next !== leg)
                          .map((next) => ({
                            target: `#leg_${next}`,
                            guard: ({
                              context,
                            }: {
                              context: AirplaneContext
                            }) => activeLegState(context) === next,
                          })),
                      },
                    ])
                  ),
                }
              : {}),
            always: navigationModes
              .filter((target) => target !== name)
              .map((target) => ({
                target: `#navigation_${target}`,
                guard: ({ context }: { context: AirplaneContext }) =>
                  context.navigation.mode === target,
              })),
          },
        ])
      ),
    },
    Responsibility: {
      initial: 'local',
      states: Object.fromEntries(
        ['local', 'background', 'incoming', 'outgoing', 'transferred'].map(
          (name) => [
            name,
            {
              id: `responsibility_${name}`,
              always: [
                'local',
                'background',
                'incoming',
                'outgoing',
                'transferred',
              ]
                .filter((target) => target !== name)
                .map((target) => ({
                  target: `#responsibility_${target}`,
                  guard: ({ context }: { context: AirplaneContext }) =>
                    context.operations.responsibility === target,
                })),
            },
          ]
        )
      ),
    },
    Clearance: {
      initial: 'awaiting',
      states: Object.fromEntries(
        ['awaiting', 'executing', 'requesting', 'holding', 'unable'].map(
          (name) => [
            name,
            {
              id: `clearance_${name}`,
              always: [
                'awaiting',
                'executing',
                'requesting',
                'holding',
                'unable',
              ]
                .filter((target) => target !== name)
                .map((target) => ({
                  target: `#clearance_${target}`,
                  guard: ({ context }: { context: AirplaneContext }) =>
                    context.operations.clearance.status === target,
                })),
            },
          ]
        )
      ),
    },
    Radio: {
      initial: 'silent',
      states: {
        silent: {
          always: {
            target: 'waiting',
            guard: ({ context }) => !!context.pilotRadio.awaitingReply,
          },
        },
        waiting: {
          always: {
            target: 'silent',
            guard: ({ context }) => !context.pilotRadio.awaitingReply,
          },
        },
      },
    },
  },
})
