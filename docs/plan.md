# Architecture modernization plan

## Objective and scope

Modernize the active TypeScript implementation into a deterministic, testable simulation with explicit state ownership and validated client/server contracts. Replace CreateJS with PixiJS while preserving aircraft commands, navigation behavior, radar appearance, and interaction in small, reviewable changes.

**Confirmed renderer decision:** use PixiJS for the active TypeScript browser client. The migration does not replace the frontend with a new application framework or change the root-level legacy browser implementation.

**Confirmed package-manager decision:** migrate the shared backend/frontend package to pnpm at the start of Phase 1, after recording the existing baseline. Keep one package initially and one authoritative pnpm lockfile; defer workspace splitting and unrelated dependency upgrades.

**Confirmed frontend build decision:** replace Webpack with Vite in Phase 1 after pnpm verification and before PixiJS migration. Keep plain TypeScript, Express, Socket.IO, and Jest; use a separate TypeScript check alongside the Vite build.

**Confirmed workspace and transport decisions:** retain Socket.IO and build a panel-based workspace. Panels can be docked, rearranged, resized, or detached into browser windows that the operator can move to other monitors. Use PixiJS inside radar panels and HTML/CSS for strips, communications, and controls.

**Confirmed initial speech scope:** add optional push-to-talk command input and synthesized pilot readbacks behind provider-independent speech interfaces. Start with browser speech adapters where supported, retain keyboard/text operation, and keep cloud or self-hosted providers replaceable without changing simulation logic. Free-form AI pilot conversation is deferred.

**Confirmed aircraft/pilot behavior:** aircraft autonomously follow their cleared flight plan and assigned procedures, including STARs, without repeatedly asking permission. ATC may revise their clearance at any time. Pilots explicitly request further instructions when their clearance no longer defines what to do next, and question or refuse commands only for concrete safety, feasibility, ambiguity, or contextual logic concerns. These are simulator behaviors to implement, not a claim of certified operational aviation rules.

**Confirmed command assistance:** selecting an aircraft or typing its callsign opens look-ahead suggestions that narrow as the command is typed. Available choices reflect current aircraft, clearance, runway, and traffic state; likely next actions appear first. Suggestions support quick composition and explicit submission, never automatic execution.

**Confirmed warnings and scoring:** unsafe or harmful instructions generate simulation warnings and can be refused by pilots. The human player receives negative points for defined bad behavior and positive points for achieved goals, including safe on-time departures/landings and maintained separation. Detection uses explicit modeled rules; unavailable safety data must not be presented as a successful check.

**Confirmed aircraft scheduling:** flight schedules include ETA and ETD. Upcoming flights appear on strips before becoming active under ATC control; schedule-driven events bring aircraft onto frequency requesting instructions. Track operational delays against the schedule and attribute penalties only to evidenced ATC coordination failures.

The starting point is [architecture.md](architecture.md). This document is an implementation proposal; writing it does not implement or activate the changes below.

The proposed default remains one shared simulation per server process. Connecting and refreshing clients will retrieve its state without resetting it. Multiple independent sessions, durable storage, authentication, a frontend framework migration, microservices, and new legacy-feature implementations are outside this plan. Revisit those choices only when product requirements justify them.

## Target architecture

```mermaid
flowchart LR
    UI[Panel workspace and detached windows]
    Radar[PixiJS radar panels]
    Panels[HTML strips and control panels]
    Transport[Socket.IO adapter and protocol validation]
    Application[Application commands and ordered execution]
    Simulation[Simulation: state, commands, tick]
    Aircraft[Aircraft state, FSM, navigation and motion]
    Loader[Scenario loader]
    Files[Navigation file adapters]
    Scheduler[Clock and scheduler]
    UI <-->|Commands, results, snapshots| Transport
    UI --> Radar
    UI --> Panels
    Transport --> Application
    Application --> Simulation
    Application --> Loader
    Loader --> Files
    Loader -->|Complete validated scenario| Application
    Scheduler --> Application
    Simulation --> Aircraft
```

Keep the existing repository and ports-and-adapters approach. Introduce boundaries where they remove concrete coupling, without a broad directory rewrite. Names such as `Simulation`, `AircraftState`, and `PlaneSnapshot` below are proposed implementation names.

| Boundary | Responsibility |
| --- | --- |
| Simulation | Own live scenario and aircraft state; apply domain commands; advance simulation time; expose snapshots |
| Aircraft state and FSM | Keep one authoritative set of aircraft values; express flight modes, guarded transitions, targets, and navigation state |
| Application layer | Parse radio instructions, coordinate loading and resets, order state changes, and return command results |
| Infrastructure | Read navigation files, run the clock, serve HTTP, and translate Socket.IO requests/results |
| Shared protocol | Define serializable client/server types and runtime validation without importing live domain entities |
| Browser | Maintain display data, synchronize from snapshots, and render local pan/zoom state |
| Workspace | Own panel identities, dock layout, detached-window lifecycle, and saved layout preferences |
| Panel | Render its subscribed data and own local view settings; send commands through the shared application protocol |
| Speech | Adapt recognition and synthesis providers; normalize transcripts into validated commands and speak readbacks derived from application results |
| Pilot behavior | Follow active clearance, detect when further instructions are needed, assess commands, and produce structured radio requests or objections independently of speech providers |
| Command assistance | Generate eligible command candidates from domain rules, rank by context and typed prefix, and present structured choices in every command-capable panel |
| Safety and scoring | Assess commands and evolving traffic, emit explainable warning incidents, and score deduplicated outcomes against scenario objectives |
| Flight schedule | Own upcoming flights, ETA/ETD and activation milestones, schedule-triggered radio calls, and delay evidence using simulation time |

## Delivery sequence

Complete each phase with its acceptance checks before proceeding to dependent work. Keep behavior corrections distinct from structural refactoring, and record intentional differences from the baseline.

### Implementation progress

Phase 1 tooling and lifecycle changes are implemented and verified: final fresh frozen offline install and `pnpm build` passed, with 12 suites / 53 tests. Baseline: 9 suites / 46 tests and both former npm/Webpack builds passed (Webpack warned about an unset mode). The npm lockfile was chosen as the authoritative source because the existing scripts and installed graph used npm; it was imported before removing obsolete tooling. Node 22 types and Sass were updated only to meet Vite requirements, with missing direct type/PostCSS dependencies declared explicitly.

Delivered: pinned pnpm and lockfile, fresh frozen installation, Vite development proxy and production HTML/assets, separate browser type check, imported Socket.IO client, reload cleanup, importable application construction, actor/socket/server shutdown, corrected compiled-only geometry import, and updated startup instructions. Browser smoke checks covered production and development scenario/aircraft rendering and socket upgrade. Regression tests now include packaged assets, both socket transports, shutdown health, command decoding, ROME loading, and heading/initial-leg behavior.

Phase 2 is also implemented and verified with `pnpm build` (14 suites / 69 tests): plain validated protocol snapshots, stable aircraft IDs, simulation/generation/revision headers, per-view Socket.IO rooms, client identity metadata, awaited command results including partial application, nondestructive connect/reconnect, explicit reset, and browser display replacement. A short application queue serializes snapshots/commands/ticks around asynchronous loads; failed loads restore the previous scenario and geographic parameters. Existing aliases remain; ambiguous callsign prefixes and invalid parameters now produce errors. Flight-level input is converted explicitly to feet at the command boundary. Browser checks verified two views and repeated refreshes retain the same aircraft and scene counts, and reset clears both views.

Phase 3 is implemented and verified with `pnpm build` (16 suites / 79 tests): `Simulation` owns active state, aircraft creation, domain command application, explicit elapsed-time ticks, snapshots, reset, and disposal. `parseRadio` is independent of command application and configuration. The application coordinator owns asynchronous ordering, and the infrastructure scheduler injects monotonic time, coalesces pending pulses, settles elapsed time before commands at the previous rate, and skips old-generation pulses after reset. All simulation-owned aircraft share a virtual clock for XState and legacy callbacks, plus an injected random source; deterministic tests use a fixed initial simulation ID and seeded randomness.

Timing policy: `!PAUSE`/`!RESUME` freeze/restore simulation progression; `!X1`/`!X2` select rate without rescaling timestamps. Catch-up is capped at ten real seconds per sample and integrated in steps of at most two simulation seconds, split further at timer deadlines. Discarded real seconds are visible in snapshot/time events and the browser clock line. At Phase 3 delivery, legacy route evaluation remained once per outer tick and integer rounding still applied. Phase 4 replaces these compatibility limits with capture-gated guidance and fractional motion. A low-altitude command now explicitly uses feet rather than being reinterpreted by the legacy magnitude heuristic.

Phase 4 is implemented and verified with `pnpm build` (17 suites / 97 tests): the XState actor is the sole owner of numeric aircraft state and targets, with read-only Plane projections and explicit altitude/heading initialization APIs. Numeric regions accept retarget/reverse/maintain commands while a maneuver is active; exact capture stops the appropriate rates and modes. The duplicated target climb rate and magnitude-based altitude inference are removed. Pure `motion.ts` retains fractions and circular turn direction. One navigation record owns route metadata, cloned legs/index, direct targets, radial tracking, and holding geometry.

Guidance now advances on actual capture (including swept-segment crossings), not timer frequency. Procedure replacement clears old legs; direct-to/vector/radial/hold instructions supersede previous lateral guidance, while speed/altitude amendments preserve it. Supported legs are IF/TF/DF/CF/CA/VA/VM/HM; unsupported legs and missing required geometry are rejected before changing the active route. Basic radials and four-point holds are tested, without claiming full RNAV/procedure-turn/constraint support. The existing flight-phase transition policy is unchanged. Snapshots preserve legacy numeric names and add plain phase/ground/guidance metadata.

Validation includes deterministic unit/integration checks and a live browser reversal of turn, climb, and acceleration. The former ten-second motion fixture is preserved within one foot in altitude, with identical heading/speed and endpoint projection; short samples retain fractional changes. Full published procedures, clearance limits/pilot requests, complete constraints and operational safety remain later work. Existing image/push scripts still reference an absent Dockerfile and were not activated. At Phase 4 delivery, Phase 5 was next; phases 5–6 are recorded below. Panel, speech, pilot, scoring and scheduling work remains planned.

Phases 5 and 6 are implemented and verified: 18 suites / 105 tests, both builds and browser type checking passed. Scenario gateways no longer close over live context: asynchronous reads feed pure parsers, assembling a complete candidate with validated bounds, identities/references, source units and constraint fields. Requests load in arrival order outside the mutation queue; installation alone joins the coordinator. Successful installation stops old actors, clears aircraft, resets timing, increments generation and broadcasts a complete snapshot. Failed loading leaves the current state untouched. `!LS NAME` supports named scenery; `!LS` still defaults to ROME. Repeated ROME loads produce 3 airports, 12 runways, 1,937 distinct geographic fixes and 912 ATS/procedure variants without duplicates. Unsupported guidance types remain explicitly unsupported, with their source encoding retained. Unused loading placeholders and their gateway contracts were removed.

The active radar now imports pinned PixiJS 8.23.0 through Vite and explicitly permits WebGL only. Browser view state and protocol display data are separate from server entities and graphics. Navigation/trail/symbol/label layers, bitmap text, fixed projection, cursor-anchored bounded zoom, captured drag panning, resize/DPR handling, local aircraft selection, frame invalidation and owned-resource disposal are implemented. The previous projected one-minute line is retained; no historical trails or interpolation were invented. Waypoint label offsets are deterministic instead of random. CreateJS packages/types and the active compatibility script are removed; root legacy assets/references remain.

Validation includes fixture success/failure and ordered-load tests, repeated ROME validation, server/socket integration, two real browser views, fixed-scene visual/performance comparisons, high-DPI rendering, viewport interactions, rapid replacements and repeated application disposal. Measurements, exact renderer limits and reproduction instructions are in [Phase 5–6 validation](validation/phase-5-6.md). The WebGL representative scene meets the recorded frame-submission target; stress capacity is documented rather than generalized to all hardware. Phase 7 is implemented (see below). Safety/pilot behavior, full RNAV constraints and ETA/ETD scheduling remain later phases.

### Initial command-assistance UI

The [improve1 additions](improve1.md) implement per-radar label sizing, shared aircraft
highlighting and staged, context-ranked command composition. An initial browser helper uses
current FSM projections, guidance and route/target data; action selection opens parameter
choices before filling a draft for explicit submission. Ranking is deterministic and
explainable. This is the UI foundation for Phase 10; authoritative traffic-sensitive
eligibility, full safety assessments, pilot challenges and scoring remain later work.

### Scheduled traffic and weather implementation

The user-requested [Schedule/METAR/Runways scope](schedule.md) is implemented ahead of the
remaining speech/pilot phases. The backend owns a rolling-hour schedule, five complexity
levels, signed timing variation, ETA/ETD, pending-strip preview and one-time aircraft
handoffs. Synthetic METAR reports and headwind/crosswind runway selection are generated
on scenario load; scenery operational flags may be replaced, as confirmed. Start/Reset
retains the loaded scenario and weather and creates a fresh run. Geographic SID/STAR
selection uses only the guidance subset already executable by the simulation.

Schedule, METAR and Runways are regular detachable workspace panels. Scheduled departures
wait for explicit TAKEOFF; the existing simplified flight dynamics remain. Full clearance
logic, schedule-driven pilot requests, landing/departure completion, ATC delay attribution
and scoring are still required in later phases. The schedule document records the exact
implemented behavior and browser validation, avoiding a claim that Phase 12 is complete.

### Phase 7 implementation

Implemented the panel workspace using the public Dockview 8.10.0 vanilla package: stable
panel identities, multiple radar/strip/communications/control instances, docking, resizing,
keyboard arrangement controls, hiding and versioned local layouts. Each window owns one
Socket.IO connection. Explicit detach/attach handshakes, exclusive panel/window leases,
single-writer coordination, epoch fencing, writer takeover and manual recovery support
independent detached windows without automatic popup restoration.

Live strips expose current/target aircraft values and stable-ID command targeting. Shared
communications retain the last 100 command outcomes; pilot dialogue and ETA/ETD remain
later work. Per-panel radar views, filters, sorting, selection and drafts survive movement.
Production builds, browser type checking and 19 suites / 110 tests pass. The isolated
multi-window browser regression passes with no page errors. Validation and screenshots
are recorded in [Phase 7 validation](validation/phase-7.md).
Phase 8 (optional provider-independent speech) is next.

### Phase 1 — Establish the baseline, adopt pnpm/Vite, and fix packaging

**Purpose:** make subsequent changes measurable and ensure the compiled application is usable.

Work:

- Run the existing tests and both builds; record failures before modifying implementation. Distinguish meaningful tests from placeholder assertions.
- Migrate package management as the first isolated change after baseline capture, before application refactoring. Inspect the existing `package-lock.json` and `yarn.lock` and actual development/build usage to choose the authoritative resolution source; record that choice rather than merging incompatible dependency graphs.
- Select a compatible Node.js/pnpm combination, pin the exact pnpm version through `packageManager`, and document the Node.js requirement. Import the authoritative lockfile into `pnpm-lock.yaml`, inspect dependency-resolution differences, and avoid unrelated version upgrades. Keep backend and browser tooling in the current single package.
- Verify pnpm from a fresh install without relying on npm/Yarn-created `node_modules`. Fix directly used but undeclared dependencies explicitly, including compiler types and bundler loaders; avoid blanket hoisting as a workaround. Review native/dependency install scripts, including `sqlite3` if retained, and commit the minimal required build-script policy for the selected pnpm version.
- Update scripts, README commands, and any existing CI/container/deployment installation paths to use the pinned pnpm version. Use `pnpm install --frozen-lockfile` for reproducible automated installs. Verify package metadata environment variables and script behavior, including `APP_VERSION`, under pnpm rather than assuming compatibility.
- Run tests and both builds with pnpm and compare to the recorded baseline. Remove superseded npm/Yarn lockfiles only after clean-install verification; do not mix package managers afterward. Distinguish pre-existing failures from migration regressions, then address packaging fixes in separate reviewable changes.
- Migrate Webpack to Vite as a separate reviewable change after the pnpm baseline passes, before changing renderer or simulation behavior. Select and pin a compatible Vite version and check its Node.js requirements together with the Phase 1 runtime choice. Retain Jest initially.
- Establish a frontend HTML entry and browser TypeScript configuration using browser-appropriate modules/resolution and isolated transpilation. Import the intended SCSS from the browser entry, retaining required Sass/PostCSS behavior. Run an explicit browser `tsc --noEmit` check because Vite transpilation alone does not validate types; keep backend compilation separate without forcing a repository-wide module-format migration.
- In development, run Vite for frontend assets and Express for the simulation. Proxy `/socket.io` to Express, supporting both WebSocket upgrade and HTTP polling; proxy any actual backend HTTP paths explicitly. Keep Vite HMR separate from application Socket.IO events and define reload disposal so development edits do not accumulate connections or renderers. The Phase 2 synchronization change must ensure frontend refresh no longer resets simulation state.
- In production, let Vite generate HTML and hashed assets into a dedicated frontend output directory separate from server `dist/`. Serve that directory from Express using a stable resolved path and serve its built HTML for the application entry. Replace the custom `/main.js` manifest-reading route; no server-side manifest integration is needed for this static HTML approach. Missing JS/CSS assets must return 404 rather than application HTML.
- Keep frontend output separate from source/static assets: do not use the current generated `public/` directory as both Vite static input and build output. Define a dedicated static-asset source, preserve required assets, and scope clean commands so parallel server/frontend builds cannot delete each other's output. Serve future detached-panel URLs through explicit application routes or query-based entry URLs, without swallowing health checks or Socket.IO routes.
- Import `socket.io-client` as a declared browser dependency instead of copying a server package's bundled client or relying on global `io`. Keep CreateJS available through an isolated compatibility script/static asset until Phase 6 replaces it; do not combine renderer migration with build-tool migration.
- Audit browser imports of Node.js `util`, `process`, configuration, and entity barrels. Narrow browser imports and remove debug-only Node dependencies; add compatibility only for proven requirements. Use explicit public client configuration, never expose server environment values through a broad `process.env` replacement. Shared protocol separation continues in Phase 2.
- Verify the new build resolves the missing compiled HTML and duplicate Webpack entry defects through its HTML/CSS pipeline. After parity checks, remove the old Webpack config, obsolete browser tsconfig, loaders/plugins, copy/manifest steps, and dependencies with no remaining consumers. Update pnpm scripts, README, and existing build/deployment paths to package both server and frontend output.
- Separate importable application construction from the executable entry point so integration tests can start and stop an instance explicitly.
- Correct shutdown ordering; stop the interval, sockets, HTTP listener, and aircraft actors with an idempotent cleanup path and bounded fallback.
- Pass effective configuration from startup rather than hard-coding production flags. Preserve the existing supported environment values.
- Add focused characterization cases for movement, heading wraparound, target arrival, radio command parsing, route progression, and the supported scenario load. Record discovered defects rather than treating them as intended behavior.

Primary locations: `package.json`, package lockfiles, pnpm policy/configuration if required, new Vite configuration and frontend HTML/static assets, browser TypeScript configuration, `resources/`, README and existing automation, `src/start.ts`, `src/gateways/http/`, `src/config/`, retired Webpack configuration, aircraft/FSM tests.

Acceptance:

- A fresh `pnpm install --frozen-lockfile` succeeds with the documented runtime/package-manager versions, approved required build scripts, and no dependence on an old modules directory. `pnpm-lock.yaml` is the only authoritative package lockfile.
- Tests, server build, browser build, and development/compiled startup work through pnpm after baseline defects are resolved. Existing automation uses the same pinned manager and frozen lockfile; installation introduces no unexplained dependency upgrades.
- A clean build produces a package that serves `/`, the main bundle, and required browser libraries with no manual file copying.
- The Vite development page loads styles and the existing radar, exchanges commands and updates through proxied Socket.IO, and survives HMR/reload without leaked browser resources. Test HTTP polling and WebSocket upgrade.
- The compiled Express application serves Vite-generated HTML, styles, and hashed assets without the custom `/main.js` route or Webpack artifacts. Asset 404s, health checks, and socket routing remain correct; clean builds preserve both output trees.
- Separate frontend type checking, server compilation, Vite build, and Jest pass. Compare frontend behavior with the recorded baseline before starting PixiJS work; verify both production and development flows in a browser.
- A test can create an application on an ephemeral port and close it without leftover timers or listeners.
- Shutdown becomes unhealthy before closing and completes before the forced-exit deadline.
- Baseline behavior and unresolved defects are documented with reproducible cases.

### Phase 2 — Define protocol contracts and safe client synchronization

**Depends on:** Phase 1.

Work:

- Define shared plain-data types for aircraft/scenario snapshots, incoming messages, and command results. Keep runtime actors, methods, and server configuration out of messages.
- Include stable aircraft identifiers shared by radar and strips, snapshot revisions, and a simulation identity. Retain Socket.IO behind the existing transport boundary; identify clients/panels and support explicit subscriptions to the data each view requires. Socket.IO rooms group subscriptions; they do not define ownership of simulation state or grant command permissions.
- Validate incoming event payloads, command parameters, ranges, and unknown actions at the server boundary. Reuse an existing validation dependency if suitable.
- Preserve the existing radio action aliases and event names where feasible. Migrate server and browser together for intentional payload changes; introduce protocol versioning only if mixed client versions must be supported.
- Await parsing and asynchronous command work; catch errors at the transport boundary. Return results to the requesting client and broadcast only shared state changes.
- Replace refresh-time reset with a synchronization request. Return a complete scenario and aircraft snapshot on initial connection and reconnection.
- Define reset as an explicit application command with documented scope: replace simulation state, reset timing, stop removed actors, and publish a complete replacement snapshot.
- Make browser snapshot application replace existing display objects and aircraft references. Repeated snapshots must not duplicate runways, waypoints, or planes.
- Define command results as completion of command application, not physical completion of a maneuver. For multiple actions in one radio instruction, preserve sequential application and report any actions applied before a later failure.

Primary locations: `src/core/usecases/HandleCommand.ts`, `Dispatch.ts`, transport gateway/socket adapter, `resources/js/socket.ts`, `main.ts`, scenario/plane display handlers, and a small shared protocol module.

Acceptance:

- Refreshing or connecting a second browser preserves the shared simulation and renders its current aircraft.
- Invalid input returns a useful failure result without corrupting state or producing an unhandled rejection.
- Serialized snapshots contain only the agreed fields and no actor internals.
- Failed scenario loads are reported as failures rather than successful acknowledgments.
- Reconnection and explicit reset converge both clients to the same server snapshot without duplicate graphics.

### Phase 3 — Extract the simulation and deterministic timing

**Depends on:** Phase 2 and its snapshot contracts.

Work:

- Introduce a simulation object that owns the active state and exposes explicit domain-command, `tick(elapsedSeconds)`, snapshot, reset, and disposal operations.
- Move transport dispatch outside simulation logic. Application code translates simulation results into protocol messages.
- Separate radio-text parsing from command application. Keep configuration and Socket.IO imports outside the simulation boundary.
- Keep scheduling in infrastructure. Measure elapsed time with an injected monotonic clock; express normal speed, double speed, and pause through explicit simulation-time scaling.
- Inject a random-number source for test-plane creation. Production can retain nondeterministic seeding while tests use a repeatable seed.
- Serialize state mutations through one in-process application coordinator. This needs no external queue. Parse commands before applying them, and order completed scenario installation with other mutations.
- Inventory delayed FSM transitions and any other timers. Move simulation-affecting delays onto simulation time or inject a controllable clock; elapsed-time injection alone must not leave hidden wall-clock behavior.
- Define handling of long scheduling gaps. Establish a bounded stepping policy with a documented maximum catch-up budget and observable discarded or deferred time; verify it does not introduce a navigation regression.

Primary locations: `src/core/entities/Context.ts`, `src/core/usecases/TimerTick.ts`, `TestPlanes.ts`, command use cases, `src/start.ts`, FSM timing.

Acceptance:

- Simulation tests run without an HTTP server, sockets, filesystem, or real-time sleeps.
- The same initial state, seed, ordered commands, and tick sequence produce the same snapshots within stated numeric tolerances.
- Speed changes do not cause timestamp jumps; pause stops all simulation-time progression, including delayed flight-phase transitions.
- Command/load errors cannot break subsequent command processing or leave mutations running outside the coordinator.
- Live browser movement remains consistent with the baseline except for separately documented fixes.

### Phase 4 — Consolidate aircraft state and clarify units

**Depends on:** Phase 3 and deterministic regression coverage.

Work:

- Inventory duplicated fields across `Plane`, actor context, and snapshots, including targets, position, route position, interception, holding state, and phase flags.
- Make an explicit aircraft state authoritative. Keep continuous values there and let the FSM govern modes and transitions against that state. A candidate implementation is the aircraft actor context extended to hold the required state, with `Plane` as a facade; confirm this against route/navigation needs before migrating.
- Remove independently writable copies. Temporary compatibility accessors may delegate to the authoritative state while callers migrate; delete them when no longer needed.
- Establish canonical units: altitude in feet, heading in degrees, speed in knots, climb in feet/minute, turn rate in degrees/second, and elapsed time in seconds. Document navigation-distance units at conversion boundaries.
- Convert flight-level radio input at the parser/application boundary. Replace magnitude-based unit inference in internal APIs with explicit operations.
- Extract motion calculation and navigation guidance from the large `Plane.ts` where useful. Motion advances numeric state; guidance chooses route targets; the FSM determines allowed modes and transitions.
- Update FSM notes to agree with actual units, guards, initialization, and transition effects. Avoid changing flight-phase policy as an incidental refactor.

Primary locations: `src/core/entities/Plane.ts`, `src/core/fsm/plane/`, value objects, parser conversion, snapshot serialization.

Acceptance:

- Every current/target aircraft value has one authoritative owner and an explicit unit.
- Tests cover climb/descent, acceleration/deceleration, left/right turns across north, target capture, and representative direct-to, procedure, radial, and holding behavior.
- Tests assert numeric state and FSM mode agree after commands and ticks.
- Existing valid radio instructions retain their meaning and produce equivalent trajectories within documented tolerances.

### Phase 5 — Load complete scenarios before installation

**Depends on:** Phase 3; coordinate state-shape changes with Phase 4.

Work:

- Remove live-context closures from navigation adapters. Pass geographic bounds and required lookup data explicitly, and return parsed data.
- Use asynchronous file reads and keep parsing functions testable with small text fixtures.
- Assemble airports, runways, waypoints, ATS routes, and procedures into a candidate scenario outside the live simulation.
- Validate identifiers, references, bounds, required files, and constraints before installation. Preserve source units until explicit conversion.
- Install the completed scenario as one ordered state change. On failure, retain the previous scenario and aircraft unchanged.
- Define successful replacement semantics explicitly: clear current aircraft, stop their actors, reset timing, and publish a complete replacement snapshot. If aircraft retention is required later, treat it as a separate feature with compatibility rules.
- Serialize scenario-load requests so completion order cannot silently override request order. Keep disk work outside the mutation critical section.
- Replace placeholder scenario-loading tests with successful and failed fixture-based cases. Reconcile the incorrectly registered `loadAtsRoutes` use case and remove unused loading placeholders only after checking callers.

Primary locations: `src/infrastructure/navdata/plainTextGateway/`, gateway interfaces, `LoadScenario.ts`, application coordinator.

Acceptance:

- Adapters can be tested without a live simulation context.
- Missing or malformed data leaves the running simulation unchanged and produces a failed command result.
- Repeated loads produce equivalent scenarios without duplicate routes or runways.
- The bundled ROME scenario loads and its references validate; switching the scenario updates all connected browsers coherently.
- Measure load duration and event-loop impact before considering caching or worker threads.

### Phase 6 — Migrate the radar from CreateJS to PixiJS

**Depends on:** Phases 2–5.

Work:

- Make browser graphics depend on protocol display types and browser-owned view parameters rather than server entities or actors. Separate display-state updates from rendering before replacing graphics objects.
- Record representative CreateJS screenshots and baseline measurements using a fixed viewport, device-pixel ratio, scenario, aircraft count, and label/trail settings. Include the bundled ROME scenario and a repeatable synthetic stress scene; record browser and hardware alongside frame time and memory observations.
- Select and pin a supported PixiJS version at implementation time, checking its official APIs and browser requirements. Import it through the browser bundle rather than relying on a global script. Start with WebGL for the supported browsers; evaluate WebGPU separately if a measured benefit justifies it.
- Build a small PixiJS prototype using the existing coordinate projection: real runways and waypoints, aircraft symbols, labels, trails, pan/zoom, and selection. Measure it against the baseline before expanding the port. PixiJS remains the chosen renderer; the prototype resolves rendering settings and migration risks.
- Replace `Canvas` stage initialization with a PixiJS application and map container, preserving the canvas placement and viewport. Account for asynchronous initialization, resize, device-pixel ratio, and application disposal.
- Port `RunwayGraphic`, `WaypointGraphic`, `GridGraphic`, and `PlaneGraphic` to PixiJS containers, graphics, and text. Use explicit drawing order for navigation geometry, trails, aircraft symbols, and labels. Keep reusable geometry and update existing objects rather than rebuilding the scene each frame.
- Preserve geographic projection, heading orientation, symbol sizes, label offsets, trail length, runway styling, and visibility behavior. Define which symbols and labels keep a constant screen size while zooming, using baseline behavior as the starting point.
- Port mouse handlers to PixiJS pointer events and local viewport transforms. Preserve drag panning, wheel zoom, and supported selection/click behavior; test zoom anchoring and pointer coordinates after panning and resizing. Avoid interactive hit testing on static objects that do not need it.
- Ensure add/update/reset/reconnect paths consistently create, update, and dispose graphics and renderer resources. Repeated full snapshots must replace the scene without duplicate objects, listeners, or tickers. Reuse shared resources and release them only when their owner is disposed.
- Decouple render cadence from the two-second server update interval. Use a browser animation loop for responsive interaction and redraw only as needed. Do not change simulation time or network frequency as a side effect of replacing the renderer.
- Treat interpolation as a separate, optional visual enhancement after parity. If added, interpolate timestamped snapshots with bounded buffering; handle heading wraparound, pause, reset, reconnection, and scenario changes explicitly. Never write interpolated positions back into server state or use them to apply commands.
- Replace graphics classes incrementally in a development preview or isolated entry, then switch the active client once parity checks pass. Retain a single production renderer after migration.
- Remove CreateJS imports, globals, type references, and temporary compatibility script/static assets from the active Vite client. Remove package dependencies only after checking all consumers; retain root-level legacy assets and their working references.

Primary locations: `resources/js/graphic/`, `resources/js/controls/`, `resources/js/main.ts`, browser socket/display handlers, Vite HTML/static assets and configuration established in Phase 1, `package.json`, and `pnpm-lock.yaml`.

Acceptance:

- The active client uses PixiJS and imports no live aircraft actor implementation. Its generated HTML/bundle requires no CreateJS runtime.
- Visual comparisons cover runway geometry, waypoint symbols, aircraft headings, labels, trails, drawing order, and multiple zoom levels at normal and high pixel densities.
- Pan, zoom, resize, and supported selection/click behavior work without projection drift or coordinate errors.
- The same fixed scenes are measured before and after migration. Meet a 16.7 ms frame budget for the agreed representative scene on the recorded reference hardware, or document the measured limitation and optimization work before declaring completion. Stress-scene results establish capacity; do not claim a performance improvement without evidence.
- Repeated reset, scenario replacement, reconnect, and application disposal cycles show no accumulating scene objects, listeners, tickers, or sustained memory growth after resources settle.
- A two-browser smoke test covers load, aircraft creation, heading/speed/altitude commands, refresh, reconnect, explicit reset, and scenario replacement. Server trajectories and command results remain unchanged by the renderer migration.
- Browser console and server logs show no uncaught errors during that flow; server tests and both builds pass.

### Phase 7 — Build the panel workspace and multi-window operation

**Depends on:** Phase 2 contracts and Phase 6 radar lifecycle; integrate against the completed simulation and scenario boundaries.

Work:

- Introduce a panel registry with stable panel-instance IDs, type, title, settings, and mount/resize/dispose hooks. Support radar, strips, communications, and simulation-control panel types; identify missing strip/communication data and implement the minimum model and commands needed by these panels. Listing a panel type must not imply that dormant legacy functionality already exists in the TypeScript backend.
- Build a workspace shell supporting docking, split layouts, resizing, rearranging, and panel visibility. Evaluate a maintained layout library against the current TypeScript/browser stack before choosing it; require working detachment and accessibility without imposing a frontend framework migration. Keep layout implementation outside simulation code.
- Make radar rendering fill its panel bounds, react to container resize, and release GPU resources when unmounted. Render strip and control interfaces with HTML/CSS and preserve keyboard command entry and focus during rearrangement.
- Separate state explicitly: the backend owns aircraft, clearances, and simulation time; the workspace owns panel placement and window assignment; each panel owns zoom, pan, filters, sorting, and local selection. Cross-panel selection/highlighting is optional explicit workspace messaging, not implicit shared mutable view state.
- Detach panels through an explicit user action that opens a same-origin application window with workspace and panel identity. Move the panel by handing off its saved settings and disposing its old view after the new window confirms readiness. If opening fails or is blocked, retain the docked panel and provide an actionable message.
- Allow the operator to move detached windows manually between monitors. Automatic monitor discovery/placement is deferred; it must not be required for the workspace to function.
- Use one Socket.IO connection per browser window, shared by its panels. Detached windows connect directly to the backend, obtain the relevant snapshot, and subscribe to updates; they must continue receiving simulation data if the main window closes. Avoid relaying authoritative updates through the opener window.
- Send commands from any interactive panel through the same backend validation and ordered application path. Return command results to the initiating client/panel and publish applied state changes to all affected views. Define allowed commands by panel capability without treating a client-supplied panel type as authorization.
- Track panel attachment ownership so one instance is not unintentionally active in two windows. Support explicit attach-back and recovery when a detached window closes, reloads, or loses contact. A connection loss alone must not immediately reclaim a still-open panel; use a reconnect grace period and an explicit reclaim action for ambiguous cases.
- Coordinate same-origin windows for attachment handoff and layout changes using a small browser messaging channel. Keep simulation synchronization on Socket.IO. Tolerate missing opener references and missed window-close notifications; allow explicit recovery from the workspace panel list.
- Save a versioned layout locally, including panel identities, settings, dock structure, and intended detached placement. Restore docked panels on reload and offer user-triggered reopening of detached windows. Do not promise automatic popups or exact monitor coordinates. Distinguish local layout persistence from deferred backend simulation persistence.
- Assign one layout writer at a time per workspace, with takeover when the owning window closes. Detached panels report settings changes to that owner; define recovery when it disappears so windows cannot overwrite the saved layout independently. Invalid or obsolete saved layouts fall back to a usable default.
- Keep simulation reset separate from workspace reset. Closing, detaching, docking, or refreshing a panel never resets aircraft or other clients' view settings. Simulation restart/replacement refreshes all subscribed panels through the protocol.

Primary locations: browser bootstrap and new workspace/panel modules under `resources/js/`, PixiJS radar lifecycle, HTML/CSS panel views, shared protocol, Socket.IO subscriptions, and application snapshot/command handlers.

Acceptance:

- Arrange radar and strips side by side, resize them, detach strips to another browser window, and attach them back without losing panel settings or changing simulation state.
- Verify the detached window on a second physical monitor when available; automated multi-window tests cover handoff and synchronization independently of monitor hardware.
- Commands from radar and strips update the same aircraft consistently in every affected panel; stable aircraft IDs resolve the same aircraft in both views.
- Opening a second radar instance supports independent zoom, pan, and filters. Moving one panel changes only its workspace placement and local view state.
- Refresh, reconnect, explicit reset, scenario replacement, popup blocking, detached-window closure, and main-window closure have tested recovery paths. Detached windows remain connected to the simulation after the main window closes.
- Reloading restores a valid saved layout and settings; detached windows reopen only through a user action. Corrupt layouts and attachment conflicts have a visible recovery path.
- Repeated dock/detach/attach cycles do not accumulate socket subscriptions, browser listeners, tickers, graphics, or GPU resources. Hidden/inactive panels avoid unnecessary rendering and resume from current snapshots.
- Keyboard focus, command entry, readable labels, and resize behavior remain usable across windows. Capture screenshots of the default and detached layouts.

### Phase 8 — Add optional speech input and pilot readbacks

**Depends on:** Phase 2 command/result contracts, Phase 3 ordered command application, and Phase 7 panel/window lifecycle.

Work:

- Define separate `SpeechRecognitionProvider` and `SpeechSynthesisProvider` interfaces outside the simulation. Recognition exposes capability detection, start/stop/cancel, partial/final transcripts, optional alternatives/confidence, and normalized errors. Synthesis exposes available voices/capabilities, speak/cancel, completion, and errors. Provider-specific objects and credentials do not cross these boundaries.
- Keep input and output independently configurable and disabled by default. Provide browser-native adapters as the first implementation where available, plus deterministic fake adapters for tests. Hide provider differences behind capability flags; do not assume confidence scores, vocabulary hints, offline processing, or voice availability are universal.
- Add push-to-talk, recording/transcribing status, transcript review/editing, decoded command preview, and cancel/confirm controls to a radio panel. Request microphone access through user action, handle permission denial and unsupported browsers, and retain keyboard input at all times. Do not silently switch to a remote provider.
- Normalize supported English ATC phrases, spoken digit sequences, flight levels, headings, speed units, callsigns, and waypoint names into the same structured commands used by text input. Use current scenario vocabulary and stable aircraft IDs to resolve targets. Start with heading, speed, altitude, and direct-to commands; explicitly reject unsupported phrase families.
- Use deterministic phrase rules rather than an LLM for initial command interpretation. Treat recognition text as untrusted input and validate again on the backend. Ambiguous callsigns, uncertain numbers, missing units, or unsupported phrases produce a clarification state without execution; never guess the closest aircraft or waypoint.
- Execute only after a final transcript has been reviewed and explicitly confirmed in the initial implementation. Partial transcripts are display-only. Assign command IDs and deduplicate submissions so repeated final callbacks, confirmation clicks, or retries cannot apply a voice command twice. Revalidate against current simulation state at confirmation time; discard stale pending transcripts on reset or scenario replacement.
- Generate pilot readback text from successful application results and relevant implemented simulation events using phrase templates. Speak the actual accepted heading, speed, altitude, or destination; failed or partially applied commands must not produce a full-success readback. Distinguish acceptance of a clearance from reaching its physical target.
- Keep a pronunciation layer for aviation digits, callsigns, and waypoint names separate from provider-specific synthesis markup. Map optional voice/rate/pronunciation controls through each adapter's capabilities; surface unavailable voice choices and provide a fallback. Show all readbacks as text even if synthesis is unavailable or fails.
- Give each readback a stable event ID and simulation generation/revision. Use one playback queue per simulated radio channel, reject duplicate playback events, and discard obsolete queued audio after reset/replacement. Reconnection restores textual history without replaying historical speech by default.
- Designate one active microphone/audio endpoint per workspace across its browser windows. Use an explicit ownership handoff with a backend lease or equivalent coordination so two windows cannot play the same channel or issue duplicate microphone commands. Release ownership on disposal, expire abandoned leases, and require a user action to activate audio in a replacement window. This ownership is separate from simulation ownership and layout persistence.
- Prevent synthesized pilot audio from becoming a new command: use push-to-talk, suspend/cancel playback while transmitting, and require explicit confirmation of the transcript. Losing window focus, releasing push-to-talk, detaching/closing the owning panel, or losing its lease must stop capture predictably; detach must not execute an unfinished utterance.
- Keep the initial browser-provider path local to its adapter; exchange validated commands and readback events through Socket.IO rather than continuously broadcasting microphone audio. Future cloud/self-hosted adapters may use a separate bounded audio request or streaming endpoint with credentials held server-side. Document each adapter's actual audio-processing location and retention behavior; browser APIs do not imply offline processing.
- Benchmark recognition on a small recorded corpus with expected structured commands, including accents, similar callsigns, aviation number pronunciation, background noise, silence, and invalid instructions. Measure correct aircraft/action/parameter extraction, ambiguity rejection, time from push-to-talk release to preview, and accepted command to first readback audio. Record browser, device, provider, and voice; avoid arbitrary confidence thresholds across providers.

Primary locations: new speech adapters and phrase-normalization modules under `resources/js/`, radio panel, shared command/readback contracts, backend command deduplication and readback generation, and workspace audio-ownership coordination.

Acceptance:

- With speech disabled or unsupported, the entire simulation remains usable through keyboard/text, with no microphone request or speech-provider initialization.
- A supported browser can capture a push-to-talk instruction, display its transcript and structured preview, submit it once after confirmation, and play the resulting pilot readback.
- Heading, speed, altitude, and direct-to examples produce the same backend commands and outcomes as their text equivalents. Ambiguous, partial, canceled, silent, and unsupported input applies no command.
- A fake recognition/synthesis provider can replace the browser adapters without changes to command validation, simulation, or readback templates. Capability and error contracts leave room for later cloud/self-hosted adapters without requiring one now.
- Denied microphone access, missing voices, provider errors, disconnects, and stale transcripts have visible recovery paths; text commands and textual readbacks remain available.
- Two windows produce one microphone owner and one audible readback per event/channel. Ownership transfer, window closure, refresh, reconnect, and reset do not create duplicate commands, replay old audio, or leave active capture behind.
- Tests cover phrase normalization, unit conversion, ambiguous target rejection, deduplication, partial command results, queue cancellation, and ownership loss. Manual headset/browser tests verify latency, pronunciation, playback activation, and absence of audio feedback; document measured limitations.

### Phase 9 — Implement autonomous clearance following and pilot radio behavior

**Depends on:** Phases 2–5 for commands, deterministic time, aircraft state, and procedure data. Radio text behavior can be developed before Phase 8; audio delivery uses its speech adapters when enabled.

Work:

- Distinguish the intended flight plan (destination and planned route) from the active ATC clearance (authorized route/procedure, vector, altitude, speed, holding, and clearance limit). Keep their revisions, source command IDs, and current leg/target explicit in authoritative aircraft state.
- Follow an assigned STAR or other supported procedure automatically through its modeled legs and applicable cleared constraints. Do not ask for approval at every waypoint or infer an approach/landing clearance solely from the destination. Expose unsupported procedure legs or missing constraints as a data/clearance issue rather than silently skipping them.
- Apply accepted ATC changes at the next ordered simulation operation: route replacement, direct-to, vector, altitude/speed change, holding, or return to an assigned route. Replace only the affected clearance dimensions and preserve independent restrictions unless explicitly superseded. An instruction cannot teleport the aircraft or bypass modeled performance limits.
- Make resumption explicit: a temporary vector suspends route guidance without deleting the intended flight plan; resuming the route requires an explicit clearance or previously defined clearance condition. Cancel obsolete targets, pending requests, and confirmation challenges when a newer accepted instruction supersedes them.
- Detect clearance exhaustion ahead of time using remaining legs, distance/time to the clearance limit, and flight phase. Generate a structured request such as requesting onward routing, approach instructions, or further vectors. Do not ask just because ATC has been quiet while a complete usable clearance is still active.
- Define deterministic request timing, cooldown, and escalation using simulation time. Emit an initial request before the limit where feasible, bounded reminders if unanswered, and an explicit status when the aircraft reaches the limit. A new valid clearance resolves the request; duplicate ticks or reconnects must not duplicate it.
- Define fallback behavior for each supported clearance-limit case before enabling it. A vector continues at the cleared heading/altitude/speed while requesting further instructions; an explicitly cleared hold continues until changed. Route-end behavior must use a modeled, scenario-appropriate contingency with available constraints. Do not silently invent a hold, turn toward the destination, extend a procedure into a landing, or stop an airborne aircraft. Where necessary contingency data is missing, expose the limitation and use an explicit scenario policy agreed before implementation.
- Assess commands through deterministic domain rules with structured outcomes: accept, request clarification, require confirmation, or refuse. Return reasons, affected clearance values, and suggested clarification as data for both text and voice. Ordinary valid commands receive a readback and execute without an additional pilot approval step.
- Check hard feasibility limits using the modeled aircraft performance envelope and current state, such as impossible speed/altitude requests and incompatible phase transitions. Assess terrain, procedure minima, or traffic conflicts only where the simulator actually has adequate data and a defined rule; expose unavailable checks rather than claiming comprehensive safety protection.
- Evaluate apparent illogic in context. A vector away from the destination can be valid for sequencing, separation, weather avoidance, holding, or an amended route, so direction alone must not trigger refusal. Use sustained unexplained divergence, clearance contradictions, and available operational context to request a reason or confirmation. Allow ATC to specify a reason or explicit revised intent without requiring a justification for every normal vector.
- Bind a confirmation challenge to the exact proposed instruction, aircraft ID, and clearance revision, with simulation-time expiry. The previous valid clearance remains active while confirmation is pending. A second explicit ATC confirmation can authorize a permissible but unusual instruction; it cannot override a hard modeled impossibility or non-overridable safety rule. Reassess changed conditions at confirmation and reject stale confirmations.
- Distinguish voice transcript confirmation from pilot challenge confirmation: reviewing recognized text only submits the instruction; any subsequent pilot objection must be resolved through a separate explicit ATC response referencing that challenge. Apply the same pilot policy to typed and spoken instructions.
- Generate template-based radio events for requests, clarification, confirmation challenges, refusals, and readbacks. Include stable event IDs, aircraft/clearance references, reason, urgency, and resolved state. Display them in the communications and strips panels even with audio disabled; route optional speech through the existing radio queue. Cancel unresolved obsolete speech on clearance changes and avoid historical replay after reconnect.
- Keep pilot decisions in the simulation/application domain and independent of TTS, STT, and generative models. Use deterministic scenarios and event traces to explain why the pilot continued, asked, challenged, or refused.

Primary locations: authoritative aircraft/clearance state, navigation guidance, FSM transitions, application command assessment and confirmation handling, simulation tick/event generation, protocol contracts, communications/strips panels, and radio templates.

Acceptance:

- An aircraft follows a supported assigned STAR through its valid cleared legs without unnecessary questions. It requests further instructions before its clearance runs out, rather than silently selecting its next clearance.
- ATC can issue a direct-to, vector, hold, route replacement, or altitude/speed amendment during flight; accepted changes take effect coherently and superseded instructions do not reappear.
- Silence during a complete procedure or cleared hold generates no needless requests. Unanswered requests follow the documented reminder and fallback policy without inventing a clearance or freezing the aircraft.
- A valid sequencing vector away from the destination is accepted. A contextually contradictory instruction generates a specific clarification/confirmation challenge; a modeled impossible instruction is refused with a reason.
- A permissible challenged instruction executes once after a matching second confirmation. Expired, superseded, or mismatched confirmations do nothing; explicit confirmation cannot bypass a hard constraint.
- While a command is pending clarification or refused, the previous valid clearance continues under its defined policy. Text and voice produce identical domain outcomes, and turning audio off does not suppress requests.
- Deterministic tests cover STAR completion, near-limit requests, no ATC response, mid-leg amendments, hold entry/exit, route resumption, legitimate opposite-direction vectors, unsafe/infeasible requests, challenge expiry, and updated conditions at confirmation. Record the configured thresholds, supported checks, and fallback policies with those cases.

### Phase 10 — Add context-aware command look-ahead and quick selection

**Depends on:** Phase 2 typed protocol, Phase 7 panel selection/command UI, and Phase 9 clearance assessment and pilot responses. Initial parser completion can be developed earlier; traffic-sensitive choices require the corresponding modeled data and rules.

Strategy:

Use a shared command catalog and a two-stage backend service: deterministic eligibility first, contextual ranking second. Start ranking with explicit weighted features; introduce learned probabilities only after representative evaluation data exists. The client performs immediate prefix filtering and keyboard navigation over current candidates while the backend remains authoritative for validity and submission. This avoids a generative model in the typing loop and prevents a high ranking from bypassing a domain constraint.

Work:

- Define command descriptors containing an action ID, structured parameters, aliases, display phrase, parameter completion rules, required aircraft/context capabilities, eligibility result, and reason. Reuse descriptors in typed parsing, speech normalization, quick selection, and readback generation where appropriate; do not implement a second aircraft-command engine in the UI.
- Inventory suggestion families against actually implemented actions. Add the missing domain commands and state transitions needed for hold-position, line-up-and-wait, takeoff, and traffic-related waiting before exposing executable suggestions for them. Model runway assignment/entry, holding-point location, runway occupancy, departure clearance, and relevant approach traffic explicitly. A phrase displayed in the UI must correspond to supported behavior.
- Resolve selection or a unique typed callsign to a stable aircraft ID. Show candidate callsigns while the prefix is ambiguous, without choosing the first match. Explicitly changing the callsign changes the draft target; do not silently retarget a partially composed instruction when another panel changes selection.
- Generate initial action choices from flight phase, active clearance, pending pilot requests, aircraft capability, assigned runway, route context, runway status, and modeled traffic. At subsequent cursor/token positions complete action names, runway identifiers, waypoints, headings, speeds, and levels using the same command grammar and canonical units.
- Separate executable, incomplete, and unavailable candidates. Hide irrelevant actions; show useful blocked actions with a concise reason such as runway occupied, unresolved target, missing clearance, or unavailable traffic assessment. Enforce hard constraints before ranking; a score cannot turn a blocked command into an executable one.
- Rank eligible candidates using transparent features: typed-prefix match, flight phase, outstanding pilot request, next expected clearance step, assigned runway/route, and relevant traffic. Use stable tie-breaking and preserve the focused item by action/parameter identity as updates arrive. Treat initial scores as relevance scores, not calibrated safety or probability percentages.
- Support the holding-point example through distinct structured actions: line up and wait on the assigned runway, takeoff clearance with any required entry sequence, maintain position, and hold-position with a modeled traffic reason. Rank waiting above runway entry/departure when applicable occupancy/conflict rules block them. Display a short-final reason only when an identified traffic aircraft and defined runway/time-or-distance rule support it.
- Use a defined simulator phrase set for labels, independently of user-entered examples. Keep runway entry, takeoff authorization, and informational traffic messages semantically distinct; any combined quick action must expand to a defined ordered command with consistent validation and partial-failure handling. A reason such as waiting for traffic must not silently authorize a later automatic takeoff or runway entry.
- Return candidates with aircraft ID, simulation generation, aircraft/clearance revision, relevant context revision, and a compact explanation. Refresh when relevant state changes, coalesce requests during typing, and discard out-of-order responses. Do not send the entire world state for every keystroke or broadcast one operator's unfinished draft to all panels.
- Present a compact accessible suggestion list beside the command input, with mouse selection and keyboard navigation. Tab or a click fills the draft; a separate explicit submit action sends it. Enter with an open list accepts the highlighted completion first; require the next submit action to issue it. Escape dismisses suggestions without losing the draft. Required parameters must be resolved before submission.
- Revalidate the complete command against current authoritative state at submission, including traffic/runway changes after the suggestion was generated. On conflict or stale context, retain the draft and explain the changed condition; require renewed submission after review. Accepted commands use the existing deduplication, pilot challenge, and radio readback paths.
- Keep free typing and the full valid action set available; assistance must not trap ATC in the highest-ranked choices or prevent an unusual permissible command. Indicate when an action requires a pilot confirmation challenge without replacing that workflow with a suggestion click.
- Cache only bounded candidate data keyed to relevant context revisions and subscriptions. Establish a measured responsiveness target: local filtering within a frame and authoritative suggestions within 150 ms at p95 on the reference local setup. Record scene size and browser; investigate latency before adding infrastructure.
- If later introducing learned ranking, collect only explicitly enabled, bounded decision records and evaluate top-k relevance and incorrect suggestions on held-out scenarios. Keep deterministic eligibility and live validation unchanged. No trained model, probability claims, or behavioral telemetry pipeline is required initially.

Primary locations: shared command descriptors, backend command-assessment/candidate service, authoritative runway/traffic state and domain transitions, Socket.IO request/results, and reusable browser command composer in radar, strips, and radio panels.

Acceptance:

- Selecting an aircraft or resolving its callsign opens relevant choices; typing progressively narrows actions and parameters without applying commands.
- A holding-point aircraft assigned runway 05 receives the appropriate modeled line-up, takeoff, and waiting choices. When conflicting short-final traffic appears, blocked actions cannot be submitted and the waiting reason identifies the actual relevant context.
- A runway becoming occupied between suggestion generation and submission causes a visible rejection/review state rather than application of stale advice. Ambiguous callsigns, reset/replacement, and out-of-order responses never target the wrong aircraft.
- Equivalent commands from free text, quick selection, and voice produce identical domain outcomes, pilot objections, and readbacks. Selecting a reason or informational message does not implicitly grant a clearance.
- Keyboard-only and mouse flows work in docked and detached panels; live ranking updates do not move focus to a different action or overwrite the operator's draft.
- Deterministic scenario tests cover holding point, runway occupancy, short-final traffic, valid takeoff, airborne vectors, STAR continuation, pilot requests, unsupported actions, and stale context. Measure suggestion latency and check ranking quality against explicit expected choices.

### Phase 11 — Add safety warnings, objectives, and player scoring

**Depends on:** Phase 9 pilot command assessment, Phase 10 modeled runway/traffic context, deterministic simulation time, and shared event/snapshot contracts.

Work:

- Define a versioned scenario rule set for aircraft performance limits, supported separation checks, runway occupancy/conflicts, prohibited clearances, objectives, schedules, and scoring weights. Specify which data each check needs and expose unavailable checks. These are explicit simulation rules, not an assertion of complete real-world safety coverage.
- Reuse the same command assessment in free text, voice, and quick selection. A submitted instruction classified as unsafe/harmful generates a structured warning even if the pilot refuses it and prevents the hazardous maneuver. Hard prohibited instructions remain refused after repeated confirmation; merely unusual but permissible instructions follow the separate challenge workflow.
- Distinguish preview feedback from committed behavior. Typing, highlighting a blocked suggestion, canceling a draft, or correcting a speech transcript does not incur a penalty. Score an attributable submitted unsafe instruction, or a defined operational incident/omission, rather than ordinary syntax mistakes or unavailable provider/network services.
- Monitor evolving aircraft/runway state on simulation ticks as well as at command submission. Detect supported separation violations, runway conflicts, and relevant missed-instruction deadlines, including hazards that develop after an initially valid instruction. Keep predicted conflict warnings distinct from actual violations, with their own severity and scoring policy.
- Emit warning incidents with stable IDs, rule ID/version, severity, simulation time, affected aircraft/runway IDs, responsible command/player where known, measured evidence, reason, resolution status, and configured score effect. Visible warnings belong to the shared simulation and must reach radar, strips, communications, and a warnings/score panel; optional radio objections use the speech event path.
- Correlate repeated detections into one continuing incident with updates and resolution rather than one penalty per tick or per aircraft in a pair. Use pair/runway and rule identity plus incident lifecycle. Define bounded escalation and repeat-offense policies explicitly; a deliberately repeated new unsafe submission may be a new offense, while retries of the same command ID are not.
- Define causal scoring rules when a refused unsafe instruction and a later actual incident relate to the same situation. Group them under one incident with an explicit escalation/maximum penalty policy rather than accidentally stacking unrelated deductions. Distinguish player-caused behavior from scenario-injected hazards or unavailable data.
- Introduce explicit scenario objectives with stable IDs and lifecycle states, such as safe departure within a scheduled window, safe landing within a scheduled window, or maintained separation over a defined interval/scenario. Use simulation time, not browser time. Define takeoff/landing completion from modeled phase/state transitions rather than command acceptance, proximity alone, or readback playback.
- Award on-time completion only when the corresponding operation meets defined safety criteria. Define goal prerequisites, deadline tolerance, failure/recovery, and one-time completion. Score separation over a completed eligible interval or goal, not every safe tick; prevent aircraft reset/spawn or repeated clearance changes from farming points.
- Keep safety and schedule objectives separate in feedback so an operator can understand a safe delay. Do not reward a dangerous operation simply because it is on time; define whether externally forced safe delays are excluded from schedule penalties. Numerical weights and timing tolerances remain scenario configuration to settle before enabling scoring.
- Maintain a server-owned score ledger derived from deduplicated domain events, recording event/objective ID, player/run ID, rule version, signed point delta, reason, and running total. Browser windows show the same total and cannot award points. Preserve command-source attribution across panels/windows; default to one human player per simulation run, with independent player accounts deferred.
- Use bounded in-memory incident/history storage initially. Include score totals, active warnings, and completed objectives in reconnect snapshots. Reset/replacing a scenario creates a new run and starts a new ledger; panel movement, browser refresh, reconnect, or audio ownership transfer never resets or re-awards scores. Durable score history/export is a separate extension.
- Present active warnings with severity and explanation, link each to the affected aircraft, and show positive/negative score entries and objective progress. Acknowledging a warning only clears its attention indicator; it neither resolves the hazard nor removes its score effect. Avoid duplicate audible alarms across workspace windows using the established audio owner.

Primary locations: domain command assessment, simulation tick/traffic rules, scenario objectives and schedule configuration, warning/score event contracts, in-memory ledger, snapshot generation, and warnings/score panel plus radar/strip indicators.

Acceptance:

- A submitted unsafe instruction produces a visible warning, a configured penalty, and the expected pilot refusal even when no hazardous maneuver occurs. The same action has the same outcome through text, voice, and suggestions.
- A modeled violation developing over time raises a continuing incident with evidence and resolution; repeated ticks, two aircraft in the same pair, multiple windows, retries, and reconnects do not multiply its penalty.
- An unusual but valid vector, a canceled suggestion, a corrected transcript, or a provider failure incurs no unsafe-command penalty. Scenario-caused incidents follow the explicit attribution policy.
- Safe on-time takeoff/landing awards the configured reward once at physical completion; merely issuing clearance does not. Unsafe completion does not earn a punctuality reward. Separation rewards use a defined completed interval and cannot be farmed every tick.
- Pausing or changing simulation speed preserves scheduled goal semantics. Reset/replacement begins a new run; panel/window lifecycle changes preserve the current ledger and completed goals.
- Deterministic tests cover warning/refusal, accepted-then-developing conflict, continuous and repeated incidents, related command/incident escalation, safe delays, goal success/failure, deadline boundaries, score deduplication, and identical totals across clients. Rule weights, limits, and unavailable checks are visible in scenario documentation.

### Phase 12 — Add ETA/ETD schedules, upcoming strips, and coordination delays

**Depends on:** Phase 3 simulation clock, Phase 5 scenario data, Phase 7 strips, Phase 9 pilot requests, and Phase 11 objective/score attribution. Define the schedule schema alongside scenario/objective work before completing schedule-dependent scoring.

Work:

- Add stable flight/schedule IDs and optional ETA/ETD to scenario flight records. Store scheduled flights independently of active `Plane` actors so upcoming traffic can appear without prematurely entering simulation or accepting active-control commands. Preserve flight identity when a scheduled record becomes an active aircraft.
- Make milestone meaning explicit: initially use ETA for expected touchdown at the destination and ETD for expected takeoff at the departure runway, consistent with landing/takeoff objectives. Store expected frequency-contact, control-area entry, departure readiness, and actual control-acceptance times separately. Allow scenarios to specify a different ETA/ETD reference milestone explicitly; do not conflate touchdown with sector entry or takeoff with gate departure.
- Separate the original schedule/baseline from current estimated times and actual arrival/departure times. Expose ETA/ETD as the current estimates, retain the initial target and any authorized baseline amendments with reasons, and score against the scenario's baseline policy. Recalculating a late ETA must not erase accrued delay or rewrite prior score events.
- Use a scenario clock epoch plus elapsed simulation time for schedule timestamps and display a consistent labeled time basis across windows. Handle midnight/date rollover. Pause, double speed, catch-up, and resumed windows must not independently shift deadlines or trigger duplicate events.
- Define a configurable upcoming-strip horizon and separate contact/readiness lead times. An arrival becomes visible before expected contact; a departure appears before readiness/ETD. Show callsign, origin/destination, assigned runway/procedure where known, ETA/ETD with the reference milestone, baseline target, contact/readiness countdown, and scheduled/contacting/awaiting acceptance/controlled/completed status. Clearly distinguish upcoming strips from controllable active aircraft.
- Drive contact from explicit scheduled contact time or a scenario-defined lead time relative to ETA/ETD, gated by physical readiness/entry conditions. ETA alone must not teleport an arrival into the sector or ETD start a takeoff. Define spawn/entry position, initial clearance, and performance-consistent trajectory or departure ground state before activation.
- At the due milestone, activate the aircraft once and emit an initial radio call requesting the appropriate arrival/departure instructions. Track being on frequency separately from accepted ATC control. If ATC does not respond, use Phase 9 bounded reminders, existing clearance, and documented contingency behavior. Textual calls still occur when TTS is disabled.
- Maintain actual milestone times from simulation transitions: contact, readiness, accepted control, runway entry, takeoff, sector entry as applicable, and touchdown. Predict updated ETA from the supported remaining route/performance model; provide an unavailable estimate rather than fabricate precision. Define ETD updates from departure readiness, queue, and supported runway timing; initially scenario-provided estimates are acceptable where prediction is not implemented.
- Calculate total operation delay as the positive difference between actual completion and the baseline milestone, with separate early/on-time/late display and configured tolerance. Before completion, show estimated delay as provisional. Record ATC-attributable delay separately from total delay and from non-ATC or unknown portions.
- Attribute ATC delay using explicit evidence intervals: unanswered calls beyond a configured response allowance, missed feasible clearance/coordination opportunities, or avoidable vector/holding extensions under defined rules. Exclude scenario-injected lateness, aircraft unreadiness, and required safe sequencing where modeled policy supports the distinction. An unexplained late landing is not by itself proof of ATC failure.
- Avoid double-counting overlapping causes; preserve rule IDs, causal command/request IDs, timing evidence, and attribution certainty. If safe feasibility cannot be established, report the interval as unknown rather than penalize it as proven ATC delay. Link justified delay penalties to the existing incident/objective ledger and define their interaction with missed-response penalties.
- Reevaluate pending contact events and upcoming-strip ordering when estimates or explicit schedule amendments change. Never repeat completed activation/contact/reward events. A canceled flight is removed from future triggers and marked canceled; reset/scenario replacement clears the old run's schedules and pending calls.
- Include upcoming records, active milestones, delays, and schedule revisions in reconnect snapshots. Keep filter/sort preferences local to each strips panel; all windows derive countdowns from the shared simulation clock and reconcile to server state after reconnect.

Primary locations: scenario flight schedule model/loaders, simulation scheduler and activation, aircraft/pilot events, shared snapshot contracts, strips panel, and delay objective/score rules.

Acceptance:

- An upcoming arrival/departure appears on strips with ETA/ETD and scheduled status inside the configured horizon, before it becomes active under ATC control.
- Its contact/readiness milestone activates the correct aircraft and generates one initial call; ATC acceptance changes control status. Radio-call timing and landing/takeoff goals use their distinct milestones.
- An unanswered call generates bounded requests and supported delay evidence without an automatic takeoff, invented clearance, or premature control acceptance.
- On-time completion, ATC-caused lateness, external lateness, necessary safe delay, and unknown causes produce the documented display and scoring outcomes. Updating ETA/ETD does not hide delay against the baseline.
- Reconnect, multiple strips windows, time acceleration, pause, midnight rollover, canceled flights, schedule amendments, and skipped-over trigger times do not duplicate aircraft, calls, penalties, or rewards.
- Deterministic tests verify strip visibility boundaries, contact lead times, physically valid activation, actual milestones, overlapping attribution intervals, and consistency between strip delay values and the score ledger.

### Phase 13 — Finish repository clarity and documentation

**Depends on:** Phases 1–12.

Work:

- Review unused screen, API, SQLite, and old-FSM scaffolding. Remove only code proven unused; document retained extension points and legacy entry points.
- Clearly mark the root browser application as legacy. Preserve its assets and execution path unless retirement is separately requested.
- Update README startup/build instructions, the active command list, configuration guidance, and architecture documentation.

Acceptance:

- Architecture documentation describes the implemented PixiJS lifecycle, display-state boundary, and render/update cadence, including whether visual interpolation was implemented.
- Active and legacy browser entry points and dependency ownership are clearly documented.
- Documentation explains panel arrangement, detachment, layout restoration, browser popup behavior, and recovery after window closure or connection loss.
- Documentation explains optional speech activation, supported phrases, transcript confirmation, provider capabilities, audio-window ownership, permissions, and keyboard fallback.
- Documentation defines flight plan versus active clearance, pilot request timing, supported safety/logic checks, clearance-limit contingencies, and the ATC challenge/confirmation workflow.
- Documentation explains command look-ahead, candidate availability/reasons, completion versus submission, live revalidation, and the distinction between relevance ranking and calibrated probabilities.
- Documentation defines supported warning rules, pilot refusal behavior, objective schedules, penalty/reward weights, causal attribution, incident deduplication, and score/reset semantics.
- Documentation defines ETA/ETD reference milestones, baseline versus updated estimates, upcoming-strip horizon, frequency/readiness triggers, simulation time display, and evidenced ATC delay attribution.
- A new contributor can build and launch the active implementation using the README alone.

## Validation and change management

Use focused unit tests for command decoding, protocol validation, motion, FSM transitions, serialization, and file parsing. Add integration tests for command ordering, failed-load recovery, application disposal, and socket synchronization. Use small synthetic fixtures for edge cases plus a smoke check against the bundled navigation data.

After the Phase 1 migration, use pnpm consistently for installation and scripts. Run the existing test suite, server build, browser build, and `git diff --check` for implementation milestones. Use browser verification when display behavior or synchronization changes. Inspect generated network payloads to ensure domain internals are absent. Avoid relying on placeholder assertions as proof of behavior.

Deliver each phase in small commits or review units: first establish coverage, then migrate one boundary, then remove obsolete paths. Do not maintain two independently mutable aircraft states or two live simulation engines as a long-term migration strategy. For intentional behavior fixes, record the trigger, expected result, and regression evidence separately from refactoring.

## Decisions to confirm during implementation

The plan uses the following defaults so work has a concrete direction. Confirm each before its affected behavior changes, using existing requirements and evidence where available:

| Decision | Proposed default | Needed by |
| --- | --- | --- |
| Package manager (confirmed) | pnpm for the shared backend/frontend package; migrate immediately after baseline capture | Phase 1 |
| Package layout | One package and one pnpm lockfile initially; no unrelated upgrades or workspace split during migration | Phase 1 |
| Frontend build (confirmed) | Vite after pnpm and before PixiJS; separate browser type check; retain Jest and backend compilation | Phase 1 |
| Frontend serving | Vite dev server proxies Socket.IO to Express; Express serves built HTML/assets in production | Phase 1 |
| Session ownership | One shared simulation per process; refresh only synchronizes | Phase 2 |
| Protocol compatibility | Update the bundled client/server together; preserve event names where practical | Phase 2 |
| Reset scope | Explicit full reset, including actor disposal and replacement snapshot | Phase 2 |
| Multi-action command failures | Sequential application with explicit reporting of partial success | Phase 2 |
| Scheduling gaps | Bounded simulation steps with an explicit catch-up policy | Phase 3 |
| Aircraft state representation | One authoritative state, preferably behind the existing aircraft facade | Phase 4 |
| Successful scenario replacement | Clear aircraft and reset timing after validation; failures preserve current state | Phase 5 |
| Renderer (confirmed) | PixiJS replaces CreateJS in the active TypeScript client; preserve visual and interaction behavior | Phase 6 |
| Visual interpolation | Optional after renderer parity; retain server authority and measure the result | Phase 6 |
| Transport (confirmed) | Retain Socket.IO for commands, snapshots, and view subscriptions | Phase 2 |
| Workspace (confirmed) | Dockable, resizable, rearrangeable panels with detachable windows across monitors | Phase 7 |
| Panel technology (confirmed) | PixiJS radar; HTML/CSS strips, communications, and controls | Phase 7 |
| Layout storage | Versioned local preferences; one writer per workspace; user-triggered window restoration | Phase 7 |
| Monitor placement | Manual window movement; automatic placement deferred | Phase 7 |
| Initial speech (confirmed) | Optional push-to-talk and template-based pilot readbacks behind provider-independent interfaces | Phase 8 |
| First speech adapters | Browser recognition/synthesis where supported; fake providers for testing; no cloud service required initially | Phase 8 |
| Voice command submission | Final transcript plus explicit review/confirmation; backend validation and command deduplication | Phase 8 |
| Audio ownership | One active capture/playback window per workspace; queued readbacks per channel | Phase 8 |
| Free-form pilot conversation | Deferred; no generative model in the initial command execution path | Phase 8 |
| Autonomous pilot (confirmed) | Follow cleared flight plan/procedures; request further instructions at clearance limits; accept ATC amendments at any time | Phase 9 |
| Pilot objections (confirmed) | Contextual clarification/second confirmation for questionable instructions; refuse hard modeled unsafe or impossible instructions | Phase 9 |
| Clearance-limit policy | Specify per flight phase/scenario with modeled constraints; no invented hold or approach clearance | Phase 9 |
| Request thresholds and safety envelope | Define explicit simulator parameters and supported-data limits before enabling each rule | Phase 9 |
| Command look-ahead (confirmed) | Contextual choices on aircraft selection/callsign entry, progressively narrowed during typing | Phase 10 |
| Initial candidate ranking | Deterministic eligibility plus weighted contextual relevance; learned probabilities deferred | Phase 10 |
| Quick selection | Fill a draft, then explicitly submit; live backend revalidation before execution | Phase 10 |
| Ground-command coverage | Implement runway/traffic state and missing command semantics before exposing executable options | Phase 10 |
| Safety feedback (confirmed) | Unsafe submitted instructions generate warnings and may be refused; evolving modeled hazards also raise incidents | Phase 11 |
| Player scoring (confirmed) | Negative points for defined bad behavior; positive points for safe objective completion and maintained separation | Phase 11 |
| Score policy | Scenario-defined weights, deadlines, safety prerequisites, attribution, and incident escalation; no per-tick farming | Phase 11 |
| Player/run identity | One player per simulation run initially; server-owned in-memory ledger synchronized across windows | Phase 11 |
| Flight scheduling (confirmed) | ETA/ETD, upcoming strips before active control, and schedule-driven initial radio calls | Phase 12 |
| Schedule reference milestones | Initially touchdown/takeoff; contact, readiness, and control acceptance remain separate explicit milestones | Phase 12 |
| Delay attribution (confirmed) | Calculate total delay and separately evidence ATC coordination failures for penalties | Phase 12 |
| Schedule tuning | Scenario-defined preview horizon, call lead times, response allowance, baseline amendments, and tolerances | Phase 12 |
| Legacy lifecycle | Retain and label; no removal or feature-porting by default | Phase 13 |

## Completion criteria

Safety warnings and player scoring must be integrated with pilot assessment and live simulation events. Unsafe submissions and modeled hazards produce explainable incidents; safe completed objectives produce configured rewards. Scores must remain consistent across panels/windows, resist duplicate events and repeat-goal farming, and reset only with the defined simulation-run lifecycle.

Flight schedules must expose ETA/ETD and upcoming inactive traffic on strips, trigger physically coherent activation and initial radio calls, and retain baseline/estimated/actual milestones. Delay scoring must distinguish evidenced ATC failures from external, necessary safety, and unknown causes.

The modernization is complete when the compiled application starts cleanly, all simulation mutations have defined ordering, refresh is nondestructive, messages have validated contracts, aircraft values have one authoritative owner, simulation time is controllable, scenario installation is atomic, and the documented browser flow passes against the packaged PixiJS application. Renderer parity, resource cleanup, and measured rendering performance are part of completion. The panel workspace must support arrangement, resizing, detachment, reattachment, saved layouts, and synchronized operation across browser windows through Socket.IO. Optional speech must provide replaceable recognition/synthesis adapters, reviewed push-to-talk commands, result-driven pilot readbacks, and reliable single-window audio ownership while preserving full text operation. Aircraft must follow active clearances autonomously, accept coherent ATC amendments, request missing onward instructions, and handle questionable or infeasible instructions through the defined clarification, confirmation, and refusal policy. Context-aware command look-ahead must provide relevant, explainable choices and parameter completions with explicit submission and current-state validation. Backend simulation persistence, independent multi-user sessions, free-form AI pilot conversation, and unrelated new aviation features remain separate future projects.

### Additional improve1 delivery

Implemented the staged command composer, graphical radar waypoint picking across windows,
exclusive strip traffic filters and readable aircraft labels. Pilot text readbacks now derive
from command results, with optional browser TTS behind a replaceable output interface and
one speaking window per workspace. Reconnect does not replay historical audio. This delivers
the initial speech-output slice of Phase 8; recognition, push-to-talk, aviation pronunciation
and the remaining pilot/safety/scoring phases are still pending. Scheduled arrivals now have
server-derived, unlabeled symbol/nose-line tracks for the three minutes before handoff. See
[improve1](improve1.md) for behavior and validation details.

The follow-up improve1 radio changes add server-recorded UTC timestamps, a clean message-only
history, silence for invalid commands, and a separate ATC audio option sharing the same queue
and playback owner. Partial pilot replies acknowledge applied instructions only; original
partially rejected ATC text is not spoken. The browser adapter uses separate English voices
when available, otherwise distinct pitch/rate. Pre-handoff tracks apply to arrivals only.

### Active command compatibility delivery

Implemented legacy `C FIX` / `C TO` aliases, radio control transfer (`REL`, `CH TWR`,
`CH ATC`), octal squawk assignment (`SQ`), simulation-timed IDENT (`ID`) and continuation
of the current clearance (`CAI`). Included shared snapshots/reconnect state, radar/strip
indicators, command suggestions, readbacks and command validation. Existing automatic
scheduled handoff remains unchanged. Handoff does not simulate another controller's decisions.

A subsequent published-approach increment implements `C RUNWAY` and `GA` for the audited
ROME subset; see [approach implementation](approaches.md). Landing, minima and full leg coverage
remain pending. Full release coordination, transponder allocation/conflict checks
and emergency-code behavior remain later pilot/safety work. See README's active command table.

### Published approach increment

Delivered eight executable historical ROME ILS/RNAV finals with compatible transitions,
explicit approach selection, localizer/glideslope or advisory RNAV vertical guidance,
encoded constraints, early-GA MAP bridging and published missed routes. Shared capture state,
readbacks, strip/radar indications and command suggestions are included. Atomic rejection
covers incomplete procedures and ambiguous choices. This does not complete the navigation,
landing, pilot or safety phases: touchdown, decision minima, additional leg kinds, certified
VNAV/RNP behavior and current-chart reconciliation remain outstanding. See approaches.md.

### Conversation increment

Delivered callsign-last pilot readbacks, translated ATC history/audio, provider-independent
spoken digit/callsign formatting, and backend-originated check-in/descent/higher/onward calls
with simulation-time cooldowns and shared history. These are initial deterministic pilot
request heuristics; complete aircraft performance prediction, natural-language input and
safety/refusal/scoring rules remain pending. See [conversation policy](atc-plane-conversation.md).

Follow-up conversation requirements add callsign-first unsolicited pilot messages, a shared
ten-simulation-second answer reservation with fair waiting aircraft and controlled unanswered
repeats, and stable per-aircraft voice indexes/profiles. ATC transmissions and solicited
readbacks keep priority. Voice diversity is bounded by installed browser voices; documented
pitch/rate fallbacks preserve aircraft identity when needed.
