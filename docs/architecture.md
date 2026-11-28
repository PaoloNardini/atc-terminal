# Architecture

## Purpose and implementation status

ATC Terminal simulates air traffic control in a terminal area: aircraft movement, navigation routes, airport procedures, and a radar console controlled through text instructions.

The repository contains two implementations:

- **Legacy browser simulator:** root-level `index.html` and JavaScript files such as `plane.js`, `director.js`, `graphics.js`, and `communications.js`. This uses global objects, CreateJS, and jQuery. Most of the existing README describes this implementation.
- **TypeScript client/server implementation:** `src/` contains the Node.js server and simulation core; `resources/js/` contains the browser client. This is the implementation selected by the pnpm start, development, and build scripts. It now uses Vite for browser builds. It is incomplete and does not expose every feature described in the README.

This document describes the TypeScript implementation unless explicitly stated otherwise. It reflects repository source, rather than a deployed environment or a claim of operational readiness.

## System overview

```mermaid
flowchart LR
    Browser[Browser: CreateJS radar and command form]
    HTTP[Express HTTP server]
    Socket[Socket.IO transport adapter]
    UC[Core use cases]
    Context[Shared in-memory Context]
    Plane[Plane entities and XState actors]
    Nav[Plain-text navigation adapters]
    Data[Local scenery and navigation files]
    Browser -->|HTML and assets| HTTP
    Browser <-->|Commands and updates| Socket
    Socket --> UC
    UC --> Context
    Context --> Plane
    UC --> Nav
    Nav --> Data
    Nav --> Context
    UC -->|Dispatch broadcasts| Socket
```

There is one simulation context per server process. All connected browsers interact with it. Shared state changes are sent to subscribed views; snapshots and command results can be targeted to one connection. There are no independent per-user simulations or durable simulation storage in the wired runtime. Subscription rooms are not security boundaries.

## Repository map

| Location | Responsibility |
| --- | --- |
| `src/start.ts` | Composition root, HTTP listener, socket handlers, simulation interval, shutdown handling |
| `src/core/index.ts` | Constructs and exposes use cases from injected dependencies |
| `src/core/entities/` | Mutable simulation entities, shared state, aircraft navigation and movement |
| `src/core/valueObjects/` | Coordinates, bearings, speed, and level/altitude wrappers |
| `src/core/fsm/plane/` | Active XState aircraft machine, tests, and design notes |
| `src/core/fsm/old_plane/` | Earlier state-machine implementation; not the machine imported by `Plane` |
| `src/core/usecases/` | Command handling, scenario loading, simulation ticks, message dispatch, and test-plane creation |
| `src/core/gateways/` | Interfaces for transport and navigation-data access; combined `Deps` contract |
| `src/gateways/http/` | Express server and an unmounted API-router skeleton |
| `src/gateways/screen/` | Unused placeholder server-side screen factory |
| `src/infrastructure/socket/` | Socket.IO implementation of `TransportGateway` |
| `src/infrastructure/navdata/plainTextGateway/` | Active file-backed navigation-data adapters |
| `src/infrastructure/navdata/sqlLiteGateway/` | Placeholder scenario adapter, unused by startup |
| `resources/index.html` | Active Vite HTML entry |
| `resources/static/` | Temporary CreateJS compatibility asset |
| `resources/js/` | Browser bootstrap, socket consumers, scenario/plane display adapters, and canvas graphics |
| `resources/scss/` | Stylesheet source; see the asset-build caveat below |
| `data/` | Scenery definitions, navigation cycle `1712`, airline data, and legacy audio assets |
| `dist-client/` | Vite-generated HTML, hashed browser assets, and compatibility library |
| `public/` | Ignored output left by older Webpack builds; no longer served |
| `dist/` | Compiled server output |
| Root JavaScript and `assets/` | Legacy browser implementation and its libraries |

## Runtime composition

[`src/start.ts`](../src/start.ts) exports an importable `createApplication()` factory. Only direct execution calls `main()`. Startup:

1. Creates a `Simulation` owning its mutable `Context`, virtual clock, and random source.
2. Creates the Express HTTP server and attaches Socket.IO.
3. Creates scenario, navaid, ATS-route, procedure, and airport adapters, each closing over the context.
4. Injects those adapters and the transport into `initializeUseCases()`.
5. Starts listening on the configured port; the placeholder screen factory is no longer invoked.
6. Registers handlers for `TALK`, `GEN`, and `MOUSE` socket events.
7. Starts an infrastructure scheduler pulse every 2,000 milliseconds. A coordinator serializes it with command work and snapshots.

The core follows a ports-and-adapters structure: use cases consume interfaces from `core/gateways`, while startup chooses concrete infrastructure implementations. The boundary is pragmatic rather than strict: entities depend on XState, and navigation adapters mutate shared state directly.

## State and domain model

[`Context`](../src/core/entities/Context.ts) owns `Scenario`, `Parameters`, and the active `Plane[]`. Its lookup helpers find planes by callsign prefix, waypoints by dictionary key, runways by airport/name, and routes by name.

`Scenario` groups airports, runways, waypoints, routes, procedures, initial planes, and map-center coordinates. `Parameters` holds simulation timing and display/navigation settings. The browser creates its own `Parameters` instance; it is not the same object as server parameters. Context also holds a stable simulation ID, reset generation, and monotonic revision; each plane has a stable ID independent of its callsign (generational IDs for simulation traffic and UUIDs for standalone instances).

`AtsRoute` represents ATS routes and airport procedures, including SID, STAR, approach transition, and final routes. Its ordered `Step` legs carry identifiers, coordinates, headings, distances, turn information, and speed/altitude constraints. Procedures loaded by the active adapter are appended to `scenario.atsRoutes`, so that collection also supports procedure lookup.

### Aircraft simulation and state machine

[`Plane.ts`](../src/core/entities/Plane.ts) is an identity/metadata and command facade. Numeric state is owned by its actor; pure motion and navigation guidance live in separate modules. Each plane starts an XState actor using [`fsm/plane/index.ts`](../src/core/fsm/plane/index.ts).

The machine has four parallel regions:

| Region | Role |
| --- | --- |
| Vertical | Rest, climb, and descent transitions with rate and target guards |
| Horizontal | Rest and left/right turns with heading targets |
| Speed | Rest, acceleration, and deceleration with speed targets |
| FlightPhase | Ground, taxi, hold, takeoff, SID, cruise, STAR, approach, landing, and parking progression |

The actor context is the sole owner of current/target altitude, heading, speed, turn/climb rates, position, ground flag, flight phase, and legacy status tags. `Plane` exposes read-only projections for existing wire names and explicit setters with unit-bearing names; numeric property writes and the ambiguous `setNewFL` heuristic are removed. Commands are handled at numeric region parents, so they can retarget/reverse ongoing maneuvers. Exact target capture returns each numeric region to Rest and zeroes turn/climb rates.

| State | Authoritative owner |
| --- | --- |
| Position, current/target heading, speed, altitude, rates | Aircraft actor context |
| Flight phase and taxi direction | Actor FlightPhase region/context |
| Legacy radio/status tags | Actor `legacyStatus`; not an alternate physical phase |
| Route metadata, cloned active legs/index, target, radial and hold state | One `Plane.navigation` record |
| Arrival/departure/transit classification | Derived from active procedure metadata, distinct from physical flight phase |
| Aircraft identity, model, airport and runway references | Plane metadata |
| Browser symbols/labels and local viewport | Browser display store and graphics |

[`motion.ts`](../src/core/motion.ts) integrates motion without mutating domain state: fractional values are preserved, circular turns honor direction, and speed/altitude/heading clamp at targets. It retains the previous endpoint-heading/speed geographic projection and rates (3 degrees/second, 2,000 feet/minute, 1.5 knots/second). The original ten-second fixture stays equivalent within one foot in altitude; fractional split-sample speed/altitude no longer disappear through rounding. Geographic paths still depend on integration step size during turns/acceleration; this is not a high-fidelity dynamics model.

[`navigation/guidance.ts`](../src/core/navigation/guidance.ts) chooses targets against the single navigation record. Direct-to handles zero coordinates and target crossings without teleportation. Procedures replace active legs instead of appending; IF/TF/DF use waypoint capture, CF uses basic course interception/alignment, CA/VA use altitude capture, and VM/HM await further instructions. Unknown legs or missing required geometry are rejected before replacing the active route. Basic geometric radial tracking and the four-point holding path are supported and can be superseded. Completed routes/direct-to/inbound radials maintain current heading, without inventing a new hold or approach. Full RNAV leg/constraint support, operational holding entries, pilot requests, and safety/clearance policies remain later work.

[`Simulation`](../src/core/Simulation.ts) owns active state and exposes `createPlane`, structured `applyCommand`, `tick(elapsedSeconds)`, `snapshot`, pause/rate control, `reset`, and `dispose`. It depends on neither environment configuration, HTTP/Socket.IO, nor navigation-file access. Test aircraft creation and the legacy random delays use an injected random source. A fixed initial simulation ID and `seededRandom` allow repeatable snapshots, including aircraft IDs; reset changes their generation and cancels pending timers.

[`SimulationClock`](../src/core/SimulationClock.ts) is a virtual millisecond clock shared by simulation-owned XState actors and legacy status callbacks. Timer ordering is deadline then insertion order, and chained timers start at their simulated callback time. Standalone `new Plane()` retains a host-clock default for legacy callers; the active runtime creates planes through `Simulation` with its virtual clock.

`TimerTick` is an application adapter: it calls the simulation and publishes plain aircraft updates plus a compact `TIME` event. It no longer reads wall time or performs motion itself. `Dispatch` remains outside the simulation object and translates application changes into transport payloads. The existing context-based navigation adapters still mutate scenario state inside the coordinator; their pure loading/installation boundary remains Phase 5 work.

The infrastructure [`Scheduler`](../src/infrastructure/timing/Scheduler.ts) samples `performance.now()` or an injected monotonic source. It coalesces pending pulses, calculates elapsed time when queued work executes, and discards old-generation pulses after reset. Before applying a command, it settles elapsed time under the previous settings; reset/rate/pause operations then rebase sampling. [`Coordinator`](../src/application/Coordinator.ts) keeps later work usable after a rejected operation.

Timing policy:

- Pause stops motion, virtual timers, and simulation elapsed time. Paused wall time is not replayed on resume.
- Rate 1/2 scales elapsed durations rather than absolute timestamps; toggling rate cannot cause epoch-sized jumps.
- Each sample accepts at most ten real seconds of catch-up; excess real seconds accumulate as observable discarded time. At rate 2 this budget permits twenty simulation seconds.
- Movement steps are at most two simulation seconds and split at the next timer deadline. Guidance evaluates each movement segment; leg completion gates advancement, so additional samples or command-time settlements cannot skip unreached fixes.
- Fractional numeric motion is retained across split intervals. The FlightPhase transition policy and existing delayed transitions are unchanged; complete operational phase/clearance behavior remains Phase 9 work.

**Canonical units:** current/target altitude is feet; heading is degrees in [0,360); speed is knots; climb rate is feet/minute; turn rate is degrees/second; elapsed time is seconds. Navigation distances are nautical miles (1 NM = 1,852 meters). Only the radio parser converts flight-level input by a factor of 100. Internal altitude setters use feet explicitly, with no magnitude inference. [`plane.md`](../src/core/fsm/plane/plane.md) documents the active model and remaining limitations.

## Commands and real-time protocol

The browser bootstrap in [`resources/js/main.ts`](../resources/js/main.ts) creates a canvas and socket wrapper and binds the bottom command form. The socket wrapper subscribes on every connection and applies complete initial/reconnect snapshots without resetting the simulation.

The runtime schemas and plain-data types live in [`src/shared/protocol.ts`](../src/shared/protocol.ts), using the existing io-ts dependency. [`snapshots.ts`](../src/core/snapshots.ts) explicitly projects domain state into serializable aircraft, scenario, runway, waypoint, and route data. Actors, methods, configuration, and navigation implementation internals are excluded. Plane snapshots add plain phase/ground and guidance mode/index/completion/issue metadata; legacy numeric wire names remain unchanged. Optional non-finite legacy procedure numbers are omitted instead of becoming JSON nulls.

| Event | Input or output behavior |
| --- | --- |
| `GEN` input | Typed `SYNC` with client/panel identity and `scenario`/`planes` subscriptions, or explicit `RESET` with a request ID. Legacy `INIT`/`SYNC` strings synchronize; `RESET` resets. |
| `GEN` output | Full `SNAPSHOT` with simulation ID, generation, revision, selected subscriptions, scenario, and aircraft. Reset broadcasts a replacement snapshot respecting each connection's subscriptions. |
| `TALK` input | `{ requestId, text }` or a legacy command string, bounded to 512 characters |
| `MOUSE` input | Validated finite canvas click coordinates; no simulation mouse action is implemented |
| `SCENARIO` output | Typed scenario replacement and state header |
| `PLANES` output | Typed `ADD_PLANE` or `UPDATE_PLANE` with a stable aircraft ID and state header |
| `TIME` output | Compact shared elapsed time, rate, pause state, and discarded catch-up time, with simulation identity and revision |
| Command result | Socket.IO acknowledgment to the sender, or requester-only `RESULT` if no acknowledgment callback was supplied |

Commands return `success`, `partial`, or `error`, a message, and the ordered actions already applied. Results describe application of instructions, not completion of a physical maneuver. Unknown/malformed commands, parameter ranges, missing references, and ambiguous callsign prefixes are rejected. Multiple actions apply sequentially; later failure preserves and reports earlier applied instructions. The browser displays the outcome and retains unsuccessful drafts for review. It blocks disconnected/unsynchronized submission, clears the send buffer on disconnect, and does not automatically retry commands whose acknowledgment is lost.

Simulation commands use the configured prefix, default `!`:

- `!LS` / `!LOADSCENARIO`: await loading the hard-coded `ROME` scenario and broadcast its data.
- `!P+` / `!ADDPLANE`: create a randomized test plane and broadcast its display data.
- `!PAUSE` / `!RESUME` and `!X1` / `!X2`: control the shared simulation clock and publish timing state.
- `!RESET`: stop aircraft actors, clear aircraft/scenario, replace parameters and timing, increment the reset generation, and synchronize all views.

Pure [`parseRadio`](../src/core/commands.ts) converts text into validated domain actions before application, while the application layer resolves aircraft and returns partial results. Aircraft action aliases remain heading (`H`, `HDG`, `L`, `LEFT`, `R`, `RIGHT`), speed (`S`, `SPD`), flight level (`F`, `FL`), direct-to (`TO`), procedure (`PROC`), radial interception (`RAD`), and holding (`HOLD`). Basic syntax bounds are heading/radial 0–360, speed 0–999 knots, and flight level 0–999 (converted to feet). These bounds do not implement aircraft-performance or traffic safety policy; those checks belong to later plan phases. The README's larger legacy command list is not the active parser contract.

Socket.IO rooms group `scenario` and `planes` subscriptions for the one shared simulation; client/panel IDs are metadata, not authentication. New connections receive a complete snapshot. The application coordinator serializes command work, ticks, and snapshot reads, preventing snapshots during a partially assembled load and allowing later requests to continue after failure.

The browser-owned [`DisplayState`](../src/shared/display-state.ts) accepts validated messages, indexes planes by ID, rejects stale incremental updates, and replaces full snapshots. Canvas replacement clears old graphics before recreating the current scene, preserving local viewport transforms and preventing duplicate planes/runways/waypoints on repeated synchronization.

## Navigation-data loading

[`LoadScenario`](../src/core/usecases/LoadScenario.ts) orchestrates:

1. Read the `ROME` entry from `data/scenery.txt` and establish geographic bounds and map center.
2. Load airport/runway details from `data/1712/Airports.txt`.
3. Load bounded waypoints from `Waypoints.txt` and navaids from `Navaids.txt`.
4. Load ATS routes from `ATS.txt`.
5. Load each airport's procedures from `data/1712/PROC/<ICAO>.txt`.
6. Broadcast the assembled scenario.

A failed load restores the prior scenario and geographic parameters; pure adapter loading and full validation remain future work. These adapters return promises but read files synchronously with `fs.readFileSync()`. Loading therefore blocks the Node.js event loop while files are read and parsed. Several adapters mutate `context.scenario` or parameters as well as returning values, making load order significant. Paths are resolved relative to adapter modules and expect the repository's `data/` tree alongside the source/build layout.

The active path has no external database dependency. The SQLite-named adapter is a stub returning the existing scenario, and startup never selects it. Airline and standalone procedure/ATS-loading use cases are placeholders; actual procedure and ATS loading happens through adapters inside `LoadScenario`.

## Browser rendering

[`Canvas`](../resources/js/graphic/canvas.ts) owns a CreateJS stage, a map container, local display parameters, and aircraft graphic references. Scenario messages set the map center and create runway and waypoint graphics. Plane additions create `PlaneGraphic` objects; updates replace their plain display data by stable aircraft ID.

The CreateJS ticker runs at one frame per second and redraws plane symbols, labels, and tails. The browser's `PlaneGraphic` does not run the server's `planeMove()` calculation; it projects received positions using the shared geographic helpers. Panning and wheel zoom modify the local map container. Clicks are also forwarded over Socket.IO.

The HTML shell contains additional strip and console canvases, but the active canvas initialization leaves their stages commented out. The bottom form is wired for commands; the separate `talk` input is not wired by `main.ts`. The unused server-side `createNewScreen()` remains a status stub. The active HTML entry is `resources/index.html`.

## HTTP and configuration

[`src/gateways/http/index.ts`](../src/gateways/http/index.ts) exposes:

- Static files from `dist-client/`, resolved relative to the HTTP module so source and compiled server paths select the same output.
- `/`: the Vite-generated `dist-client/index.html`.
- `/healthcheck`: returns `OK`, or HTTP 500 after shutdown begins.

The former `/main.js` manifest reader and unfinished `/home` handler have been removed. Missing asset URLs return 404. During development Vite serves the page on port 5173 and proxies `/socket.io` (polling and WebSocket) and `/healthcheck` to Express.

The `/api/v1` router is not mounted; its `/version` definition is inactive. No authentication or authorization middleware is installed in the active HTTP/socket setup.

[`src/config/index.ts`](../src/config/index.ts) validates environment variables with envalid. `PORT` defaults to 8080; `APP_ENV` is required and accepts `production`, `staging`, `dev`, or `qa`. Other settings include audio/test flags, departure/arrival flags, strip labels, and the general-command prefix. Declared settings are not evidence that the corresponding feature is implemented. Root `config.js` belongs to the legacy application.

Configuration loads `.env` through dotenv and derives production shutdown policy from `APP_ENV`. The HTTP/socket factories no longer accept unused production flags. `createApplication()` exposes `listen()` and idempotent `close()`; closing marks shutdown, clears the simulation interval, stops active aircraft actors, and closes Socket.IO and its underlying HTTP server. Direct execution installs SIGTERM/SIGINT handlers with a bounded forced-exit fallback. The executable binds all interfaces; tests use loopback and ephemeral ports.

## Build and verification

The repository uses pnpm 10.11.0 with a single `pnpm-lock.yaml`, imported from the former npm lockfile. `.nvmrc` selects Node.js 22.22.0. Dependency builds are explicitly limited to esbuild and retained SQLite support; unrelated dependencies were not broadly upgraded.

| Command | Actual role |
| --- | --- |
| `pnpm install --frozen-lockfile` | Reproduces the pinned dependency graph |
| `pnpm dev` | Runs nodemon/ts-node for the backend and Vite for the browser |
| `pnpm dev:server` / `pnpm dev:client` | Runs either development process independently |
| `pnpm typecheck:client` | Checks browser TypeScript without emitting files |
| `pnpm build:server` | Compiles server TypeScript into `dist/` |
| `pnpm build:assets` | Builds frontend HTML and assets into `dist-client/` using Vite |
| `pnpm test` | Runs Jest with ts-jest in a Node environment |
| `pnpm build` | Cleans both outputs, checks browser types, builds both outputs in parallel, then tests |
| `pnpm start` | Runs `dist/start.js` with configuration from environment/dotenv |

The server uses its existing CommonJS compiler configuration. `tsconfig-browser.json` uses ES modules and bundler resolution; Vite transpilation and TypeScript checking are separate steps. Socket.IO's browser client is imported as a declared dependency. Narrowed browser imports avoid pulling live aircraft actors and Node.js debug polyfills into the rendering bundle. CreateJS remains a classic script from `resources/static/` until the planned PixiJS phase. Its ticker, DOM listeners, and socket connection have explicit disposal hooks for reload/unmount.

The stylesheet is imported by the frontend entry, although its current source contains no rules; visible console CSS remains inline in the HTML. Backend watching is limited to server sources, so frontend edits do not restart the simulation process. Vite HMR uses its own WebSocket independently of application Socket.IO.

Pure simulation tests cover seeded replay, clock scaling/pause, timed FSM transitions, legacy callbacks, catch-up bounds, reset/disposal, and timer ordering without HTTP, navigation files, or real sleeps. Scheduler tests cover queue failures, pulse coalescing, and reset generations. Aircraft regressions additionally cover retargeting, exact capture and modes, forced/circular turns, short-sample fractions, direct-to crossings, basic procedure/radial/holding guidance, route replacement, and rejection without losing the current clearance. Other tests cover value objects, geographic helpers, aircraft movement/heading capture, initial procedure-leg selection, FSM guards/transitions, command validation and partial results, plain serialization, stale display messages, bundled ROME loading and failure rollback, two-client synchronization/reset/subscriptions, production assets and 404s, both socket transports, and application shutdown. The old FSM test remains a placeholder. These checks do not prove complete route navigation, independent simulation sessions, or operational readiness.

## Architectural constraints

The current architecture is suitable for understanding a single shared simulation prototype. Its material constraints are:

- The protocol intentionally replaces old entity payloads. The bundled browser and backend must be updated together. `INIT` now synchronizes; only explicit reset clears shared state.
- State is lost on restart, and file loading blocks simulation ticks.
- The supported guidance subset does not cover all bundled RNAV leg types or a complete altitude/speed-constraint engine. Unsupported procedures are rejected, and operational phase/safety behavior remains future work.
- Acknowledgment timeout means the outcome is unknown; automatic replay/deduplication of aircraft commands is not implemented. Review the synchronized state before retrying.
- Placeholder APIs, adapters, UI elements, and use cases coexist with implemented paths. In particular, `initializeUseCases()` imports `LoadProcedures` for the `loadAtsRoutes` registration; the separate `LoadAtsRoutes.ts` is not what that registration constructs.
- Build output and lifecycle checks now cover the Phase 1 migration. Deployment image scripts still reference an absent `docker/Prod.dockerfile`; no deployment pipeline has been created or activated.

For changes, follow the active chain from `src/start.ts` through use cases and adapters, then inspect the matching browser consumer. Root-level legacy code and the FSM design notes provide historical context, but do not by themselves establish active behavior.
