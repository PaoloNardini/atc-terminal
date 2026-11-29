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
    Browser[Browser windows: panel workspace]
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
| `resources/benchmark.html` | Development-only fixed-scene renderer benchmark |
| `resources/js/` | Browser bootstrap, socket consumers, scenario/plane display adapters, and canvas graphics |
| `resources/js/workspace/` | Panel registry, local layout model, window coordination and Dockview shell |
| `resources/scss/` | Workspace and panel styles |
| `scripts/workspace-smoke.mjs` | Isolated multi-window Chrome regression |
| `data/` | Scenery definitions, navigation cycle `1712`, airline data, and legacy audio assets |
| `dist-client/` | Vite-generated HTML and hashed browser assets |
| `public/` | Ignored output left by older Webpack builds; no longer served |
| `dist/` | Compiled server output |
| Root JavaScript and `assets/` | Legacy browser implementation and its libraries |

## Runtime composition

[`src/start.ts`](../src/start.ts) exports an importable `createApplication()` factory. Only direct execution calls `main()`. Startup:

1. Creates a `Simulation` owning its mutable `Context`, virtual clock, and random source.
2. Creates the Express HTTP server and attaches Socket.IO.
3. Creates a file-backed scenario gateway with no live-context reference; its pure parsers assemble navigation data.
4. Injects the scenario gateway, transport, simulation, coordinator, and post-install scheduler hook into `initializeUseCases()`.
5. Starts listening on the configured port; the placeholder screen factory is no longer invoked.
6. Registers handlers for `TALK`, `GEN`, and `MOUSE` socket events.
7. Starts an infrastructure scheduler pulse every 2,000 milliseconds. A coordinator serializes it with command work and snapshots.

The core follows a ports-and-adapters structure: use cases consume interfaces from `core/gateways`, while startup chooses concrete infrastructure implementations. The boundary is pragmatic rather than strict: entities depend on XState; navigation adapters return an isolated, validated scenario.

## State and domain model

[`Context`](../src/core/entities/Context.ts) owns `Scenario`, `Parameters`, the active `Plane[]`, and the last 100 ATC/pilot radio entries. Its lookup helpers find planes by callsign prefix, waypoints by dictionary key, runways by airport/name, and routes by name.

`Scenario` groups airports, runways, waypoints, routes, procedures, initial planes, and map-center coordinates. `Parameters` holds simulation timing and display/navigation settings. The browser owns a separate `ViewParameters` with projection and zoom state, importing no server parameter/entity implementation. Context also holds a stable simulation ID, reset generation, and monotonic revision; each plane has a stable ID independent of its callsign (generational IDs for simulation traffic and UUIDs for standalone instances).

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

`TimerTick` is an application adapter: it calls the simulation and publishes plain aircraft updates plus a compact `TIME` event. It no longer reads wall time or performs motion itself. `Dispatch` remains outside the simulation object and translates application changes into transport payloads. Scenario reads/parsing happen outside the coordinator. A separate load-request queue preserves request order and joins the mutation coordinator only for validated installation and publication.

The infrastructure [`Scheduler`](../src/infrastructure/timing/Scheduler.ts) samples `performance.now()` or an injected monotonic source. It coalesces pending pulses, calculates elapsed time when queued work executes, and discards old-generation pulses after reset. Before applying a command, it settles elapsed time under the previous settings; reset/rate/pause operations then rebase sampling. [`Coordinator`](../src/application/Coordinator.ts) keeps later work usable after a rejected operation.

Timing policy:

- Pause stops motion, virtual timers, and simulation elapsed time. Paused wall time is not replayed on resume.
- Rate 1/2 scales elapsed durations rather than absolute timestamps; toggling rate cannot cause epoch-sized jumps.
- Each sample accepts at most ten real seconds of catch-up; excess real seconds accumulate as observable discarded time. At rate 2 this budget permits twenty simulation seconds.
- Movement steps are at most two simulation seconds and split at the next timer deadline. Guidance evaluates each movement segment; leg completion gates advancement, so additional samples or command-time settlements cannot skip unreached fixes.
- Fractional numeric motion is retained across split intervals. The FlightPhase transition policy and existing delayed transitions are unchanged; complete operational phase/clearance behavior remains Phase 9 work.

**Canonical units:** current/target altitude is feet; heading is degrees in [0,360); speed is knots; climb rate is feet/minute; turn rate is degrees/second; elapsed time is seconds. Navigation distances are nautical miles (1 NM = 1,852 meters). Only the radio parser converts flight-level input by a factor of 100. Internal altitude setters use feet explicitly, with no magnitude inference. [`plane.md`](../src/core/fsm/plane/plane.md) documents the active model and remaining limitations.

## Commands and real-time protocol

The browser bootstrap in [`resources/js/main.ts`](../resources/js/main.ts) creates one Socket.IO connection and display store per window, then mounts the workspace and its panel instances. The socket wrapper subscribes on every connection and applies complete initial/reconnect snapshots without resetting the simulation.

The runtime schemas and plain-data types live in [`src/shared/protocol.ts`](../src/shared/protocol.ts), using the existing io-ts dependency. [`snapshots.ts`](../src/core/snapshots.ts) explicitly projects domain state into serializable aircraft, scenario, runway, waypoint, and route data. Actors, methods, configuration, and navigation implementation internals are excluded. Plane snapshots add plain phase/ground and guidance mode/index/completion/issue metadata; legacy numeric wire names remain unchanged. The navdata parsers reject malformed numeric fields before installation; optional absent numbers remain omitted on the wire.

| Event | Input or output behavior |
| --- | --- |
| `GEN` input | Typed `SYNC` with client/panel identity and `scenario`/`planes`/`communications` subscriptions, or explicit `RESET` with a request ID. Legacy `INIT`/`SYNC` strings synchronize; `RESET` resets. |
| `GEN` output | Full `SNAPSHOT` with simulation ID, generation, revision, selected subscriptions, scenario, aircraft, and bounded command history. Reset and successful scenario installation broadcast a replacement snapshot respecting each connection's subscriptions. |
| `TALK` input | `{ requestId, text, panelId?, planeId? }` or a legacy command string, bounded to 512 characters |
| `MOUSE` input | Validated finite canvas click coordinates; no simulation mouse action is implemented |
| `SCENARIO` output | Typed scenario replacement and state header |
| `PLANES` output | Typed `ADD_PLANE` or `UPDATE_PLANE` with a stable aircraft ID and state header |
| `TIME` output | Compact shared elapsed time, rate, pause state, and discarded catch-up time, with simulation identity and revision |
| `RADIO` output | Ordered command communication with UUID, generation, simulation time, text, structured result and optional source panel/aircraft IDs |
| Command result | Socket.IO acknowledgment to the sender, or requester-only `RESULT` if no acknowledgment callback was supplied |

Commands return `success`, `partial`, or `error`, a message, and the ordered actions already applied. Results describe application of instructions, not completion of a physical maneuver. Unknown/malformed commands, parameter ranges, missing references, and ambiguous callsign prefixes are rejected. Multiple actions apply sequentially; later failure preserves and reports earlier applied instructions. The browser displays the outcome and retains unsuccessful drafts for review. It blocks disconnected/unsynchronized submission, clears the send buffer on disconnect, and does not automatically retry commands whose acknowledgment is lost.

Simulation commands use the configured prefix, default `!`:

- `!LS` / `!LOADSCENARIO`: await loading the hard-coded `ROME` scenario and broadcast its data.
- `!P+` / `!ADDPLANE`: create a randomized test plane and broadcast its display data.
- `!PAUSE` / `!RESUME` and `!X1` / `!X2`: control the shared simulation clock and publish timing state.
- `!START 1` … `!START 5` / `!RESET [1–5]`: restart scheduled traffic in the loaded scenario, preserve weather/runways, reset actors/time/history, increment generation and synchronize all views. The low-level `GEN RESET` request retains its legacy clear-only behavior.

Pure [`parseRadio`](../src/core/commands.ts) converts text into validated domain actions before application, while the application layer resolves aircraft and returns partial results. Aircraft action aliases remain heading (`H`, `HDG`, `L`, `LEFT`, `R`, `RIGHT`), speed (`S`, `SPD`), flight level (`F`, `FL`), direct-to (`TO`), procedure (`PROC`), radial interception (`RAD`), and holding (`HOLD`). Basic syntax bounds are heading/radial 0–360, speed 0–999 knots, and flight level 0–999 (converted to feet). These bounds do not implement aircraft-performance or traffic safety policy; those checks belong to later plan phases. The README's larger legacy command list is not the active parser contract.

When a command includes `planeId`, the backend requires its current aircraft identity and full callsign to match. A draft referring to an aircraft removed by reset cannot command a replacement with the same callsign. Source IDs remain metadata, not authorization. TALK outcomes are retained in bounded shared history and published through Dispatch; reset and scenario replacement clear old history. These entries are command results, not pilot readbacks.

Socket.IO rooms group `scenario`, `planes` and `communications` subscriptions for the one shared simulation; client/panel IDs are metadata, not authentication. New connections receive a complete snapshot. The application coordinator serializes command work, ticks, and snapshot reads, allowing ticks and reads against the old scenario while an isolated candidate is assembled, then installing it as one ordered change. Failed load requests do not block later requests.

The browser-owned [`DisplayState`](../src/shared/display-state.ts) accepts validated messages, indexes planes by ID, rejects stale incremental updates, and replaces full snapshots. Canvas replacement clears old graphics before recreating the current scene, preserving local viewport transforms and preventing duplicate planes/runways/waypoints on repeated synchronization.

## Navigation-data loading

[`makeScenarioGateway`](../src/infrastructure/navdata/plainTextGateway/Scenario.ts) uses asynchronous `fs/promises` reads and pure text parsers, without a simulation context:

1. Parse the selected `scenery.txt` entry, geographic bounds and map center.
2. Parse airports and reciprocal runway geometry from `1712/Airports.txt`, reconciling scenery runway-status references.
3. Parse bounded waypoints and navaids, then intersecting ATS segments, including their terminal endpoint.
4. Parse each airport's required procedure file, retaining original leg types, turn direction, feet/knots/degrees/NM and constraint fields.
5. Validate identifiers, bounds/airport membership, route/runway/fix/navaid references, numeric fields and supported constraint encodings.

Generic terminal identifiers can occur at different coordinates. Both are retained with coordinate-qualified dictionary keys and their original display label; a bare ambiguous direct-to/radial/hold identifier is rejected. Survey differences within 0.05 degrees retain the existing fix. ATS segments use start/end identifiers as their secondary route identity. Procedures appear once; named transitions remain distinct. Unsupported guidance leg types remain identifiable and retain raw source fields; parsing them does not make them executable. Range constraint endpoints retain their source ordering.

[`LoadScenario`](../src/core/usecases/LoadScenario.ts) serializes load requests in arrival order, including failure recovery. Its disk work runs outside the mutation coordinator, so the old state remains available until validation succeeds. Installation calls `Simulation.installScenario()`: validate again, stop old actors, clear aircraft, reset virtual timing/rate/pause, increment generation, install the candidate and geographic parameters, rebase wall-time sampling, then publish a full `GEN` snapshot to all subscribed views. A failed candidate changes no live state. An already accepted load is drained during shutdown; reset does not cancel a pending load. `!LS` defaults to ROME; `!LS NAME` / `!LOADSCENARIO NAME` select a configured scenery. Missing/invalid scenery fails safely (the bundled historical LONDON entry has reversed latitude bounds).

The active path has no database dependency. The unused SQLite adapter remains a stub. Standalone airline/procedure/ATS use-case placeholders and their unused gateway contracts were removed after verifying no callers; complete assembly is the scenario gateway's responsibility. Files are still expected beside the compiled output in the repository `data/` tree. Parsing is synchronous CPU work after asynchronous reads; measured duration and event-loop impact are recorded in [validation notes](validation/phase-5-6.md). No cache or worker was introduced.

## Browser rendering

[`Canvas`](../resources/js/graphic/canvas.ts) initializes a private PixiJS 8.23.0 `Application` asynchronously, with WebGL, device-pixel-ratio resolution, automatic canvas density, a resize observer and explicit disposal. The socket consumer updates validated `DisplayState`; panels subscribe to changes independently of graphics. Each radar owns its canvas element and renderer. Only protocol snapshots and browser-owned projection parameters enter rendering. No server aircraft actor/entity is reconstructed or mutated.

The map has ordered navigation, trails, symbols and label layers. Per-panel visibility
settings control navaids, procedure fixes, ATS points, other waypoints, runway strips,
extended centerlines, point labels and the optional grid. Two independent name-group
filters (Waypoints-1: alphabetic; Waypoints-2: digit-bearing) gate all non-navaid points
using their displayed labels, including procedure fixes and ATS points. A master Map toggle gates the
geographic layers; aircraft labels/vectors are independent. Point categorization follows
the existing symbol priority for overlapping flags. Visibility updates reuse existing
graphics and invalidate one frame; old saved settings receive compatible defaults. Runways retain reciprocal half-strip geometry and dashed 10 NM extensions. Waypoints retain navaid/triangle styling; stable label offsets replace random jitter. Aircraft retain their square symbol, heading-based one-minute projected line, connector, callsign/model/flight-level/speed/heading labels and baseline box/text scale. Symbols and labels zoom with the map; they do not keep a constant screen size. Labels use one per-application Courier bitmap atlas. The projected line is the existing speed/heading display, not a newly introduced history trail.

Pointer events support captured drag panning and aircraft selection; selecting a symbol highlights it locally and pre-fills the callsign. Wheel zoom is bounded to 0.2–5 and anchors the geographic point under the cursor. Resize preserves map centering using viewport deltas and updates the backing resolution. A resolution media-query watcher handles monitor DPR changes. Saved centers use world coordinates so a detached viewport retains the same view. Static navigation and labels skip hit testing. A drag does not select an aircraft. Background clicks retain the existing canvas-coordinate socket message (no server mouse action is implemented).

Snapshot updates modify existing aircraft graphics by stable ID. Full replacements destroy prior objects and their owned GraphicsContexts, then rebuild the scene while preserving pan/zoom. Disposal removes DOM/Pixi/resize listeners, cancels pending animation frames, destroys the private renderer/ticker/scene, and uninstalls its bitmap font. It leaves a clean canvas element so a later mount does not reuse a destroyed WebGL context. Rendering is scheduled on a browser animation frame when state or view changes; the private ticker is stopped. Network/simulation cadence is unchanged, with no interpolation or client flight integration.

Hidden radar panels stop rendering; inactive HTML panels rebuild from current display state when shown. `resources/benchmark.html` is a Vite development-only isolated entry using a frozen ROME scene and deterministic 20/500-aircraft layouts, excluded from the production HTML build. [Validation notes](validation/phase-5-6.md) record visual/interaction/resource checks and measured limits. CreateJS is absent from the active HTML, bundle, static directory, types and dependency graph; root legacy assets and references remain intact.

## Panel workspace and window ownership

The framework-free public `dockview` package (8.10.0) handles in-window docking, tabs,
splits and divider resizing. The application owns detached-window lifecycle rather than
relaying simulation traffic through a library popup. The registry offers radar, live strips, communications, simulation controls, Schedule, METAR and Runways. Each instance has a stable ID, title, location,
hidden flag and settings. Radar filters, strip traffic filter, selected aircraft, command drafts and radar
view settings are panel-local. Strips project current/target flight values and available
route/airport metadata, ETA/ETD and pending scheduled handoffs grouped into arrivals and departures.

[`model.ts`](../resources/js/workspace/model.ts) validates version-1 layouts with bounded
panel/settings data, an epoch and revision, and Dockview arrangements per window.
[`coordination.ts`](../resources/js/workspace/coordination.ts) stores committed layouts in
localStorage and coordinates same-origin windows over BroadcastChannel. Web Locks grant
exclusive window, panel and layout-writer leases. One writer commits layout actions;
other windows send acknowledged requests. Origin checks fence settings/visibility changes
to the owning window, and epoch checks reject edits from a superseded layout. Writer
failure permits lock-based takeover. Heartbeats inform the panel list but do not justify
stealing a live panel lock. Corrupt or obsolete saved data falls back to a usable layout.

Normal operating mode hides layout toolbars, sidebar and Dockview headers and locks drag/resize
operations. A per-window Layout toggle enables them. Save Layout creates an explicit validated
localStorage preference alongside the coordinated working layout. It is restored by a fresh
main-window startup (when no detached windows hold leases) or by a successful Start/Reset
command from the workspace. Preference restoration advances layout epoch/revision to fence
stale actions; it never opens saved popups automatically. Removed non-radar filter settings
are ignored so old preferences cannot silently hide traffic or airport information.

[`workspace.ts`](../resources/js/workspace/workspace.ts) opens a popup only after an explicit
action and waits for its initialized, synchronized connection before transferring ownership.
The source freezes and flushes its settings before moving; the destination acquires the
panel lease before mounting. Attach-back uses the same readiness handshake and can explicitly
reopen a closed main window. No opener reference is required. Popup rejection or readiness
timeout retains the source. Closed-window panels can be explicitly reopened or recovered
from the sidebar; saved popups never open automatically. An unresponsive window must release
its lock (normally by closing) before recovery can complete safely.

[`panels.ts`](../resources/js/workspace/panels.ts) owns each renderer's subscription, DOM,
keyboard controls, animation-frame work and disposal. Settings are reread after a lease is
acquired. Transfer, hide, window disposal and HMR release renderer resources. Each window
connects directly to the backend and remains functional when another window closes.
Workspace reset changes only local layout; simulation reset is an explicit shared command.

Coordination requires HTTPS or localhost, Web Locks, BroadcastChannel and shared browser
storage. Separate origins/profiles do not share layouts. Workspace names separate layouts,
not backend simulations or authorization. Monitor placement is manual; no screen-placement
permission is requested. See [Phase 7 validation](validation/phase-7.md) for browser evidence.

## Scheduled traffic and synthetic weather

[`weather.ts`](../src/core/weather.ts) generates one synthetic METAR-style report per airport
on scenario installation. The server keeps reports in Scenario and publishes them in plain
scenario snapshots. The policy selects headwind runways with at most 15 kt crosswind and
replaces scenery operation flags, including CLOSED flags, as confirmed for this feature.
Generated winds are 0–25 kt. Reports are fixed until scenario reload, explicitly marked as
simulation day 01 / 00:00Z; there is no external weather service or ATIS integration.

Operators can cycle runway use through CLSD, DEP, ARR and DEP/ARR using the Runways panel
or `!RWY ICAO RUNWAY`. The command joins the existing mutation coordinator and publishes a
replacement snapshot to all windows. Shared pure runway rules flag reciprocal operations,
tailwind and crosswind above 15 kt in red without rejecting configuration overrides. New
schedule slots use refreshed runway/procedure options; existing assignments are retained.

[`traffic.ts`](../src/core/traffic.ts) defines five slot intervals, signed timing variation,
a small synthetic remote-airport network and geographic procedure selection. Only procedures
accepted by existing guidance and matching airport/runway are eligible. Direction compatibility
uses the remote-airport bearing and route entry/exit geometry; missing operations are reported
rather than replaced by fabricated guidance.

Simulation owns a rolling-hour schedule and advances handoffs on virtual time. Pause stops
handoffs; acceleration applies to countdowns and activation. Scheduled entries have stable
IDs, planned/estimated times, separate handoff times, assignments and lifecycle status.
Inactive strips appear three minutes before handoff. Departures spawn at synthetic holding
points, remain stationary in an explicit untimed actor state and require `TAKEOFF` to begin
the simplified speed/climb model. Arrivals spawn at their STAR entry. Active aircraft retain
plain scheduling metadata for strips independently of recent schedule-row retention.

Full snapshots and ordered TIME messages carry scheduling state; the existing one-connection
per-window path distributes it without a second timer or browser-owned aircraft generation.
The three additional panels use HTML/CSS and the existing ownership/disposal mechanisms.
See [schedule.md](schedule.md) for confirmed decisions, lead times, command semantics,
screenshots and limits. Taxi/line-up behavior, complete takeoff/landing performance, automatic
active-aircraft retirement, dynamic weather, ATC delay attribution and scoring remain future work.

## Transient route preview

Aircraft snapshots optionally include plain `navigation.previewSegments` from the active
clearance, separate from route names or actor state. Geographic procedure legs form schematic
segments with explicit breaks at non-geographic legs; direct-to uses the current position and
target. Vector changes publish no stale procedure geometry. Pending schedule routes resolve
by their full procedure identity against the existing scenario snapshot.

Holding a radar symbol, strip or schedule row starts a workspace-local preview lease over a
separate BroadcastChannel. All radar instances draw an amber, non-interactive Pixi overlay
independent of geographic-layer filters. Window-level release/cancel/focus handlers end a
held preview immediately; right-click pins it until the same aircraft is selected again.
Pinned state is shared across workspace windows and cleared explicitly or on source disposal.
Held previews use a short renewable expiry.
No simulation command, layout write or simulation-state relay is involved. Renderer/window
disposal releases listeners, overlay resources and channel ownership.

Map labels are placed in screen space before each invalidated render. Route labels use a
larger fixed screen size and receive placement priority. A pure collision helper rejects
positions intersecting prior label rectangles, visible runway/centerline segments or the
preview route. The floating details column is reserved as occupied space. Normal duplicate
labels at preview waypoints are suppressed; unplaceable labels are hidden. The full route
list remains accessible in a viewport-height panel with expandable leg details. This is
bounded viewport decluttering rather than a guarantee that every dense map label can be
shown simultaneously. [Implementation notes](improve1.md) record behavior and validation.

## Label sizing, aircraft selection and command assistance

Each radar's validated local settings include a Small/Medium/Large map-label size. Rendering
uses 10/12/14 px base sizes, increases them with zoom up to 14 px, and reruns collision
placement against the measured text bounds. Save Layout retains the setting per instance.

The existing workspace UI channel also carries persistent-in-session aircraft/schedule
selection, independently of transient route preview. A new window requests current selection;
radars, keyed strips and Schedule rows highlight stable identities. No aircraft state is
mutated and command drafts in other panels are not overwritten.

The reusable browser command composer renders a native popover/listbox above communication
inputs. A pure helper ranks supported actions from synchronized aircraft phase, guidance,
route and assigned targets. Action selection leads to parameter choices, then a reviewed
command draft. Enter/Tab selects an explicitly highlighted option; choosing an option never
submits it. Free typing and normal explicit submission remain intact. The helper rechecks
identity and candidate availability before filling the input. Suggestions use deterministic
heuristics rather than calibrated probabilities, and do not replace server validation or the
planned traffic/safety assessment service. [Implementation details](improve1.md) record the
supported action set, staged workflow and validation.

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
| `pnpm test:schedule` | Runs isolated Chrome schedule, weather, runway and panel handoff checks |
| `pnpm test:workspace` | Runs an isolated backend and installed Chrome for multi-window lifecycle regression |
| `pnpm start` | Runs `dist/start.js` with configuration from environment/dotenv |

The server uses its existing CommonJS compiler configuration. `tsconfig-browser.json` uses ES modules and bundler resolution; Vite transpilation and TypeScript checking are separate steps. Socket.IO's browser client is imported as a declared dependency. Narrowed browser imports avoid pulling live aircraft actors and Node.js debug polyfills into the rendering bundle. PixiJS is imported through Vite, with asynchronous WebGL setup, frame invalidation and explicit renderer/listener/font/socket disposal.

The frontend imports workspace SCSS and Dockview CSS. Dockview is a separate vendor chunk. Backend watching is limited to server sources, so frontend edits do not restart the simulation process. Vite HMR uses its own WebSocket independently of application Socket.IO.

Pure simulation tests cover seeded replay, clock scaling/pause, timed FSM transitions, legacy callbacks, catch-up bounds, reset/disposal, and timer ordering without HTTP, navigation files, or real sleeps. Scheduler tests cover queue failures, pulse coalescing, and reset generations. Aircraft regressions additionally cover retargeting, exact capture and modes, forced/circular turns, short-sample fractions, direct-to crossings, basic procedure/radial/holding guidance, route replacement, and rejection without losing the current clearance. Other tests cover value objects, geographic helpers, aircraft movement/heading capture, initial procedure-leg selection, FSM guards/transitions, command validation and partial results, plain serialization, stale display messages, bundled ROME loading and failure rollback, two-client synchronization/reset/subscriptions, production assets and 404s, both socket transports, and application shutdown. The old FSM test remains a placeholder. These checks do not prove complete route navigation, independent simulation sessions, or operational readiness. Schedule/weather regressions additionally cover generated wind bounds, runway selection, slot density/variation, pause, rolling replenishment, one-time activation and explicit departure release.

## Architectural constraints

The current architecture is suitable for understanding a single shared simulation prototype. Its material constraints are:

- The protocol intentionally replaces old entity payloads. The bundled browser and backend must be updated together. `INIT` now synchronizes; only explicit reset clears shared state.
- Simulation state is lost on restart. Scenario file reads are asynchronous; CPU parsing still uses the server event loop.
- The supported guidance subset does not cover all bundled RNAV leg types or a complete altitude/speed-constraint engine. Unsupported procedures are rejected, and operational phase/safety behavior remains future work.
- Acknowledgment timeout means the outcome is unknown; automatic replay/deduplication of aircraft commands is not implemented. Review the synchronized state before retrying.
- Placeholder HTTP APIs and the SQLite adapter remain inactive. Full pilot behavior, speech and safety scoring remain later phases.
- Build output and lifecycle checks now cover the Phase 1 migration. Deployment image scripts still reference an absent `docker/Prod.dockerfile`; no deployment pipeline has been created or activated.

For changes, follow the active chain from `src/start.ts` through use cases and adapters, then inspect the matching browser consumer. Root-level legacy code and the FSM design notes provide historical context, but do not by themselves establish active behavior.

### Pilot radio output and pre-handoff tracks

Aircraft command application produces ordered ATC and pilot radio events; pilot replies
reference their originating ATC event and acknowledge only applied actions. Communications
always displays text. The optional `SpeechOutput` interface currently has a browser synthesis
adapter, managed once per window by `WorkspaceSpeech`. Web Locks elect one playback window
per workspace. Only new enabled ATC/pilot events enter a bounded queue; disconnect/reset cancels it and
snapshot history does not trigger playback. Recognition and push-to-talk remain future work.

Traffic snapshots include optional `pendingTracks`, calculated on the server during the
three-minute preview window. Arrivals approach their assigned STAR entry using synthetic
geometry; departures have no pre-handoff radar track. Pixi renders arrivals as non-interactive symbols
and forward nose lines without labels; they never enter the active plane registry before handoff.

Radio events include optional `recordedAt` ISO UTC simulation timestamps for history display.
Fully rejected commands create no pilot event; partial replies contain only applied actions.
`SpeechOutput.speak` accepts a pilot/ATC role. Independent role toggles share the workspace
playback lock and queue, using separate browser voices when available and distinct pitch/rate
otherwise. ATC audio excludes controls, rejected commands and partially applied original text.

### Legacy aircraft command compatibility

The active parser accepts `C FIX` / `C TO` aliases, `REL`, `CH TWR`, `CH ATC`,
`SQ dddd`, `ID` and `CAI` alongside the modern commands. `Plane.control` records
local/tower/enroute radio ownership. Scheduled handoff starts local; changing frequency
preserves guidance but the domain rejects further instructions until `REL`. This is
shared simulation state, separate from workspace/panel ownership.

Transponder assignment uses four octal digits with leading zeroes preserved. IDENT is an
18-second simulation-clock indication; repeated IDENT renews it, and disposal clears its
timers. Snapshots include control, squawk and identification state for reconnects and all
windows. Radar/strips display the state and pilot readbacks acknowledge applied commands.
`CAI` leaves route progress and motion targets intact and rejects exhausted/failed routes.
Administrative commands remain usable at scheduled holding points.

Published approach support now routes `C RUNWAY [APP NAME] [VIA TRANSITION]` and FINAL
`PROC` clearances through `navigation/approach.ts`. It validates the complete final/missed
pair before assignment, separates the encoded MAP boundary, and installs approach state on
navigation. The existing leg engine applies approach restrictions and turn directions;
ILS/advisory RNAV vertical guidance augments deterministic motion. `GA` preserves the lateral
bridge to MAP before missed legs. Captured vertical guidance yields to explicit ATC altitude
or lateral overrides. Approach catalog/capture state is serialized for suggestions, overlays,
strips and reconnects. New FSM events expose App, Final and Missed phases. No landing clearance
or touchdown is inferred; MAP triggers missed approach. See [coverage and limitations](approaches.md).

### Conversation formatting and pilot-initiated radio

`core/readback.ts` provides applied-instruction phrases; `core/phraseology.ts` produces ATC
and pilot ordering and provider-independent spoken digits/callsigns. Communications carries
readable `text`, optional `rawCommand` and `speechText`. Invalid commands have no pilot reply;
partial messages acknowledge only applied actions. The speech queue consumes `speechText`
when supplied and accepts pilot request/check-in events without command actions.

`core/pilot-radio.ts` evaluates check-in/descent/higher/onward conditions on authoritative
simulation steps. Per-plane state bounds repetition and suppresses off-frequency/paused or
obsolete conditions. It produces history events without changing clearances. `TimerTick`
broadcasts the generated events once; reconnect snapshots restore the same history. Simulation
UTC is initialized by the application and advances with the shared clock, keeping greetings
and radio timestamps deterministic in tests. See [conversation policy](atc-plane-conversation.md).

The follow-up conversation policy adds a shared authoritative ten-second reply reservation
for unsolicited pilot calls. Valid addressed instructions release the wait; invalid/other-plane
commands do not. Waiting aircraft are selected fairly before unanswered repeats. Unsolicited
messages use callsign-first wording; actual readbacks retain callsign-last. Stable voice indexes
are assigned at aircraft creation and carried on pilot radio events, selecting pinned browser
voice profiles through the provider-independent speech interface. Profiles reset by simulation
generation. See the conversation document for timing, priority and voice-availability limits.
