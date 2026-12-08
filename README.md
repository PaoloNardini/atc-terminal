# atc-terminal

ATC Terminal Area Simulator - Air Traffic Control Radar e RNAV realistic simulation

This is a radar console simulation for ATC (air traffic control) of a TMA (terminal area)

This is not a game, but a real simulation of what an air traffic controller is required to manage every day, handling arrivals and departures in more than one airport in the same area.

The bundled historical navigation database has broad geographic coverage. Active guidance currently supports the procedure subset listed below; complete RNAV execution remains planned.

The operator is required to interact with planes sending commands and instructions based on the real radio communications and phraseology.

Optional browser speech playback is available for pilot messages and ATC instructions. Keyboard commands remain the input; speech recognition is still planned.

The active TypeScript application runs the authoritative simulation on Node.js and displays the radar in each browser. The root JavaScript application remains available as a legacy implementation.

Due to screen graphic complexity a high resolution screen (at least 1920x1080 and 24") is recommended. A normal graphic card is acceptable.

The active application uses TypeScript, Node.js, Socket.IO and PixiJS. Geographic calculations use Chris Veness's functions (www.movable-type.co.uk). The retained root browser application uses CreateJS and jQuery from its own static assets.

# Project Status

The project is now in a pre-beta phase with about 60% of planned functionalities already implemented.

The current RNAV database is based on real planes database and is updated at Dec 2017.

A full-featured demo web site is now available at: **https://atc-terminal.com**

# Development and build (TypeScript application)

Use Node.js 22.22.0 (`nvm use`) and pnpm 10.11.0, pinned in `package.json`.

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
# Set APP_ENV=dev and the desired backend PORT (default 8080) in .env.
pnpm dev
```

Open http://127.0.0.1:5174. Vite serves the browser client and proxies Socket.IO
and `/healthcheck` to Express. Browser changes do not restart the backend.
`pnpm dev:server` and `pnpm dev:client` can also run in separate terminals.
The browser always connects through its own origin; use the Vite URL during development.

```sh
pnpm build
pnpm start
```

The production server serves the built frontend on the configured backend port.
The build checks frontend types, compiles the server into `dist/`, builds browser
HTML/assets into `dist-client/`, and runs Jest. Keep `data/`, both output directories,
and production runtime dependencies in the application package. Run from the project
root so dotenv can locate `.env`, or supply environment variables directly.

```sh
pnpm typecheck:client
pnpm build:server
pnpm build:assets
pnpm test --runInBand
```

The active radar uses pinned PixiJS 8.23.0 through Vite (WebGL required).
Socket.IO's browser client is also imported through Vite.
Dockview 8.10.0 manages the panel layout; workspace styles live in `resources/scss/main.scss`. Do not use generated `public/` output from the former Webpack build.

Configure `SQLITE_DB_PATH` with a DFD v1.15 SQLite navigation database (a leading `~/` is expanded server-side). The source is opened read-only. In Simulation controls, search the worldwide airport list, select exactly one airport, preview its published inventory, then choose Load selected airport. Startup has no selected airport. Alternatively use `!LS EGLL` (replace EGLL with any airport ICAO). Use `!P+` to add a test aircraft after loading. Opening, refreshing, or reconnecting a browser synchronizes the existing shared
simulation. Use Start/Reset simulation (or `!START 1` through `!START 5`) to create scheduled traffic
in the loaded scenario. `!RESET` restarts traffic at the current complexity, preserving weather. A successful scenario load also clears aircraft and resets time;
a failed load preserves the running state. `!LS ICAO` centres the simulation at that airport and loads all its published runways and procedure variants. There are no regional presets or implicit default airport; bare `!LS` returns an error.
Command results appear beside the originating form and in Communications; partial
results list instructions already applied, so review state before resubmitting. Aircraft commands
include `PLANE0 H270`, `PLANE0 S250`, and `PLANE0 F120`.
Use `!PAUSE`, `!RESUME`, and `!X1` / `!X2` / `!X3` / `!X5` (or the matching speed buttons) to control simulation time. The shared
clock/status line shows elapsed simulation seconds, rate, pause state, and discarded
catch-up seconds. Delayed aircraft transitions pause and accelerate with this clock.
Long server stalls catch up at most ten real seconds per sample; extra time is
reported as discarded instead of causing an unbounded movement jump.
Heading/speed/altitude instructions can retarget ongoing maneuvers. Vectors replace
previous lateral guidance; speed/altitude changes preserve it. Procedure guidance
uses the published leg types, including arcs, range/radial terminations, intercepts and holds. Missing required source geometry returns an error without replacing the active route. Use `CALLSIGN PROC NAME VIA VARIANT` to select a SID/STAR branch; the Controls panel lists the exact commands for all loaded variants. Synthetic traffic uses remote airports from the same database.

Schedule, METAR and Runways panels are available through the Add buttons (or Show in a new
layout's sidebar). Schedule creates rolling arrivals/departures with ETA/ETD; inactive strips
appear three simulation minutes before handoff. Select complexity 1–5 before Start/Reset.
Departures wait at holding points for `CALLSIGN TAKEOFF`; arrivals follow assigned STARs.
Synthetic weather is generated per airport on scenario load, with winds up to 25 kt.
Wind-based DEP/ARR/CLSD selection replaces scenery runway flags. Weather stays fixed until
scenario reload. See [schedule behavior and limits](docs/schedule.md).

Radar checkboxes independently show/hide navaids, procedure fixes, ATS points, other
waypoints by name (Waypoints-1: letters only; Waypoints-2: contains digits), runway strips, extended centerlines, point labels and the grid. Selections belong
to each radar panel and are included in Save Layout.

Hold the mouse button on a radar aircraft, strip or Schedule entry to preview its assigned
route on the radar; release to hide it. Right-click pins the route and waypoint panel until
the same aircraft is clicked again. Detached panels share previews within their workspace.
Route labels are larger; map labels are automatically positioned or decluttered to avoid
each other, runways, centerlines and displayed routes.

Radar Label size offers Small/Medium/Large (10/12/14 px), growing on zoom-in up to 14 px.
Aircraft selection highlights its strips and Schedule rows across workspace windows.
Typing/selecting an exact callsign opens ranked command actions: choose an action, then
its flight level, waypoint or other parameter. Options fill the draft; Send submits it.
Use Up/Down and Enter/Tab to choose, or Escape to dismiss. See [interaction details](docs/improve1.md).

Radio history translates accepted compact aircraft commands into ATC phrases (callsign first)
and pilot readbacks (callsign last); unsolicited pilot calls put the callsign first. An airborne altitude change combines its acknowledgment and leaving level in one reply, for example `Descending to FL 120, leaving now 170, PLANE123.`
Optional speech reads five-letter fixes as words, uses the phonetic alphabet for three-letter names, known navaids and numbered fixes, and reads numbers digit by digit. Displayed identifiers stay unchanged. Pilots check in at scheduled handoff and request descent, higher levels or onward routing
when needed. Unsolicited calls reserve ten simulation seconds for a reply, with fair waiting
aircraft and stable per-aircraft voices where available. Requests do not change clearances. See
[conversation behavior](docs/atc-plane-conversation.md).

The radar supports drag panning, wheel zoom anchored under the pointer, and clicking an
aircraft symbol to pre-fill its callsign. Viewport changes remain local to each radar panel.
The workspace starts in clean operating mode. Press Layout in the top bar to reveal the
Panels sidebar, tabs and arrangement controls; press it again to hide them. Save Layout
records your preference for the next simulation start or workspace reopening.

The workspace starts with Radar, Strips, Communications and Controls panels. Drag tabs to
rearrange or split groups; resize dividers, or use each panel's Move and Size controls.
Add more panel instances from the sidebar. Radar filters, radar settings and command drafts belong to each panel. Selecting a strip or radar symbol targets its stable aircraft ID.

Detach opens a separate window through a user action. Move that window to another monitor;
Attach back returns its panel to the main window. Each window has its own Socket.IO
connection and continues working when the main window closes. Allow popups for this origin.
Saved layouts never reopen windows automatically: use Reopen window or Recover here in the
sidebar. Close an unresponsive original window before recovering its locked panel.

Layout coordination requires HTTPS or localhost, Web Locks and BroadcastChannel in the same
browser profile. Local layout storage is independent of server simulation state. Different
`?workspace=NAME` layouts still control the same backend simulation. Reset workspace resets
only the layout; Reset simulation affects every connected browser.

Run `pnpm test:schedule` for schedule/weather checks or `pnpm test:workspace` after building to exercise the isolated multi-window browser smoke
test using installed Google Chrome (`CHROME_BIN` can select another Chrome executable).
See [Phase 7 validation](docs/validation/phase-7.md) for coverage and screenshots.

For the fixed renderer benchmark, open `/benchmark.html` on Vite and run
`await window.radarBenchmark.run(20)` (or `500`) in the browser console. It has no
simulation connection and is excluded from production. See [validation notes](docs/validation/phase-5-6.md).

# Active aircraft command reference

Use the full callsign, for example `AZA100 H270 S240 F120`. Compact and spaced
numeric parameters are accepted. Multiple instructions execute left to right; a failure
stops the remainder and reports the instructions already applied.

| Command after callsign                 | Behavior                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| `H270`, `HDG270`                       | Fly heading 270; replaces lateral route guidance                                       |
| `L270`, `LEFT270`, `R270`, `RIGHT270`  | Turn in the specified direction to the heading                                         |
| `S240`, `SPD240`                       | Set speed in knots                                                                     |
| `F120`, `FL120`                        | Set altitude to flight level × 100 feet: FL120 = 12,000 ft                             |
| `TO FIX`, `C FIX`                      | Fly direct to a unique known waypoint                                                  |
| `PROC NAME`                            | Follow a unique supported procedure; unsupported legs reject the change                |
| `LINEUP`                               | Line up and wait after explicit transfer acceptance and runway availability checks     |
| `LAND`                                 | Separate landing authority using the labelled simplified training profile              |
| `TAKEOFF`, `C TO`                      | Depart from the scheduled holding point on an available departure runway               |
| `HOLD FIX 180`                         | Hold over the fix with inbound radial 180 (basic guidance)                             |
| `RAD 180 TO FIX`, `RAD 180 FROM FIX`   | Intercept/follow an inbound or outbound radial                                         |
| `C RUNWAY [APP NAME] [VIA TRANSITION]` | Clear an executable published destination approach                                     |
| `GA`                                   | Fly the assigned published missed approach, retaining the final path to MAP when early |
| `REL`                                  | Accept return of radio control from tower/enroute ATC                                  |
| `CH TWR`, `CH ATC`                     | Transfer radio control to tower/enroute ATC; preserve flight guidance                  |
| `SQ 0042`                              | Assign a four-digit octal transponder code; leading zeroes are preserved               |
| `ID`                                   | Show IDENT and highlight the aircraft for 18 simulation seconds                        |
| `CAI`, `MAINTAIN`                      | Continue the current clearance; in a hold, wait another circuit before requesting onward instructions |
| `ROGER`                                | Manually acknowledge a pilot report or check-in without changing the clearance |

Scheduled handoff automatically puts an aircraft on your frequency. After `CH TWR` or
`CH ATC`, flight continues but further instructions require `REL`. This is shared control
state, not a simulation of another controller's decisions or a real radio frequency.
Administrative instructions are allowed at the holding point; flight instructions still
require takeoff first. `CAI` / `MAINTAIN` reject a completed or failed route needing new instructions.
`HOLD` assigns the category approach-speed target (A319 220 kt; B738/B787 250 kt) while inbound, entering and holding; actual speed changes smoothly, and later explicit speed instructions override the default. After `HOLD GONGA 90 FL75`, the pilot reports holding entry or reaching FL75 without requesting further instructions. It may request onward instructions only after a full holding circuit and reaching FL75. Answering `CAI` or `MAINTAIN` keeps the current hold and defers the next request until another completed circuit.
Use `TST1 ROGER` to acknowledge non-request pilot messages; it transmits `TST1, ROGER.` and produces no pilot readback. Requests still need an appropriate instruction. `TST1 MAINTAIN` transmits `TST1, Ok Maintain.`
IDENT duration pauses/scales with simulation time. Radar labels and strips show squawk,
IDENT and transferred frequency state; text/optional voice readbacks acknowledge accepted commands.

Published approach commands use the selected airport’s database inventory:
`CALLSIGN C RUNWAY APP NAME`, optionally `VIA TRANSITION`, and `CALLSIGN GA`.
`C RUNWAY` selects a unique executable approach at the destination; ambiguity requires `APP NAME`.
ILS includes geometric localizer/glideslope guidance; RNAV uses encoded constraints with an
advisory final vertical profile. Early GA retains the final lateral path to MAP before the
published missed legs. Landing is not implemented: reaching MAP automatically goes missed.
See [database scenario implementation and data mapping](docs/database_scenario.md). Run `pnpm test:database` after building for a read-only worldwide audit and isolated browser smoke test against the configured database. The legacy text gateway remains only for explicit historical test fixtures. Squawk assignment does not
yet detect duplicate codes or model emergency responses.

# Legacy browser application

The root `index.html`, JavaScript files, `assets/`, and root `config.js` belong to the
older browser simulator. They are retained independently of the Vite application.
The feature and command descriptions below primarily describe that implementation;
see [docs/architecture.md](docs/architecture.md) for active runtime boundaries and
[docs/plan.md](docs/plan.md) for modernization progress.

# Current features

Recognized commands (enter in the upper-right box labelled "enter radio message"):

- < plane > REL -> Accept plane release from TWR or ATC
- < plane > F < flight level > -> climb or descent to the indicated flight level (flight level × 100 feet). Example F 120 = 12,000 feet
- < plane > H < heading > -> set heading to magnetic coarse indicated
- < plane > L < heading > -> turn left to heading
- < plane > R < heading > -> turn right to headinf
- < plane > S < speed in knots >
- < plane > C < fix or waypoint >
- < plane > C TO (take off)
- < plane > C < rwy > -> Clear to the final approach to runway
- < plane > CH TWR -> Change radio frequency to TWR (for landing when estabilished on the runway final path)
- < plane > CH ATC -> Change radio frequency to ATC (for departures when outside control zone)
- < plane > HOLD < fix > < radial > -> Hold over a fix, radial indicates coarse of inbound leg of the holding pattern
- < plane > RAD < radial > TO/FROM < fix > -> Intercept and follow the radial to / from the indicated fix
- < plane > GA -> Go Around, abort landing and follow the missed approach standard procedure
- < plane > SQ < trasponder > -> Squack the trasponder code, i.e. insert the given 4 digits code in the plane transponder (not used if AUTOSQUACK = 1)
- < plane > ID -> Squack Ident, i.e. identify the plane on the radar screen by its callsing instead of trasponder code (not used if AUTOIDENT = 1)
- < plane > CAI -> Continue As Instructed , continue your own flight as cleared

Note: You can't interact and send instructions with a plane until you have accepted the release (REL command) from the tower or other ATC. Until a plane is released and identified only the transponder code and FL is showed on the radar.

Departures planes, follows a random selected SID route (standard instrument departure).

Arrivals planes, follows a random selected STAR route (standard approach route).

Note: planes without instructions usually holds over the last waypoint of their cleared route. You must avoid this!

# Console switches

The first line of switches control the show/hide status of the following screen elements:

- NAV -> navigation aids (vor/dme/ndb/ils markers)
- FIX -> main fixes
- WPT -> minor waypoints
- RWY -> runways
- CEN -> runways centerline extensions
- ATS -> ATS RNAV routes (cruise high level routes)
- GRD -> Lat/Lon grid

The second line of switches control the show/hide status of the labels of the corresponding switch

The third line of switches includes:

- [P] - Pause / Resume simulation
- x2 - Double speed the simulation (the upper left timer run twice faster)

You can move the screen by dragging it with the mouse, and zooming in/out with mouse wheel.

By clicking the mouse on a plane strip, or on the plane itself on the screen, the planned route will be showed until the mouse is released.

# Current limitations and known bugs

- All planes are B737-800 (same performances)
- Airlines are randomly selected among world real airlines. No country specific airlines are selected at the moment
- Departure planes hold on the last fix of their SID route if have no further instructions, even if released to ATC (with CH ATC command)
- Final descend path is very steep and usually the plane level shows zero sligthly before the runway

# Planned features

\_(not ordered by importance or implementation time)

- Parameters configuration panel
- Runway status configuration panel with wind indication
- Departures clearence must include final ATS route to intercept and follow
- Fix displaying must be filtered by importance / sid / star / ats
- Planes clearence (sid/star/ats) selected by operator
- Audio playback of pilots voices
- Airlines prefix to planes callsign
- Different plane models with different performances
- Planes collision alert
- Score board based on your performance as ATC operator
- ... more

# Licence

This software is released under the GNU GPL v3 Licence
See the file LICENCE for the whole text.

Aircraft operation is now actor-owned; see [the FSM implementation record](docs/fsm.md#14-implementation-record--3-december-2026). Background flights appear before local handoff. Select a background strip to coordinate its assignment, then accept `REL` when its handoff conditions are offered. The coordinator applies accepted amendments immediately with revision fencing. Direct/procedure radio clearances acknowledge only the issued instructions. The pilot requests onward instructions before the last cleared fix and, if unanswered, holds there internally without adding holding instructions to the ATC readback.

Database arrivals require a published airway connection and a valid local fallback hold. Departures require an executable SID and compatible runway/aircraft; a published SID-end hold and a complete remote route are not scheduling prerequisites. ATC guides departures to a release fix and transfers them with `CH ATC`; they leave the local simulation on reaching the cleared limit under the receiving controller. Missing arrival dependencies can reduce the available schedule. Runtime landing uses the labelled, user-approved simplified training profile; issue `LAND` independently of approach clearance. Approach clearance alone executes the published missed procedure at MAP. The existing motion model and physical runway occupancy do not implement aircraft-specific performance, protected holding airspace, wake rules or separation minima.

After building, `node scripts/fsm-smoke.mjs` runs the isolated multiwindow coordination check.

### Aircraft training profiles

Add aircraft offers Auto (default) or an explicit A319, B738 or B787. Auto chooses only types that can both land and take off on at least one runway at the loaded airport. Commands `!P+ A319`, `!P+ B738`, `!P+ B787` and `!P+ AUTO` use the same checks. Scheduled traffic also uses runway-compatible types.

| Type | Training category | Minimum runway | Landing target | Approach/holding target |
| --- | --- | --- | --- | --- |
| A319 Airbus A319 | light | 5,000 ft | 125 kt | 220 kt |
| B738 Boeing 737-800 | medium | 7,000 ft | 150 kt | 250 kt |
| B787 Boeing 787 | heavy | 9,000 ft | 160 kt | 250 kt |

These are simplified simulator categories and performance defaults. Runway checks also require known geometry, sufficient modeled stopping/takeoff distance, and width of 98 ft for A319/B738 or 148 ft for B787. Takeoff acceleration is 5/4/3 kt/s respectively, rotation speed 130/150/170 kt, and rollout deceleration 3.5/3/3 kt/s. Approach, LAND, LINEUP, TAKEOFF and runway-specific procedure/coordination commands reject an unsuitable runway before changing the clearance. Runway opening and occupancy checks still apply separately.
