# Finite State Machine to control planes

Investigation and implementation: 3 December 2026. Sections 1–13 below preserve the pre-migration investigation and agreed target plan. The implementation record at the end describes the changed runtime and remaining acceptance gates; historical descriptions are not a description of the new runtime.

## Finding

The FSM is actively used. Every `Plane` starts an XState actor, and that actor is the authoritative owner of the aircraft's numeric motion state, targets and flight-phase label. It is not an unused draft.

However, it is not a complete flight/procedure controller. Numeric maneuver states are integrated with the simulation, while the flight-phase workflow is only partly connected to production events. Published procedure execution, route progress, approach capture, radio conversations and ATC policy also depend on code outside the FSM.

## Which implementation is active?

| File                                                                    | Role                                                                                                                 | Runtime use                                                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`src/core/fsm/plane/index.ts`](../src/core/fsm/plane/index.ts)         | XState machine exported as `machine`; typed context, events, guards, actions and four parallel state regions         | Imported by `Plane`; active                                                               |
| [`src/core/entities/Plane.ts`](../src/core/entities/Plane.ts)           | Aircraft identity/metadata facade; creates the actor, exposes its values, sends commands, integrates motion/guidance | Every simulated aircraft                                                                  |
| [`src/core/fsm/old_plane/index.ts`](../src/core/fsm/old_plane/index.ts) | Older `createPlaneFsm(plane)` implementation                                                                         | No callers/imports found outside its own definition                                       |
| [`src/core/fsm/plane/plane.md`](../src/core/fsm/plane/plane.md)         | Earlier machine documentation                                                                                        | Useful background, but parts describing procedure support and pilot requests are outdated |

`Plane` constructs and starts its actor with:

```ts
this.actor = createActor(machine, { clock: this.clock }).start()
```

`Simulation.createPlane()` and scheduled traffic creation both construct `Plane` instances. Neither bypasses this actor. Disposal stops the actor and cancels aircraft-owned delayed callbacks.

## What the actor owns

The context stores current altitude (`FL`), heading (`HDG`), speed (`KTS`), vertical and turn rates (`ROC`, `ROT`), coordinates, targets, `GROUND`, `PHASE`, guard speeds (`V2`, `MAS`) and compatibility metadata.

Despite the name `FL`, actor altitude and altitude targets are **feet**, not flight-level numbers. The command parser converts `F120` into 12,000 feet before sending a domain command.

`Plane.fl`, `heading`, `speed`, `climb`, `turn`, position and target getters read `actor.getSnapshot().context`. They are not independent writable copies. `fl_cleared` and `fl_target` both read `TARGET_FL`.

Some state intentionally lives outside the actor:

| State                                                                                    | Owner                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Active route, leg index, geographic target, intercept/hold progress and approach state   | `Plane.navigation`                                         |
| Callsign, aircraft identity, runway assignment, schedule and control frequency ownership | `Plane` metadata                                           |
| Awaiting pilot replies, repeat timers, queued descent reports                            | `Plane.pilotRadio`                                         |
| Shared radio arbitration and conversation quiet time                                     | `Context.radioChannel` / `Context.radioConversation`       |
| Simulation time, pause, rate, traffic and coordination                                   | `Simulation`, `SimulationClock`, Coordinator and Scheduler |

## Four parallel regions

The machine is declared `type: 'parallel'`. An aircraft can turn, descend and decelerate simultaneously while its flight-phase region remains in `App`, for example.

| Region        | States                                                                                                                                      | Actual responsibility                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Vertical`    | `Rest`, `Climbing`, `Descending`                                                                                                            | Accept climb/descent/level events, retain rate and target, capture target altitude and clear rate |
| `Horizontal`  | `Rest`, `Turning Right`, `Turning Left`                                                                                                     | Accept turn/stop events, retain rate and target, stop at the target heading                       |
| `Speed`       | `Rest`, `Accelerating`, `Decelerating`                                                                                                      | Retain speed targets and recognize completion                                                     |
| `FlightPhase` | `Rest`, `Taxi`, `Hold`, `ScheduledHold`, `Take-Off-Run`, `Take-Off`, `SID`, `Cruise`, `STAR`, `App`, `Final`, `Landing`, `Landed`, `Missed` | Retain a phase label and selected lifecycle transitions                                           |

Numeric events are handled at their region's parent, allowing a new command to retarget or reverse an existing maneuver. Climb/descent guards check rate sign and target direction; speed guards compare target/current speed; turn guards check rate sign. These are basic state consistency checks, not a complete aircraft-performance or ATC clearance policy.

The facade handles equal targets explicitly: maintain the current altitude with `Level`, stop at the current heading with `Stop Turn`, or use `Maintain Speed` for the current speed. Automatic completion guards capture exact targets after motion updates.

## How a command becomes movement

```mermaid
flowchart TD
  A[Parsed ATC aircraft command] --> B[Simulation.applyCommand: policy and validation]
  B --> C[Plane command method or navigation assignment]
  C --> D[XState events update rates and targets]
  T[Simulation.tick and simulation clock] --> G[Procedure and approach guidance]
  G --> D
  D --> M[integrateMotion reads actor context]
  M --> V[Approach vertical guidance adjusts calculated altitude]
  V --> U[Update Motion commits position, heading, speed and altitude]
  U --> F[FSM completion guards capture targets]
  F --> N[Post-movement leg and approach checks]
  N --> S[Snapshots sent to browser]
```

The machine itself does not calculate the next geographic position or run its own movement loop.

In [`planeMove`](../src/core/entities/Plane.ts), each movement sample:

1. Rejects invalid elapsed time, ignores a zero-length sample and freezes movement while the actor is in `FlightPhase.ScheduledHold`.
2. Advances completed procedure legs and runs lateral/approach guidance.
3. Calls [`integrateMotion`](../src/core/motion.ts) using the actor's current numeric context.
4. Applies approach-specific vertical guidance to that result.
5. Sends `Update Motion` back to the actor. Its completion guards can then settle numeric regions to `Rest`.
6. Rechecks waypoint crossings, procedure progress and approach capture after movement.

The motion integrator clamps movement to targets and retains fractions. Baseline facade turn rate is 3°/second, climb/descent rate is 2,000 ft/minute, and speed changes use 1.5 knots/second. Approach guidance can supply its own vertical rate.

## Which flight-phase transitions are actually connected?

| Runtime action                                                             | Event / state effect                                                                                  | Producer                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------- |
| Create a scheduled departure at its synthetic holding point                | `Schedule Departure` → `ScheduledHold`, exposed `PHASE = Hold`                                        | `Simulation.advanceTraffic()` |
| Create a scheduled inbound aircraft at its STAR entry                      | `Schedule Arrival` → `STAR`                                                                           | `Simulation.advanceTraffic()` |
| Accept `TAKEOFF` / `C TO` for a scheduled departure                        | `Clear to Take-Off` → `Take-Off-Run`; separately sets speed to 180 kt and altitude target to 5,000 ft | `Simulation.applyCommand()`   |
| Complete the takeoff-run phase timer                                       | After 30 simulation seconds → `Take-Off`                                                              | Machine delayed transition    |
| Accept an approach clearance                                               | `Approach Cleared` → `App`                                                                            | `clearApproach()`             |
| Capture final vertical/lateral guidance                                    | `Approach Final` → `Final`                                                                            | `updateApproach()`            |
| Execute ATC or automatic go-around                                         | `Go Around` → `Missed`                                                                                | `goAround()`                  |
| Replace approach lateral guidance with vectors/direct/radial/another route | `Approach Cancelled` → `STAR` when approach ownership is removed                                      | `Simulation.applyCommand()`   |

The current scheduled holding state has **no timeout authorizing takeoff**. `planeMove` freezes it until a valid takeoff command changes the state. The command layer also checks runway availability, frequency ownership and whether the aircraft is actually awaiting takeoff.

A large part of the original lifecycle chain remains defined but lacks production event producers:

```text
Rest → Taxi → Hold → Take-Off-Run → Take-Off → SID → Cruise
     → STAR → App → Final → Landing → Landed → Taxi/Rest
```

Repository searches found no production sends for `Clear to Taxi`, `Taking-Off`, `Follow SID`, `Enroute`, `Start descent`, `Start approach`, `Estabilish on Final`, `Landing`, `Landed`, `Taxi to Park` or `Park`. Some are exercised by direct-actor tests. Active approach code uses the newer `Approach Cleared` / `Approach Final` events instead of the original approach events.

Consequences:

- A scheduled departure can fly its assigned SID while its FSM phase remains `Take-Off` after the 30-second timer. Route execution does not automatically send `Follow SID` or `Enroute`.
- Manually added airborne test aircraft begin with the machine's `Rest` flight phase unless a later event changes it. Initializing speed/altitude alone does not classify the phase.
- Assigning a SID/STAR via `followProcedure()` changes navigation but does not synchronize `FlightPhase` automatically.
- `Approach Cancelled` always labels the aircraft `STAR`, even when the replacement instruction is a heading vector or a different route type.
- Conventional approach guidance can set `navigation.approach.phase = final` without emitting `Approach Final`; the actor's `PHASE` can remain `App` in that case.
- Landing/touchdown is not implemented by the active approach workflow. Reaching MAP executes the missed procedure; the existence of `Landing` / `Landed` states does not mean aircraft land.

## Published procedures are controlled outside the FSM

[`guidance.ts`](../src/core/navigation/guidance.ts) and [`procedure-leg.ts`](../src/core/navigation/procedure-leg.ts) control lateral navigation, procedure legs, constraints, interception, arcs, DME/radial termination, procedure reversal and holds. The SQLite gateway supplies normalized procedure geometry and metadata; it does not create another XState machine per procedure.

`Plane.navigation` is an explicit mutable navigation record rather than a second XState actor. Guidance sends motion target events to the aircraft actor through facade methods and recognizes leg completion geometrically or by altitude/time. Numeric target completion does not by itself advance a procedure leg.

[`approach.ts`](../src/core/navigation/approach.ts) owns the approach-specific phase/capture record, published vertical profile, missed-route construction and selected flight-phase events. There are therefore two different meanings of “phase”: the broad actor `PHASE` and the more specific `navigation.approach.phase`. They are only synchronized at explicit event send sites.

`Plane.arrival`, `departure` and `transit` are derived from route type; they do not read actor `PHASE` or `isDeparting`. A route can therefore classify an aircraft as arriving while actor direction metadata still has its default value.

## Time, pause, reset and browser ownership

[`SimulationClock`](../src/core/SimulationClock.ts) is injected into aircraft created by the simulation. XState `after` transitions use that clock, so they respect pause and rate changes. `Simulation.tick()` splits movement around due timers and bounded substeps; a wall-clock stall is subject to the simulation catch-up limit.

The original delayed transitions still exist:

| State          | Delay       | Target                                  |
| -------------- | ----------- | --------------------------------------- |
| `Taxi`         | 180 seconds | `Hold` when departing, otherwise `Rest` |
| Legacy `Hold`  | 60 seconds  | `Take-Off-Run`                          |
| `Take-Off-Run` | 30 seconds  | `Take-Off`                              |
| `Landed`       | 60 seconds  | `Taxi`, marking direction inbound       |

These timers must be distinguished from `ScheduledHold`, which deliberately waits for ATC. The legacy `Hold` timer can advance without a fresh clearance if that state is entered through the old workflow.

A directly constructed `new Plane()` without an injected clock uses native timers. Production aircraft created through `Simulation` use simulation time. `Plane.dispose()` stops the actor; simulation reset/disposal invokes aircraft disposal and clears the simulation clock's timers.

Browser clients receive numeric state, `phase`, ground flags and navigation previews through [`snapshots.ts`](../src/core/snapshots.ts). They render snapshots and send commands; no aircraft FSM is running in the active frontend. The backend remains authoritative across multiple browser windows.

## Limitations and follow-up work identified

1. **Flight-phase synchronization is incomplete.** Define and wire phase transitions for takeoff completion, SID completion, cruise and descent, and for manually initialized aircraft. Avoid treating the current phase label as proof of route/clearance state.
2. **There are multiple policy/state sources.** Keep actor phase, route-derived arrival/departure classification, `isDeparting` and approach phase consistent through explicit lifecycle operations. `Schedule Arrival` currently changes phase without setting `isDeparting = false`.
3. **Ground detection is altitude-zero based.** `Update Motion`, `Update Altitude` and altitude capture derive `GROUND` from altitude being exactly zero. This does not account for runway elevation, airborne zero-MSL crossings or actual ground contact, and matters for worldwide database airports.
4. **Legacy timed phase advancement remains.** Review the old `Hold` and taxi/landing timers before enabling the unused taxi/parking workflow. Their existence does not supply an operational clearance model.
5. **Compatibility status is separate.** `legacyStatus` and `Plane.addStatus()` retain older tags and callbacks; they are not the canonical phase controller. Some compatibility methods have additional side effects, such as leveling the aircraft and resetting a navigation index on the legacy takeoff status.
6. **Guards are split across layers.** Several flight-phase parent events have no machine guard; approach/runway/airborne validation is enforced by domain functions before sending them. Calling `actor.send()` directly can bypass those domain checks. The production API uses the domain layer.
7. **Existing documentation needs reconciliation.** `src/core/fsm/plane/plane.md` still lists only the earlier eight procedure leg types and describes pilot requests as future work. The current code already includes expanded database guidance and pilot radio handling. This report uses the implementation as evidence.

These are investigation findings, not changes made to runtime behavior or an authorization to implement a new flight lifecycle.

## Verification

Source tracing covered machine creation/imports, all production `actor.send()` sites, flight-phase event producers, the command and traffic paths, movement integration, approach/guidance ownership, timer injection and snapshot consumers.

The existing focused suites were run for the machine, aircraft integration, simulation timing, approaches and additional procedure legs: **4 suites passed, 1 suite failed; 60 tests passed, 2 failed (62 total)**. They cover numeric state coherence, retargeting, motion capture, clock pause/rate/disposal, scheduled/approach behavior and selected procedure geometries. Direct-actor lifecycle tests establish those transitions are defined; they do not establish that production code emits every lifecycle event.

The failing cases are in `src/core/navigation/approach.spec.ts`:

- `holds below entry altitude and reports leaving level when the slope is captured`
- `calculates descent to the initial fix from above and reports leaving its level`

Both tests search radio text for `Leaving flight level`, while the current producer in `approach.ts` emits `Leaving now flight level ..., cleared for the approach`. The second test therefore misses the report despite its preceding descent assertion passing. In the first test, the report flag cannot become true through that text check, so its loop continues rather than stopping at capture; it then checks capture after the approach has had time to proceed further. This is an observed assertion/phrase mismatch, not evidence that the XState actor is unused. No test expectations or runtime code were changed during this investigation.

# Target: Full implementation of FSM

Planning status: detailed implementation plan, revised with the user's confirmed decisions. This section specifies future work; the investigation above describes current behavior. No FSM implementation is authorized merely by documenting this plan.

## 1. Confirmed requirements and decisions

| Topic                                  | Confirmed decision                                                                                                                                                                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flight rules                           | IFR only. No VFR flight generation or VFR autonomous logic.                                                                                                                                                                              |
| Autonomy                               | Aircraft execute their authorized flight plan and clearances without repeated ATC prompting for already authorized actions.                                                                                                              |
| Aircraft outside player responsibility | Background controllers assign randomized clearances compatible with the flight plan. Random selection must operate on validated compatible choices.                                                                                      |
| Aircraft under player responsibility   | An explicit player clearance is required whenever the next action is not covered by the current complete applicable clearance. A complete clearance does not require repeated permission for each leg or constraint.                     |
| Player role                            | Combined terminal and tower control, including line-up, takeoff and landing clearances.                                                                                                                                                  |
| Coordination before handoff            | The player may amend the assigned SID/STAR, runway applicability, handoff fix/FL/speed and other clearance parameters before taking responsibility. The background controller coordinates and applies an accepted amendment immediately. |
| Ground movement                        | No taxiway simulation. Use a randomized simulation-time duration for gate-to-runway-holding movement. At expiry the aircraft is ready for line-up/takeoff, not automatically authorized onto the runway.                                 |
| Visibility                             | Background phases and clearance status must appear on strips even when the aircraft is outside player responsibility or off radar.                                                                                                       |
| Unanswered clearance-limit request     | Execute an explicitly pre-cleared holding fallback. Do not invent a hold after reaching the limit and do not pause the simulation as the normal response.                                                                                |
| Scenario model                         | Keep the single selected airport as the simulation centre, using its worldwide database inventory. Do not restore regional presets.                                                                                                      |

The random gate-to-holding timer is an expressly chosen simulation abstraction. Its configurable bounds/distribution are tuning parameters, not a purported aviation rule. Draw it once per applicable ground movement and retain the sampled result across pause, UI reload and handoff amendments that do not alter that movement.

## 2. Procedure basis and limits of inference

The model must distinguish a filed flight plan, an issued clearance, an expected future clearance and a coordinated amendment. A filed route or expected level must not be interpreted as permission to execute a maneuver. The SERA clearance/adherence provisions support keeping route, clearance limit, authorized levels and approved amendments explicit. See [EASA SERA, sections 8015 and 8020](https://www.easa.europa.eu/en/document-library/easy-access-rules/online-publications/easy-access-rules-standardised-european?erules-id=ERULES-1963177438-9888).

The FAA AIM likewise distinguishes clearance limits and holding instructions, and provides controller/pilot responsibilities when an amended clearance is needed. Use these as documented reference principles, not as permission to apply every US-specific provision worldwide. See [FAA AIM 4-4, ATC Clearances and Aircraft Separation](https://www.faa.gov/air_traffic/publications/aim_html/chap4_section_4.html).

Runway line-up, takeoff and landing authorizations must be distinct from route/approach authority. A route or approach clearance alone must not release an aircraft from the holding point or authorize touchdown. See [FAA AIM 4-3, Airport Operations](https://www.faa.gov/air_traffic/publications/aim_html/chap4_section_3.html).

The pre-cleared holding fallback is a confirmed product requirement; it is not asserted to be a universal requirement for every real IFR clearance. Likewise, randomized background control is a simulator policy, not autonomous pilots issuing their own clearances.

Do not infer universal separation minima, wake categories, takeoff/landing performance, approach minima, holding speeds or entry protections from generic FSM states. Their implementation requires applicable published/procedure data and explicit rule/profile definitions. The plan must not claim that adding states alone guarantees separation or obstacle clearance.

## 3. Target ownership architecture

Retain one authoritative root aircraft actor per simulated flight, including flights still at the gate or controlled by background units. Use parallel regions for independent concerns and hierarchical states for ordered behavior. Additional child actors are appropriate for a leg executor or radio dialogue when they simplify ownership; they must not retain contradictory writable copies of the root aircraft state.

| Region / actor    | Proposed responsibility                                                            | Key states                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Lifecycle`       | Operational phase and phase entry/exit conditions                                  | Planned, AtGate, GroundTransit, HoldingPoint, LinedUp, TakeoffRoll, InitialClimb, Departure, Enroute, Arrival, Approach, Final, LandingRoll, RunwayVacated, Completed, MissedApproach |
| `Responsibility`  | Who may issue operational clearances; incoming/outgoing coordination and transfer  | Background, IncomingCoordination, Local, OutgoingCoordination, Transferred                                                                                                            |
| `Clearance`       | Issued authority, amendments, clearance horizon and fallback activation            | AwaitingInitialClearance; Executing with Stable / AmendmentPending / RequestingOnward substates; ExecutingFallback; Unable                                                            |
| `Navigation`      | Active route/mode, leg cursor, completion facts, capture and procedure constraints | Unassigned, Procedure, Vector, Direct, Intercept, Holding, ApproachTracking, MissedTracking, Complete                                                                                 |
| `Vertical`        | Vertical mode, authorized target/profile and maneuver completion                   | Level, Climb, Descent, PublishedProfile, GlidepathTracking                                                                                                                            |
| `Horizontal`      | Lateral motion targets and completion                                              | Maintaining, TurningLeft, TurningRight, TrackingPath                                                                                                                                  |
| `Speed`           | Speed target and aircraft/profile limits                                           | Maintaining, Accelerating, Decelerating                                                                                                                                               |
| Radio child actor | Check-in, readback, requests, confirmation and repeat scheduling                   | Silent, PendingTransmission, AwaitingAnswer, Acknowledged                                                                                                                             |

State names are proposed internal names. Preserve or deliberately map public phase labels during migration so strips and command suggestions are not broken by renamed states.

`PHASE`, arrival/departure classification, ground contact and approach status must be projections of the authoritative actor state. Remove the current independent phase/direction decisions after consumers migrate. An arrival must not retain default departure direction metadata.

The shared simulation still owns the global clock, traffic registry, runway occupancy and radio channel arbitration. The aircraft actor owns each aircraft's lifecycle, authority, navigation and motion decisions. Shared services supply validated facts/results rather than mutating `Plane` fields behind the actor.

```mermaid
flowchart TD
  Player[Player commands and pre-handoff coordination] --> Authority[Authority and clearance validation]
  Background[Seeded background controller] --> Authority
  Authority --> Aircraft[Authoritative aircraft actor]
  Clock[Simulation clock step] --> Aircraft
  Data[Published procedures and performance data] --> Aircraft
  Aircraft --> Nav[Navigation and leg state machine]
  Nav --> Math[Pure geometry and motion calculations]
  Math --> Aircraft
  Aircraft --> Requests[Radio and coordination events]
  Aircraft --> Snapshot[Lifecycle, clearance and motion snapshot]
  Snapshot --> Strips[All-flight strips including background flights]
  Snapshot --> Radar[Airborne radar tracks]
```

### Move orchestration into the FSM, retain pure mathematics

Move the decisions currently sequenced in `planeMove`, `planeAdvance2NextStep`, `updateGuidance`, `updateApproach` and `approachAltitude` into actor event handling, guards, actions and owned child states. Calling the old orchestrators unchanged from an action would not complete this migration: they would still own mutable control state outside the machine.

Retain pure functions for geodesic calculations, intersections, arc points and motion integration. Arithmetic does not need a state per coordinate or per calculation. The actor chooses when to call these functions, owns their inputs/results, and authorizes every state/target change.

Reduce `Plane` to identity plus typed command/event entry points and read-only projections. Production code must not write a separate `Plane.navigation`, `pilotRadio`, phase or target record. Initialization, background assignments and ATC commands must use the same validated actor interface.

## 4. Data contracts to introduce before migrating behavior

### Flight plan

A revisioned IFR flight-plan record must include flight identity, origin/destination, aircraft/performance profile, route segments, selected SID/STAR/approach variants where assigned, intended level/speed profile and airport/runway dependencies. Retain the original filed plan and identify accepted amendments explicitly.

Resolve actual route continuity. Today's synthetic remote-airport bearing and one terminal procedure are not a complete en-route flight plan. Resolve required airway/procedure dependencies from the database, loading them outside the initial display radius when necessary. Missing continuity or unsupported source geometry must produce a visible planning problem; never fill a gap with an undisclosed direct leg and call it a published route.

This requirement concerns flights included in the selected-airport simulation; it does not introduce a generator for all worldwide traffic.

### Clearance

Represent a clearance as a typed, revisioned authorization rather than a collection of unrelated target values:

| Field group        | Required information                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Identity           | Clearance ID/revision, aircraft/flight ID, issuer and issue time                                                    |
| Applicability      | Immediate or specified procedural scope; superseded clearance relationship                                          |
| Lateral authority  | Route/procedure/transition, direct-to, vector or hold, including entry and exit conditions                          |
| Vertical authority | Assigned level/altitude/profile, applicable constraints and explicit overrides                                      |
| Speed authority    | Assigned/restricted speeds and where they apply                                                                     |
| Limit              | Authorized endpoint/horizon, onward requirement and transfer conditions                                             |
| Runway permissions | Separate line-up, takeoff, approach and landing authorizations; applicable runway                                   |
| Fallback           | Explicit holding fix/procedure, inbound course, turn, level and distance/time or validated published-hold reference |
| Record             | Accepted/readback state, amendment provenance and validation result                                                 |

“Complete and comprehensive” means sufficient authority for the next intended phase/segment and its applicable conditions. It does not mean every flight must receive every permission at departure. A clearance can validly cover the current route to a holding limit while a later approach or landing clearance is still missing.

An amendment under validation must not suspend the current valid clearance. Keep the pending proposal separate from the active revision; commit all accepted changes atomically and retain the old revision on rejection. Immediate application means changing the issued targets/authority at commitment, not teleporting position, speed or altitude to the amended values. Reject infeasible entry/crossing conditions rather than forcing an instantaneous maneuver.

Published procedure constraints and explicit ATC amendments require defined precedence. Do not infer that a new SID/STAR restores or cancels an earlier altitude/speed override without recording that effect in the new clearance. An unchanged field carries forward deliberately; replaced restrictions are listed in the revision outcome.

### Coordination and transfer

Keep these distinct:

- Current controlling unit/responsibility.
- Current radio contact/frequency ownership.
- Offered/accepted handoff revision and conditions.
- Pending or accepted pre-handoff amendment.

A radio frequency change alone is not proof that every transfer condition is satisfied. Use explicit accepted transfer facts. Preserve the existing restriction on direct radio commands to aircraft on another frequency; add a separate coordination command/API for the player's authorized pre-handoff changes.

### Lifecycle/strip snapshot

Snapshots must carry the actor-derived phase, ground/airborne status, responsible unit, flight-plan and active clearance revisions, route/variant, next fix, clearance limit, assigned level/speed, handoff conditions, gate/holding readiness, pending request and any data/clearance problem. Timer deadlines must use simulation time, with remaining time derived from the shared clock.

## 5. Lifecycle behavior and transition conditions

| Current state / condition                                                | Next state / action                                     | Authorization and guard                                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planned flight enters its activation window                              | AtGate or an explicitly initialized inbound route state | Complete initialization packet; actor exists before local handoff                                                                                         |
| Departure at gate has its background movement assignment                 | GroundTransit                                           | Start the one sampled gate-to-holding timer; no taxiway coordinates/path simulation                                                                       |
| Gate-to-holding timer expires                                            | HoldingPoint; mark ready and update strip               | Keep runway occupancy false; do not line up or take off just because time elapsed                                                                         |
| Ready at holding point                                                   | LinedUp                                                 | Explicit line-up clearance from the responsible controller, or a takeoff clearance whose modeled runway-entry authority is sufficient; validate occupancy |
| Takeoff authorized and runway available                                  | TakeoffRoll                                             | Player authorization under local responsibility; background authorization only outside it                                                                 |
| Takeoff roll achieves validated rotation/liftoff conditions              | InitialClimb                                            | Aircraft profile plus runway-relative motion/contact facts, not an unconditional 30-second phase timer                                                    |
| Initial climb joins its authorized departure route                       | Departure                                               | Applicable departure clearance and capture/completion facts                                                                                               |
| SID/departure segment completes with onward authority                    | Enroute                                                 | Continue the cleared route/level; do not invent a clearance from the filed plan                                                                           |
| Aircraft joins its assigned STAR/arrival segment                         | Arrival                                                 | Applicable clearance, independent of which unit currently controls it                                                                                     |
| Approach clearance and entry conditions are met                          | Approach                                                | Runway/procedure/transition validity, geometry and clearance authority                                                                                    |
| Final capture or applicable nonprecision final-entry condition           | Final                                                   | Actor lifecycle and approach-navigation phase change in the same event transaction                                                                        |
| Final has valid landing authorization and supported landing conditions   | LandingRoll after touchdown                             | Landing clearance, correct runway, path/performance conditions and actual runway-relative touchdown/contact                                               |
| Approach cannot continue under its applicable criteria                   | MissedApproach                                          | Execute the authorized published missed/go-around behavior; request onward as required                                                                    |
| Landing rollout meets runway-vacated condition                           | RunwayVacated / Completed                               | Explicit runway occupancy release; no taxiway-to-gate motion simulation                                                                                   |
| Any finite route approaches its clearance limit without onward authority | RequestingOnward, then authorized Holding               | Use the pre-cleared holding fallback; never freeze airborne motion at a fix                                                                               |

A complete takeoff clearance need not be preceded by a separate line-up-and-wait command. A separate line-up clearance must not be mistaken for takeoff clearance. The machine needs both states/permissions so either authorized sequence can be represented correctly.

Because taxi geometry is excluded, ground transit must be presented as a strip status/deadline. At HoldingPoint place the aircraft at the validated holding/runway-entry representation, without pretending to have simulated a taxi route. Landing rollout remains runway motion; taxiing from runway exit to gate is outside the agreed taxi simulation scope.

Separate **ground contact**, **MSL altitude**, **height above runway** and **runway occupancy**. Ground states use runway/airport elevation rather than zero MSL. Airborne passage through zero MSL or a negative-MSL aerodrome must not set ground contact. Correct this early because later lifecycle guards depend on it.

Approach clearance must retain the existing below-entry altitude hold, calculated entry descent, published final guidance, leaving-level reports, turn-confirmation dialogue, ATC overrides and published missed route. Landing is new work: replace automatic MAP go-around only when the aircraft actually has landing authority and the implemented landing criteria are satisfied. Do not substitute a generic fabricated decision altitude for missing published minima.

## 6. Background engine and randomized clearances

The background controller is an authority actor/service operating on aircraft outside player responsibility. It must not be a second motion engine.

1. Build compatible candidate assignments from the flight plan, published procedure applicability, runway availability, current clearance and aircraft/profile limits.
2. Validate route continuity, altitude/speed feasibility, handoff constraints, holding fallback and applicable occupancy/separation rules.
3. Draw among valid candidates using the simulation's seeded random source. Randomize documented profile choices; do not randomize raw values that can violate constraints.
4. Submit the chosen clearance through the same aircraft clearance validator used for player-issued commands.
5. Record the accepted revision, issuer and seed-derived selection. The aircraft actor then executes it autonomously.
6. If no valid candidate exists, retain a visible blocked/awaiting state and reason. Keep an airborne aircraft on its existing valid authority/fallback; never clear it through a known conflict merely to keep traffic moving.

Background clearances must not overwrite a player-coordinated assignment. When a player amendment arrives during generation, revalidate the candidate against the latest revision before accepting it. The losing stale candidate has no effect.

Under local responsibility, the background engine must stop issuing operational replacements. It may supply conflict/feasibility facts, prepare downstream coordination and maintain other background flights, but it cannot silently clear the locally controlled aircraft to descend, leave a hold, line up, take off or land.

## 7. Pre-handoff amendments and handoff behavior

The confirmed activation policy is **immediate execution after successful background coordination**, not delayed until transfer.

Implement a dedicated revisioned coordination transaction:

1. The player selects any eligible incoming/background flight from its strip, including one not yet on local frequency.
2. Present its current flight plan, active clearance, SID/STAR/runway variant, next fix, handoff fix/FL/speed, and pre-cleared fallback.
3. Submit an amendment against the displayed revision. Validate the combination as one transaction, including replacement-route entry feasibility and compatibility of changed restrictions.
4. The current background controller accepts and issues the amended clearance. Apply it to the aircraft actor immediately at the committed simulation time.
5. Publish the new clearance and coordination status to all strips/windows. Display rejection reasons without partially changing that coordination packet.
6. Recalculate crossing estimates and transfer readiness. If an amendment changes an already offered handoff, the receiving side must accept the updated offer; an earlier acceptance must not authorize stale conditions.
7. Transfer responsibility only through the defined handoff event/conditions. Coordination itself does not put the aircraft on local frequency or bypass its controlling unit. If transfer conditions are not met, retain the previous responsible unit and valid clearance/fallback; do not silently transfer, remove the strip or discard the aircraft.

For outbound aircraft still locally controlled, player instructions remain ordinary operational clearances; downstream handoff conditions are coordinated with the background receiver before transfer. After transfer, subsequent edits use the coordination path rather than direct radio instructions to an off-frequency aircraft.

Preserve the current partial-action contract for an ordinary multi-instruction radio command unless deliberately changed separately. A coordinated pre-handoff packet is atomic because route, fix, level and speed can be mutually dependent; report these two result semantics clearly in the API/UI.

## 8. Clearance-limit and fallback holding behavior

A finite clearance with a potentially unanswered onward request must include the approved fallback before the aircraft needs it. Store the published-hold reference or the complete issued hold definition in the active clearance, not in an unissued future plan.

- Predict arrival at the clearance limit using the active route/profile and request further clearance early enough for feasible deceleration and hold entry.
- If onward authority arrives, validate and activate its revision; cancel the obsolete request/fallback activation without resetting unrelated route progress.
- If it does not arrive, transition to the already cleared hold at the authorized fix and level. Continue physical movement and strip/radio updates; do not pause the simulation or overfly the limit into an unauthorized route.
- Remain in the hold until a valid onward clearance is received. Existing holding authority does not include permission to exit for a filed STAR or approach unless that exit is explicitly authorized.
- A player amendment that changes the clearance limit must also retain or replace a compatible fallback, or provide an authorized continuation eliminating that limit. Reject an internally incomplete amendment instead of silently constructing a new holding pattern.
- A published missed procedure takes precedence over unrelated clearance-limit holding on an approach that cannot continue. Any subsequent missed holding/exit authority must be represented explicitly.

Holding entry, leg time/distance, speed/level limits and exit conditions must be drawn from the published/issued procedure and applicable rule profile. Do not reuse the previous generic four-point manual hold as a substitute for every published hold.

## 9. Radio and strip behavior

Every operational phase change and accepted clearance revision produces a structured event and updated strip. Background engine changes appear as background coordination/clearance events, not as if the player issued a command or the aircraft transmitted on the wrong frequency.

Preserve check-in/readback ordering, digits/callsigns, consistent per-aircraft voices, 1.5× voice playback, the minimum 30-simulation-second unanswered repeat interval and extra deferral during active exchanges. The radio actor owns request validity and repetition; the shared channel grants transmission opportunities. Required descent/phase reports and ordinary unanswered requests must retain explicitly defined priorities.

The strip registry must be keyed by stable flight ID. A flight has a strip while Planned, AtGate, GroundTransit, HoldingPoint and background-controlled airborne states; it must not require an existing radar `PlaneSnapshot` to be visible. Creating/transferring the aircraft actor must not create duplicate strips or change identity. Radar visibility follows geographic/airborne criteria independently of strip existence and responsibility.

Add strip actions for editing the coordinated assignment, accepting/handing off responsibility, issuing the local clearance needed next, and viewing the active clearance/fallback. Show assigned and actual fix/level/speed separately. Disable inappropriate operational actions outside local responsibility while keeping authorized coordination available.

## 10. Deterministic event and motion processing

- Deliver each command, background assignment, transfer, timer expiry and simulation step through the existing Coordinator ordering boundary.
- Use typed events with flight/actor identity, generation, request ID and expected revision where applicable. Fence stale browser commands, expired offers and reset-era timers.
- For a simulation step, the actor evaluates authority/constraints, computes guidance targets, calls pure motion mathematics, commits motion, evaluates capture/termination facts and emits lifecycle/radio facts in a defined sequence. Prevent multiple actor regions from integrating the same time interval independently.
- Make multi-region transitions coherent before publishing snapshots: the aircraft must not be shown Final with an unrelated approach phase or HoldingPoint with an airborne motion mode.
- Drive all deadlines from `SimulationClock`. Gate transit randomness, holds, radio waits and background coordination must pause/scale with simulation time and cancel on disposal/reset.
- Record event outcomes and clearance revisions sufficient to reproduce a reported flight from seed, source data version, aircraft profile and command sequence. Do not introduce a separate persistence platform just to perform the migration.

## 11. Implementation sequence

### Milestone 0 — Baseline and contracts

Deliver the agreed behavioral/state-transition table, clearance/flight-plan/coordination types, ownership map and regression baseline. Reconcile the two current approach test failures caused by changed report wording, keeping separate assertions for actual descent/capture and emitted semantic report events.

Catalogue every production mutation of motion, navigation, approach phase, ground/contact, radio state and flight-phase metadata. Map each to its future actor owner. Define rule/profile provenance and data gaps for performance, protection and landing criteria before assigning numeric defaults.

**Gate:** confirmed requirements above are executable test scenarios; known baseline failures are resolved or isolated with explicit evidence. No new behavior is implemented behind ambiguous authority assumptions.

### Milestone 1 — Actor state ownership and ground model

Keep the current numeric parallel regions. Move initialization and all mutable navigation/approach context into the aircraft actor, expose read-only projections through `Plane`, and add explicit ground/contact/runway-relative altitude facts. Introduce stable flight identity and revise snapshots/codecs without breaking current command syntax.

**Gate:** every scheduled/manual aircraft has one authoritative state owner; zero/negative MSL cases behave correctly; commands retarget numeric states as before; snapshots contain no independent contradictory copies.

### Milestone 2 — Clearance and responsibility regions

Implement the typed clearance validator, revision lifecycle, completeness predicate, role permissions, fallback contract and incoming/outgoing coordination states. Route current `Simulation.applyCommand()` operations through these events rather than setting targets independently.

**Gate:** complete local clearances progress without repeated commands; incomplete next actions request authorization; background units cannot mutate locally controlled aircraft; pre-handoff amendments remain possible without granting direct radio command rights.

### Milestone 3 — Navigation and leg state machines

Migrate direct/vector/procedure/intercept/arc/DME/radial/reversal/hold execution and altitude/speed-constraint progression into hierarchical navigation states or an owned leg actor. Reuse tested pure geometry, but eliminate external leg-index/target mutation and the old `planeMove` orchestration path.

**Gate:** every supported database leg retains its termination semantics; no unsupported leg is silently skipped; one time sample integrates motion once; clearance-limit holding uses its explicit issued fallback. Compare representative event traces with the existing geometry tests.

### Milestone 4 — Background lifecycle and timed ground transit

Create actors/strips before local handoff, implement seeded compatible background clearances and gate-to-holding timers, and derive lifecycle changes from actor facts. Implement runway-entry permissions and occupancy so holding readiness cannot trigger automatic line-up/takeoff.

**Gate:** a background-controlled departure moves from gate status to ready-at-holding solely through the sampled timer; the strip remains visible throughout; a locally responsible controller must explicitly authorize the next uncovered runway action. Pausing/reloading never redraws the timer.

### Milestone 5 — Immediate pre-handoff coordination

Add revision-fenced editing of SID/STAR/runway, handoff fix/FL/speed and related clearance parameters in backend commands and strip UI. Apply accepted changes immediately via the controlling background unit; refresh transfer offers/estimates and propagate the revision across clients.

**Gate:** edits affect the actual background flight before handoff, stale or infeasible packets fail atomically, concurrent random assignments cannot overwrite them, and changed transfer conditions cannot use an older acceptance.

### Milestone 6 — Departure, en-route, arrival and approach phase completion

Wire takeoff roll/liftoff, SID exit, en-route clearance execution, arrival entry, approach authorization, final capture and missed procedure to explicit events/facts. Migrate the current published vertical guidance and turn-confirmation exchange. Complete route/dependency resolution required by the modeled IFR flight plan.

**Gate:** the phase matches the operational segment for scheduled and initialized flights; conventional finals synchronize correctly; aircraft follow already authorized profiles and enter the pre-cleared hold when onward instructions are unanswered.

### Milestone 7 — Landing and runway-vacated completion

Implement separate landing authorization, validated final/landing criteria, runway-relative touchdown, rollout and runway-vacated occupancy release. Preserve published go-around behavior whenever continuation/landing criteria or authority are not satisfied. No taxiway-to-gate movement model is introduced.

**Gate:** approach clearance alone never produces a landing; a valid cleared landing completes the runway lifecycle; missed aircraft retain their published route; runway occupancy prevents conflicting background authorizations under the implemented rule profile.

### Milestone 8 — Radio, strips and removal of competing legacy state

Finish radio actor integration and display every background/local lifecycle state, current clearance, pending request and coordination revision. Remove the unused old machine and legacy timer/status side effects only after all consumers have migrated; retain compatibility text as a derived projection if still required by the UI.

Update `src/core/fsm/plane/plane.md`, this report, command documentation and browser tests around the resulting single state model. Remove obsolete event names and direct-mutation paths after a repository-wide search.

**Gate:** no production caller bypasses the actor to advance a procedure, change phase or mutate motion targets. No legacy timeout authorizes a runway operation. Reconnect restores current strips/state without replaying old transmissions or reinitializing flights.

## 12. Files and interfaces affected

| Area                                                    | Planned work                                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `src/core/fsm/plane/`                                   | Root actor, parallel/hierarchical regions, guards, actions, event types and read-only projections                |
| `src/core/entities/Plane.ts`                            | Reduce to facade; remove independent navigation/radio mutations; actor lifecycle/disposal                        |
| `src/core/Simulation.ts`                                | Deliver events; background actor creation, transfer and shared runway/traffic coordination                       |
| `src/core/navigation/`                                  | Separate pure geometry from execution ownership; migrate decisions/state to owned FSM regions                    |
| `src/core/traffic.ts`                                   | Resolved IFR flight plans, background assignments and stable pre-handoff flight identity                         |
| `src/core/commands.ts`, `usecases/HandleCommand.ts`     | Existing radio commands plus distinct coordination/line-up/landing operations with documented result contracts   |
| `src/core/pilot-radio.ts`                               | Radio actor state and shared-channel integration; preserve repeat/priority behavior                              |
| `src/core/SimulationClock.ts`, Coordinator, Scheduler   | Reuse deterministic clock/order; fence actor/timer events by generation                                          |
| SQLite gateway and scenario contracts                   | On-demand route/hold/dependency information; preserve source version and data diagnostics                        |
| `src/shared/protocol.ts`, `snapshots.ts`, display state | Clearance/responsibility/lifecycle/coordination snapshots and revision-safe requests                             |
| `resources/js/workspace/`                               | Background strips, phase/readiness labels, pre-handoff editor and authority-aware actions                        |
| Existing tests/scripts/documentation                    | Migrate fixtures to actor events, add scenario traces and remove assumptions about automatic legacy phase timers |

## 13. Verification and completion criteria

1. **State ownership:** changing a facade getter/copy cannot mutate authoritative context; no duplicated navigation cursor or phase. Every accepted event leaves parallel regions coherent.
2. **Autonomous execution:** an IFR aircraft with a complete applicable clearance executes route, altitude/speed restrictions and authorized phase transitions without extra ATC commands. A filed plan alone does not grant missing authority.
3. **Player authority:** line-up, takeoff, approach, landing and hold exit under local responsibility require the applicable explicit clearance. Timers, background generation and generic `continue` cannot manufacture one.
4. **Background flight:** seeded clearances satisfy plan/procedure/performance/handoff constraints; unavailable candidates produce a visible reason. Ground transit remains a timer, with no taxiway navigation.
5. **Fallback:** an unanswered onward request activates the exact pre-cleared hold and authorized level; the simulation keeps running. New onward authority exits it deterministically. Invalid fallback replacements are rejected before commitment.
6. **Coordination:** changing SID/STAR, fix, FL or speed before handoff changes actual flight behavior immediately after background acceptance. Cross-client stale writes and old handoff acceptances cannot win against the committed revision.
7. **Lifecycle:** test gate, holding, line-up, takeoff, departure, en-route, arrival, approach, final, landing, missed and runway-vacated paths, including initialization into an already airborne state.
8. **World data:** exercise elevated and below-sea-level airports, reciprocal runways, date-line/polar geography, procedure variants, time/distance holds and source-data faults. Do not infer ground contact from zero MSL.
9. **Radio:** preserve phrase/readback contracts, 1.5× voice profiles, 30-second minimum repeats, conversation deferral and no replay after reconnect; obsolete requests disappear after amendments.
10. **Determinism:** identical source/profile/seed/events/time samples yield identical states and sampled ground deadlines; pause/rate/reset/disposal do not leak timers or actors.
11. **Shared UI:** strips exist before handoff and outside local control, retain stable identity and distinguish actual from assigned values. Preview/edit operations cannot issue unintended operational clearances.
12. **Removal audit:** `planeMove` and legacy callbacks no longer make control decisions outside the actor; old machine/state aliases are removed or explicitly derived; all production event producers and consumers are documented.

Run targeted actor/geometry tests per milestone, then command/protocol, clock/traffic, and shared-window browser integration tests. The final acceptance scenario must include an unprompted background departure reaching holding, a coordinated incoming STAR/FL/speed amendment before handoff, a complete local clearance flown autonomously, an unanswered limit entering its pre-cleared hold, and both cleared landing and published missed outcomes.

The work is complete only when lifecycle and clearance decisions have actually moved into the FSM and these scenarios pass. Adding phase labels, wrapping the old mutable orchestrators in actions, or showing new strip labels alone does not satisfy the goal.

## 14. Implementation record — 3 December 2026

The aircraft actor now owns motion, navigation and procedure cursor, approach capture, radio requests, clearance revisions, responsibility, ground contact, ground deadlines, identification and operational lifecycle. `Plane` exposes frozen projections and sends typed actor events. The navigation modules outside `fsm/plane` are event facades; execution is inside the actor. The unused `old_plane` machine and its tests have been removed.

The parallel regions are Vertical, Horizontal, Speed, FlightPhase, FlightProcessing, Navigation, Responsibility, Clearance and Radio. Procedure navigation exposes owned leg substates for fix, altitude, manual termination, arc, intercept, reversal and hold, plus complete/unable states. FlightProcessing runs Guidance → Integration → Capture → Completion once for each sample. New clearance targets can reverse a maneuver without changing actual position/level/speed immediately.

### Delivered behavior

- Ground contact is explicit. Zero MSL is a valid airborne altitude; elevated/below-sea-level runway contact uses runway elevation. Actor creation, ground movement, readiness, line-up and takeoff authority are separate events. The seeded gate-to-holding duration is sampled once per flight, between 60 and 180 simulation seconds. This is a simulation timing choice, not a taxiway or aircraft-performance model.
- Departures become visible as background actors before handoff, pass through AtGate/GroundTransit and wait at Hold. Readiness offers transfer; it never grants line-up/takeoff. `REL` accepts an offered transfer. `LINEUP` and `TAKEOFF` require local responsibility and available runway authority. Ground altitude/speed assignments are retained without initiating motion.
- Incoming aircraft execute their background clearance before transfer. The coordination editor issues an atomic `COORDINATE` packet with simulation generation, actor identity and expected revision. Accepted procedure/runway/fix/level/speed/fallback changes affect the actual background flight immediately. Stale or incompatible packets leave operational state unchanged. Coordination does not transfer frequency/responsibility.
- The database loader reads published holdings and a direction-aware worldwide airway graph, retaining altitude bounds. It loads SID/STAR dependencies for a bounded remote-airport pool. Route resolution requires published terminal/airway connections with matching identifiers and coordinates; it does not invent direct connections. Database arrival candidates require a resolved terminal-to-terminal IFR plan and a published fallback at the local clearance limit. Departure candidates require an executable SID and compatible aircraft/runway, without a published SID-end hold or complete remote plan; airport-adjacent SID endpoints remain eligible. The local controller guides the departure to a release fix and issues `CH ATC`. A transferred departure completes its local lifecycle at the cleared fix instead of synthesizing an external flight. If onward instructions are missing while still locally controlled, the existing internal holding fallback remains available; this is never announced as an unissued holding clearance. Unsupported/manual-discontinuity candidates are excluded. Fewer flights are preferable to an invented clearance; no candidates produces an explicit error. The airport catalogue and local published procedure inventory remain worldwide.
- A finite clearance stores its holding authority. At the limit the actor flies the issued HM leg, time/distance, turn direction and altitude. It continues moving while awaiting onward clearance. Coordination changing the route limit requires a compatible replacement fallback. A handoff fix is tracked separately and does not shorten the active route limit. Direct/procedure radio clearances retain an internal holding fallback at the last cleared fix without adding holding instructions to radio readbacks. The pilot requests onward instructions before reaching the fix. Heading instructions supersede the finite route. Published missed procedures retain precedence over unrelated fallback holding.
- After an accepted outbound transfer, a revision-fenced background continuation can authorize the next resolved segment only when its fallback is available. If dependency/holding data is missing, the actor retains its existing valid hold and displays the reason.
- Physical runway occupancy checks include reciprocal and intersecting pavement. They reject conflicting line-up/takeoff/landing commands and prevent touchdown on unavailable pavement. This is not a wake-turbulence or separation-minima implementation.
- Pilot request state is actor-owned; channel arbitration remains shared by the simulation. The 30-second unanswered repeat floor and conversation deferral remain. Leaving-level descent reports are generated from actual descent. IDENT expires in simulation time. Browser speech uses the requested 1.5× profiles.
- Strips use stable flight IDs through planned/background/active states and remain available independently of radar visibility. The editor displays current clearance revision and rejects stale multiwindow edits. Blocked planned flights retain their reason on the strip.

### Landing and approved training profile

The user approved **a labelled simplified training profile** on 3 December 2026. Every aircraft now starts with `Simplified training — prototype v1`; the strip shows this name when an approach is active. `LAND` supplies independent landing authority and a final-speed target capped at the prototype V2 (150 kt). Approach clearance alone still executes the published missed procedure.

| Criterion            | Simplified training rule                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------- |
| Final speed envelope | 120–180 kt (prototype MAS to V2 + 30)                                                        |
| Sink-rate limit      | 2,000 ft/min (existing prototype vertical-rate magnitude)                                    |
| Heading error        | At most 5° (existing final-capture tolerance)                                                |
| Cross-track error    | At most 30 m, further limited by published runway half-width when available                  |
| Threshold height     | At most 100 ft above runway elevation; this is a training continuation criterion, not DA/MDA |
| Contact              | Within 1 ft of runway elevation after threshold crossing                                     |
| Runway length        | At least 6,000 ft, plus sufficient actual remaining distance for modeled flare/stopping      |
| Rollout deceleration | 3 kt/s (twice the prototype airborne speed-change rate)                                      |

`landing.ts` validates explicit profile provenance and criteria, then checks final geometry, sink/speed, runway availability and remaining stopping distance. Contact occurs at runway elevation after physical threshold crossing, followed by rollout, RunwayVacated and Completed. Failure retains the published missed route. Tests cover both the default training profile and an explicitly supplied synthetic test profile. The profile event remains an internal integration seam, not an unrestricted browser edit control.

The training profile deliberately does not claim published approach minima, aircraft-specific performance, protected holding airspace, obstacle clearance, wake rules or regulatory separation. Source altitude/holding bounds and runway geometry remain authoritative inputs. The route resolver establishes published topology and source altitude bounds; full topology is not permission for an unissued approach or landing. Missing background continuation authority retains the already cleared hold with a visible issue.

### Verification

Focused tests cover revision fencing and atomic rejection, immediate background amendments, explicit runway authority, gate timing, frozen projections, airborne zero MSL and runway-relative ground altitude, numerical maneuver reversals, issued timed holding, directed/date-line airway resolution, reciprocal/intersecting runway occupancy, landing with test-supplied criteria, and published missed outcomes. Existing geometry, approach, command, radio, clock, database and socket tests remain regression checks.

`scripts/fsm-smoke.mjs` verifies two independent browser workspaces against one private application: a background strip, immediate speed coordination, rejection from a stale editor, unchanged responsibility and no browser page errors. It uses an explicit isolated route fixture, not a user server or source-database write.

Acceptance uses the user-approved simplified training model. Published/certified aircraft performance, holding protection and separation profiles remain outside this model; the implementation does not invent these source data. The checks below establish simulator behavior rather than aviation certification.

### Continuation — handoff readiness and amendment validation

- Coordinating a departure's assigned altitude/speed no longer blocks release at the holding point. Departure readiness depends on reaching Hold; the airborne targets remain assigned and do not initiate ground motion. Line-up and takeoff still require separate local clearances.
- Incoming handoff conditions enforce an assigned altitude of zero feet MSL. Zero is a valid airborne level, rather than an omitted condition.
- Coordination validates the effective handoff fix, including a retained fix from the previous revision, against the amended route. A route replacement that strands that fix is rejected atomically before operational state changes. Reachability and published fix constraints also apply to retained fixes.

Regression coverage includes a coordinated departure remaining stopped through release/line-up and subsequently climbing toward its amended altitude after takeoff, atomic rejection of an incompatible retained handoff fix, and an incoming zero-MSL handoff offered only after reaching its level.

Verified on 3 December 2026:

- `pnpm test --runInBand`: 38 suites, 222 tests passed.
- `pnpm exec tsc --noEmit` and `pnpm typecheck:client`: passed.
- `pnpm build:server` and `pnpm build:assets`: passed.
- `node scripts/fsm-smoke.mjs`: passed against the rebuilt server, with two browser contexts and no page errors. The isolated test required permission to bind a local ephemeral port and launch Chrome outside the sandbox.

These checks cover the automated scenarios described above. The combined end-to-end acceptance scenario in section 13 and the full worldwide data matrix have not been established by this continuation.

### Radio instruction correction

Per the user clarification, holding at the last cleared fix is internal simulator logic, not an additional ATC radio instruction. Direct/procedure commands retain an internal fallback at their last geographic fix. The pilot requests further instructions while approaching the limit (within the existing five-NM or two-minute request window) and repeats unanswered calls under the existing radio timing rules. Without onward clearance, the aircraft enters the internal hold and continues asking ATC for instructions. Published holding geometry is used when available; otherwise the simplified training fallback is a one-minute right-hand hold using the bearing to the fix. The assigned level is retained. Explicit HOLD commands and holds contained in a cleared published procedure remain supported.

ATC messages and pilot readbacks contain only the issued instructions, with no appended fallback holding text. Numeric headings/radials, speeds and flight levels are rounded to whole numbers for radio text; simulation geometry remains precise. `PLANE0 TO GONGA FL90` produces `PLANE0, direct GONGA; descend to flight level 90.` when descending. This supersedes the earlier requirement to announce a fallback with local direct/procedure commands.

Verification after the radio clarification: all 38 suites / 227 tests passed, including approach-to-fix requests, unanswered repeats, internal holding with and without published geometry, and rounded instruction-only readbacks. Server TypeScript/build, client typecheck, formatting and diff checks passed.

### Landing elevation correction

Assigning an approach runway through the actor's draft facade now updates `groundElevation`, as does a coordinated runway change. Previously this field could remain zero: landing criteria then treated an elevated runway as excessive height above ground, triggering a missed approach, and some low-elevation runway landings incorrectly completed at zero MSL. Regression tests fly complete I16RY and I15-U approaches after a separate LAND clearance and verify touchdown at 7 ft and 341 ft respectively.

An isolated plain-text ROME scenario trace now completes seven of eight tested approaches with LAND (I16RY, I25, I34L, I34R, R34C, R34R, I15-U). That initial trace also identified a separate I15-X final-course/capture inconsistency, resolved by the continuation below. This change does not disable go-around checks for an unavailable runway or an invalid final path.

Validation: the focused approach/landing/operations suites passed (36 tests); server typecheck/build, client typecheck, formatting and diff checks passed. The full run passed 228 tests and failed one existing speech-rate expectation in `resources/js/workspace/speech.spec.ts` (expected 1.425, actual 1.04); speech files were not changed by the landing correction.

### Final-course and threshold-crossing continuation

The final CF leg of an ILS/RNAV approach now steers along the resolved FAF-to-threshold axis used for capture and vertical guidance. Previously I15-X could follow the CF source course while capture checked a different line through the FAF coordinates, lose vertical capture and reach RW15 above its altitude constraint. CF completion now checks the actual guidance course. Other procedure legs and published missed routes retain their source courses.

Landing captures the physical runway threshold within each movement sample and integrates the remaining sample time under flare guidance. It does not postpone the flare until the end of a two-second sample or until a downstream MAP is reached. This avoids consuming runway distance before flare and falsely failing the stopping-distance check. Threshold intersection allows one centimetre of numerical roundoff; landing speed, sink, alignment, height, runway availability and stopping limits remain unchanged.

Go-around reasons now identify the failed check: occupancy/closure, lateral/heading alignment, speed, sink, threshold height or stopping distance. These reasons use the existing approach snapshot/strip field.

The rebuilt-server trace completes all eight ROME approaches with separate LAND clearance: I16RY, I25, I34L, I34R, R34C, R34R, I15-U and I15-X. Focused approach/landing coverage passes 31 tests, including actual course loss, occupied pavement, a downstream MAP and 0.5/2-second threshold crossings. Server typecheck/build and client typecheck pass.

Full continuation run: 230 passed / 4 failed across 38 suites. The remaining speech-rate assertion expects the previous rate; two socket cases still command PLANE0 after the concurrently edited default callsign became TST0. The full run also reported an application-lifecycle failure; all three application tests pass in isolation. The speech/default-callsign edits were left intact.

### Speech and test-callsign expectations

After the user changed speech profiles and the generated test-aircraft prefix, the speech assertions use ATC base rate 0.8 / pilot base rates 0.95 and 0.99 with the 1.3 multiplier. Socket and workspace browser tests now address TST0, including its spoken T S T zero callsign. All 38 suites / 234 tests pass. Server/assets builds and formatting checks pass; all 14 workspace browser checks complete with no page errors. The isolated browser runner exited successfully after delayed cleanup.

### Combined altitude readbacks and fix pronunciation

An accepted airborne altitude change now produces one pilot acknowledgment including the current level: `Descending to FL 120, leaving now 170, PLANE123.` Climbs use the same structure. Equal-level and ground assignments do not claim that the aircraft is leaving its level. The application marks that target as read back through an actor event so the next movement sample does not enqueue a duplicate leaving-level descent report. Compound instructions retain the merged altitude reply even if the pilot also asks for approach-turn confirmation. Automatic procedure/approach descent reports remain available when no combined radio acknowledgment was issued.

Speech text reads five-letter alphabetic fixes as normal words. Three-letter names and alphanumeric fixes use phonetic letters and individual digits (`OST` → Oscar Sierra Tango; `VP280` → Victor Papa two eight zero). Scenario navaid metadata also forces phonetic spelling for longer navaid identifiers. Runway suffix pronunciation, ordinary radio abbreviations, and existing callsign speech remain supported; compact displayed identifiers are unchanged.

Validation: all 38 suites / 251 tests pass, including combined climb/descent socket delivery without a duplicate movement report, ground/equal-level and compound readbacks, fix/navaid pronunciation and preserved callsign/runway speech. Server/client typechecks, server/assets builds, formatting and diff checks pass.

### Explicit holding conversations

The actor distinguishes assignment from actual entry and counts full circuits on returns to the holding fix. Explicit HOLD commands generate entry/assigned-level status reports without an onward question. Radio requests wait for both a completed circuit and the assigned level. Status reports use the shared `report` communication kind, do not await an answer, and remain eligible for pilot speech. The MAINTAIN alias is parsed as CAI/continue and offered for holding aircraft. As confirmed by the user, either answer preserves navigation/motion targets and defers the next question until the next completed circuit. Level amendments also renew the circuit gate. Existing automatic fallback requests remain supported.

Validation: all 39 suites / 258 tests pass. Coverage includes actual entry/full-circuit flight, descent lasting beyond the first circuit, no reply reservation for reports, repeated CAI/MAINTAIN continuation, and pilot speech of status reports. Server/client typechecks, server/assets builds, formatting and diff checks pass.

### Standard speed for explicit holding

The user selected 250 kt (the legacy approach target) as the standard speed for HOLD approach and entry. Assigning an explicit hold now sets that speed target immediately and projects it into the operational clearance, without changing actual speed instantaneously. The target persists on entry and throughout the pattern. Later explicit speed instructions remain authoritative. Published procedure/fallback holding restrictions retain their existing handling.

Regression coverage flies a 400-kt inbound aircraft to its holding fix, verifies normal deceleration to 250 kt before entry, maintains 250 kt for a full circuit, and verifies that a later 210-kt clearance is respected without exiting the hold.

Validation: all 39 suites / 261 tests pass; server/client typechecks, server build, formatting and diff checks pass.

### Manual ROGER and MAINTAIN wording

As confirmed by the user, ROGER is a manual ATC command. It acknowledges a non-request report/readback/check-in without changing operational context or creating a pilot acknowledgment loop. The actor clears an acknowledged check-in but rejects ROGER for a pending instruction request or approach confirmation. Actual descent status transmissions are categorized as reports. MAINTAIN retains the CAI continuation/circuit behavior but has distinct phraseology: ATC says `Ok Maintain`, and the pilot reads back `maintaining as instructed`. The ATC composer offers ROGER alongside the existing actions.

Validation: all 39 suites / 265 tests pass. Socket tests cover manual acknowledgments of status reports/check-ins with no pilot readback loop and exact MAINTAIN wording; holding tests preserve operational state on ROGER and retain pending requests when ROGER is invalid. Server/client typechecks, server/assets builds, formatting and diff checks pass.

### LIRQ I05-Z landing rejection diagnosis

The configured read-only navigation database supplies LIRQ runway 05 as 5,118 ft, below the training profile's 6,000-ft minimum. That condition previously shared the generic missing-data message. It now reports the actual runway length and required minimum. Landing authority does not override this check; profile limits are unchanged. At the current 150-kt target and 3-kt/s rollout deceleration, modeled stopping distance alone is approximately 6,329 ft, before flare distance, so removing the length floor alone would not enable this landing.

### Category aircraft and runway capability

The user approved simulator-only A319 light / B738 medium / B787 heavy profiles: minimum runway 5,000 / 7,000 / 9,000 ft, landing target 125 / 150 / 160 kt, and approach/holding target 220 / 250 / 250 kt. These replace the previous single prototype profile, including its 6,000-ft baseline. The actor owns the selected aircraft type and profile. Rotation/minimum airborne speeds, takeoff acceleration, landing envelope and rollout now vary by type. The shared pure profile module supplies both server checks and UI availability.

Add aircraft has a persisted type selector with Auto as default. Auto selects compatible types; incompatible options are disabled. Creation fails without adding an actor when no runway at the loaded airport supports both modeled landing and takeoff. Scheduled traffic selects a type compatible with its assigned runway/operation. Approach, LAND, LINEUP, TAKEOFF, runway-specific procedures and coordination reject unsuitable runway assignments before granting authority or changing navigation. Physical capability is separate from runway opening and occupancy. Capability checks require known geometry/width, category minimum length and enough modeled acceleration/stopping/flare distance. Full training assumptions are recorded in the README.

Acceptance with the configured read-only source database: LIRQ runway 05 is 5,118 ft by 148 ft. Auto admits A319; B738 and B787 are rejected. An A319 cleared for I05-Z and LAND completed touchdown, rollout and runway vacation at elevation 123 ft. Browser verification covers LIRQ disabled incompatible types, Auto A319 creation, rejected B787 creation, explicit B787 selection at LIRF, saved selection across reload and no page errors.

Validation: all 40 suites / 285 tests pass, including category initialization and holding speeds, runway admission and atomic clearance rejection, landings for all three types, A319 takeoff distance and compatible scheduling. Server/client typechecks, server/assets builds, formatting and diff checks pass. The isolated browser acceptance test and real LIRQ I05-Z A319 landing both pass.

### Arrival release levels

Arrival handoff levels use the actual published STAR release fix, rather than the first
altitude found anywhere in the procedure or the holding altitude at its end. The training
profile targets about 300 ft per NM from the airport (FL150 at 50 NM), rounded to thousands
of feet with a nominal FL050–FL300 range. The release fix's exact, minimum, maximum and
window constraints take priority over that heuristic. If a whole flight level cannot satisfy
both the fix constraint and the airport MSA floor, that arrival candidate is excluded.

The SQLite loader imports airport MSA records. For handoff planning, the highest published
sector altitude is used as a conservative airport-wide floor. DFD v1.15 three-digit
[ARINC 424 field 5.147](https://s8f1feefd4f70cc50.jimcontent.com/download/version/1347002609/module/6126893315/name/ARINC%20424-17.pdf#page=120)
values are hundreds of feet (`88` becomes 8,800 ft); already-expanded feet are also supported.
The published MSA's radius is not expanded: this planning floor does not certify obstacle
clearance outside the source sector coverage. Published STAR constraints remain required.
When MSA data is absent, arrivals still use STAR constraints and the Schedule panel shows
**MSA unavailable**, as confirmed by the user.

Incoming aircraft maintain the assigned handoff level until release is accepted. The
ordinary 500-ft handoff matching tolerance never permits actual altitude below the published
minimum/MSA floor or above a published maximum. Coordinated arrival level changes undergo
the same source-limit validation. STAR-end holding altitude remains separate from the
entry handoff level; a lower published holding level does not force low arrival releases.

### Scheduled arrival/departure balance

Scheduling rotates among eligible airport/direction groups, then randomly selects a route
and remote airport within that group. A direction with many SID variants or remote choices
cannot crowd out arrivals with fewer eligible STAR combinations. Slot intervals, complexity,
weather/runway eligibility, and source constraints remain unchanged. A direction with no
eligible candidates is still reported as unavailable; balancing never invents procedures.
