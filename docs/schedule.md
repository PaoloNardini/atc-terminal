Add a new panel with "Schedule" showing the expected planes to enter the control area.  The command "Start/Reset simulation" must fill the schedule with random flights departing or arriving to airports under ATC control. The scheduled time are bound to simulation complexity, the user must select a complexity level from a scale of 5 from "easy" to "difficult" . Higher complexity means less time between flight slots. The schedule drive the automatic plane addition to the simulation. A random delay (positive or negative) should be added to increase realism. More complexity equals more randomness. Flight strips must be separated among "Arrival" and "Departure". A new plane strip appears as inactive few minutes before the sheduled plan is about to be released to ATC controller from other controllers (hand-off procedure). 

Add another panel with METAR information, generated randomly when scenario is loaded. The wind direction and strength affect the runways use, let planes always take-off and landing into the wind, whenever possible. Some cross-wind component should be tolerated, the simulation must not generate extreme conditions with more than 25 Kts strong wind.

Add another panel showing for each airport under control all the runways with indication of "DEP" if used for departure take-off, "ARR" if used for arrival landing, "CLSD" if closed. 
The runway status is decided when scenario is loaded and selected accordingly to METAR wind direction and strength.

A future improvements should let the meteo conditions changes during the simulation, forcing the controller to re-assign runways to adapt to wind conditions.

To each departing scheduled flight assign a runway for take-off and a corresponding SID procedure to follow, compatible with its destination.

To each arriving scheduled flight assign a runway for landing and a corresponding STAR procedure to follow, compatible with the direction it is coming from.

## Confirmed implementation decisions

- Start/Reset simulation replaces the previous reset button. Loading a scenario remains a
  separate action. Starting requires a loaded scenario, preserves its weather/runways, clears
  prior aircraft/time/history and creates a fresh scheduled run at the selected complexity.
- Generate a rolling 60-minute schedule. Average slot intervals for levels 1–5 are 6, 4, 3,
  2 and 1 simulation minutes. Signed random timing variation grows from ±30 to ±45, ±60,
  ±90 and ±120 seconds. Estimated times include this variation; scheduled times remain
  available separately. These variations are not attributed to ATC or scored as failures.
- Preview inactive arrival/departure strips three simulation minutes before handoff. A pending
  strip cannot issue aircraft commands. At handoff, create the aircraft exactly once with a
  stable identity and expose the active strip and radar symbol to every connected window.
- Departures start at a synthetic holding point just behind their assigned runway threshold.
  Arrivals enter at the first geographic fix of their assigned STAR. Their ETA/ETD describes
  the planned airport movement: handoff is ten minutes before ETA or two minutes before ETD.
  These lead times are initial simulation assumptions, not forecasts from aircraft dynamics.
- Wind-based runway selection may replace all original scenery operation/closure flags.
  This was explicitly confirmed; scenery CLOSED flags are not treated as permanent closures.

## Implementation and use

Schedule, METAR and Runways are standard workspace panel types: dock, resize, hide, detach,
reload and reattach them like the existing panels. New default layouts list them as hidden
so the existing four-panel arrangement remains usable; select Show in the sidebar. Existing
saved layouts can add them using Add Schedule, Add METAR and Add Runways. These operational panels show all traffic/airports; only radar panels retain a local callsign filter.

Load ROME, choose a complexity in Schedule or Simulation controls, then select
**Start/Reset simulation**. Text equivalents are `!START 1` … `!START 5`; `!RESET` restarts
with the current complexity, and `!RESET 1` … `!RESET 5` select a new one. These are shared
server commands. The legacy low-level `GEN RESET` protocol request remains a clear-only
operation for compatibility; it is not exposed by the workspace controls.

Scheduled flights display callsign, aircraft type, origin/destination, synthetic stand/gate,
planned and estimated time, countdown, runway, procedure and handoff state. Times use elapsed
simulation HH:MM, starting at 00:00. Countdown minus means time remaining; plus means the
estimated time has passed. Passing ETA/ETD does not claim that landing/takeoff occurred.
Active strips keep their timing metadata even after their schedule row leaves recent history.
Upcoming flights and the last fifteen minutes of handoffs remain in the Schedule view.

Flights use synthetic airline callsigns and B738 aircraft, matching the current single-model
simulation. Remote airports come from a small European network whose coordinates are copied
from bundled cycle 1712. Select executable SID/STAR candidates matching airport and runway
(including ALL-runway procedures). Compare the departure exit or arrival entry bearing with
the remote airport's bearing, require a difference at most 90°, then choose the closest.
This is geographic compatibility, not an airline route planner. Unsupported procedure legs
are excluded using the existing guidance validator. Missing compatible operations are shown
as schedule warnings; no procedure or airport is invented as a fallback.

Departures hold stationary until `CALLSIGN TAKEOFF`. This starts the current simplified
speed/climb model (180 kt / 5,000 ft targets, subject to subsequent guidance) and releases
SID following. Other flight instructions at the holding point are rejected. Runway occupancy,
line-up/taxi clearances, takeoff performance and landing completion are not implemented here;
full clearance/safety behavior remains in the modernization plan. Arrivals follow the existing
STAR guidance subset. Active aircraft retain the existing simulation lifecycle; automatic
traffic removal on landing or leaving the sector remains future work.

## Synthetic weather and runway policy

Generate one shared weather report per controlled airport when a scenario is installed.
Reports contain wind direction, 0–25 kt wind, visibility/cloud indication, temperature,
dewpoint, QNH and a raw METAR-style string. They are explicitly labeled SIMULATED WEATHER.
The observation is simulation day 01 at 00:00Z, not a live date or fetched weather report.
Conditions remain fixed until a scenario reload; Start/Reset retains them. The METAR panel
also lists the runways currently in use. No fabricated ATIS, approach clearance or NOTAM
text is included.

For each airport, choose the strongest headwind runway with no modeled tailwind and at most
15 kt crosswind. This first version can use the same runway for DEP and ARR. All other runway
directions show CLSD in the Runways panel; the selected runway shows DEP / ARR. If no runway
meets the wind limits, show operations unavailable and omit those flights. Limits are explicit
simulation policy, not aircraft-specific operational certification. Wind determines runway
selection; it does not add an aerodynamic wind vector to aircraft motion.

## Validation

`pnpm build` checks client types, compiles both outputs and runs the Jest suite.
`pnpm test:schedule` starts an isolated application and installed Chrome to verify the new
panels, shared weather, scheduled activation, restart and detached-window lifecycle.
`pnpm test:workspace` retains the broader panel lifecycle regression.

Validated with 20 Jest suites / 114 passing tests, both production builds, browser type
checking, and both browser suites with no page errors.

See [browser report](validation/schedule-browser.json), [workspace regression](validation/schedule-workspace.json), [Schedule screenshot](validation/schedule-panel.png),
[METAR screenshot](validation/metar-panel.png) and [Runways screenshot](validation/runways-panel.png).
Future weather changes and automatic runway reassignment are intentionally deferred.

## Operator runway overrides

Click a runway's status button to cycle **CLSD → DEP → ARR → DEP/ARR → CLSD**.
Keyboard activation works with Enter/Space. These are shared server-owned changes, visible
in Runways and METAR across all windows. The equivalent command is `!RWY ICAO RUNWAY`,
for example `!RWY LIRF 16L`; each accepted command advances the current server status once.

Red rows and explanatory text flag both active directions of the same physical runway
(including mixed departure/arrival use), tailwind, or crosswind above the modeled 15 kt
limit. Conflicts are advisory and do not prevent an operator override. Parallel runways
and identical runway names at different airports do not constitute reciprocal conflicts.
These checks do not model crossing-runway geometry, occupancy or traffic separation.

New schedule slots use the current runway settings. Existing scheduled and active flights
retain their assignments; a pending handoff becomes blocked if its required operation is
closed, and a waiting departure cannot take off from a runway without DEP enabled.
Changing runway status does not reset time, aircraft, weather or simulation generation.
Scenario reload regenerates wind-based defaults; Start/Reset retains manual selections.

## Layout mode and saved preferences

The top-bar **Layout** button toggles arrangement controls for its window. Normal mode
hides the Panels sidebar, add/reset workspace tools, panel move/detach/hide/size toolbars,
and all drag/close tabs. Dragging and divider resizing are disabled. Simulation controls,
runway status buttons, radar interaction and command entry remain usable. Enable Layout
to switch tabs or arrange panels, then disable it for a clean operating view.

**Save Layout** records the current workspace preference in localStorage, separately from
its continuously coordinated working state. Starting a simulation through Start/Reset
restores that saved preference across the workspace. Reopening the main workspace also
restores it when no detached windows are still running; active windows retain their current
shared layout. Layout mode starts disabled. Saved detached windows require explicit Reopen
window actions because browsers restrict automatic popup creation. Saving/reopening a layout
does not reset the backend simulation. Unsaved changes do not replace an explicitly saved
preference. Without a saved preference, existing working-layout restoration remains available.

Airport/callsign filter inputs have been removed from Schedule, METAR, Runways and Strips.
These views show all applicable traffic/airports regardless of old saved filter settings.
Strips use exclusive Arrivals / Departures / All buttons; the independent radar filter remains available. Scheduled arrivals also appear as unlabeled radar symbol/nose-line tracks in the three-minute preview window, before becoming controllable at handoff.

## Radar map visibility

Radar panels provide independent checkboxes for Map (master visibility), Navaids, Procedure
fixes, ATS points, Waypoints-1, Waypoints-2, Runways, Centerlines, Point labels and Grid. Aircraft
labels and projected vectors are controlled separately. These controls remain usable in
normal operating mode and affect only their own radar view, never simulation state.

Point categories follow the existing symbol priority: navaid first, then ATS point, procedure
fix, then other waypoint. A point carrying multiple database flags belongs to its highest
priority category. Runways controls the physical runway strips; Centerlines controls their
extended dashed approach lines independently. Point labels does not hide aircraft labels.
Map can hide all geographic layers without losing the individual selections.

Selections are retained through snapshots, panel movement, detach/attach and Save Layout.
Old saved radar preferences default all existing map features to visible and Grid to hidden.

## Press-and-hold route preview

Hold the primary mouse button on an aircraft symbol, an active or upcoming strip, or a
Schedule row to show its assigned route in amber on the workspace's radar panels. Release
clears a left-button overlay; cancellation, focus loss and source-window disposal clear it
as well. Right-click pins a preview across release/focus changes until the same aircraft is
clicked again. Closing its source window also clears it.
The preview also works when Schedule/Strips are detached into another window of the same
workspace. It is transient and is never saved as a layout preference. Normal radar/strip
click selection for command composition remains available.

Active aircraft use plain geometry projected from their current clearance. Vector amendments
clear the previous procedure preview; direct-to uses its actual target. Pending schedule
entries use their exact assigned procedure identity. Procedure geometry is schematic: known
geographic legs are connected, with breaks at vectors, altitude-only legs, missing geometry
and other non-geographic legs. It does not invent operational turn/arc paths. Previews remain
visible independently of map-point visibility filters. No geographic route means no line.

Validated all three press sources, release cleanup and a detached Schedule source in the
browser regression; see [route preview screenshot](validation/route-preview.png).

### Waypoint name groups

Waypoints-1 controls main waypoints whose displayed names contain only letters; Waypoints-2
controls secondary waypoints whose names contain digits (for example RF428 or D117P).
These selectors gate all non-navaid points, including procedure fixes and ATS points, in
addition to their existing type selectors. Navaids remain independently controlled. The
classification uses displayed labels, not internal coordinate-qualified dictionary keys.
The two settings are independent per radar and saved with the layout. Legacy generic
Waypoints preferences initialize both groups; each can then be changed independently.

### Pinned routes and decluttered labels

See [improve1.md](improve1.md) for pinned-route interaction, viewport-height waypoint lists,
expandable leg details and label collision rules. Route labels are larger and retain a
constant screen size during automatic zoom-out. Labels avoid each other and visible runway,
centerline and route geometry; dense labels are suppressed when no clear placement exists.
The full waypoint list is retained even when an on-map label cannot be placed.
