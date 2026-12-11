[x] Make the floating route panel high enough to list all route waypoints. A right click instead of left mouse click will keep the route visible and the panel opened until another click on the same plane or other planes occurs.

[x] When route is displayed, make the route waypoints labels bigger to be well visible, avoiding overlappings.

[x] When waypoints and other points label are displayed, avoid overlapping labels. Also avoid labels overlapping with runways and centerlines, and overlapping routes when displayed.

[x] In Radar panel add a Label font size selector as Small/Medium/Large. The current size 10px is the Small. Enlarge font size when zoom-in, up to 14px.

[x] When a plane is selected, highlight the Plane strip and Schedule.

[x] When a callsign is selected in a communication box, open a drop-down to suggest the next command sort by probability based on plane route and FSM.

[x] When suggesting next command, use a step by step approach. e.g. for an arriving plane, show a first option "Descend to FL", then when selected, open a second option offering possible lower levels. e.g. show the option "Go direct to", then when selected open a second option with possible waypoints compatible with route or destination.

[x] When a waypoint is requested, allow clicking on a waypoint or its label on the radar to select it adding to command line.

[x] Remove sort option in stripes panel. Add a "Arrivals", "Departures", "All" three buttons exclusive selector to quick filter the strips.

[x] Plane labels must not be zoomed-out but keep visible at at least 11px.

[x] Implement plane readback when a command is issued.

[x] Planes arriving must be visible on radar before hand-off, just with symbol and nose line, but without label.

[x] In communication history, replace seconds with time UTC. Remove any info under the command (i.e. "Success: instructions applied ....").

[x] Don't read back invalid commands.

[x] Add a second option to read aloud also the ATC commands, with a different voice.

[x] The Start/Reset simulation don't reset selected airport and runway assignments, must clear only the flights schedules and re-generate traffic scenario without changing airport selection and runways / metar conditions.

[x] Change the simulation timer in the header, replace with a clock HH:MM:SS (UTC), don't show the simulation elapsed time.

[x] Read the radio callsign for the selected airport (table tbl_airport_communication) and use it in radio communications. Use the callsign followed by the type of the radio facilities: TWR -> Tower, APP -> Approach, RDR -> Radar, GND -> Ground.  e.g. LIRQ must use "Florence Approach" or "Florence Radar". Use APP for arrivals and RDR for departures. If the radio frequency is the same, use both depending on the flight direction.

[x] Read the published Transition Level / Transition Altitude, show them in the METAR panel, and consider them in radio communications. All altitudes at or below the transitions must be specified and read in feet and not as FL (e.g. FL 3000 instead of FL 30). Radio communications specify the unit (e.g FL 3000 -> "Descent to Three-thousands feet"). The radar plot will show always as abbreviated (3000 feets -> 30).

[x] Change the intercept procedures to allow turns up to 300° to intercept the final coarse, also a drop turn could be performed to reverse the direction. Be sure to perform such manouvers at low speed (near but not below the approach speed). Plane must communicate to ATC the turns with new heading (e.g. "turning right to 270 to intercept") and the ATC could correct heding or just answer "roger".

[x] For planes not yet released by other ATC (Enroute ATC or TWR) you should:
  - Show the strip grayed
  - Show the plane icon low intensity without any label
  - When the plane is ready to be released by other ATC (hand-off) let the strip flash 5 times and become light yellow coloured.
  - When the ATC send "<plane> REL" command to accept release, the strip must become white and the plane icon start showing full labels.
  - The ATC could send REL command even before the other ATC hand-off, to signal that it's ready for immediate hand-off to get radio contact to better coordinate the traffic.
  - Early REL anticipates hand-off after approximately 1–3 minutes of ATC coordination and frequency switching (implemented as two simulated minutes).
  - Automatic hand-off for arrivals planes must occurs at or before the initial approach fix.
  - Hand-off planes must announce their release with the phrase "<callsign> <plane-id> with you good-<morning|afternoon|evening>, <present position> inbound to <next fix>, [crossing|descending to|maintaining] level <current-level>".

## Implemented behavior

- Left-button hold previews the route; release/cancellation/focus loss hides it and restores
  the previous radar zoom/center. Right-click pins it, keeping the overlay and details open
  after release and across focus changes. Click the same aircraft again to clear it; this
  also works when switching between radar, strips and Schedule or using detached windows.
  Clicking a different aircraft replaces the preview. Native context menus are suppressed
  on these aircraft/flight targets. Closing the source window clears its preview.
- The floating panel grows to fit a compact ordered waypoint list, up to the radar's available
  height. Each leg can expand to show coordinates, course, distance and readable constraints.
  Lists taller than the physical viewport remain scrollable. Route fitting reserves space
  beside this panel and preserves the prior saved view.
- Route waypoint labels use a constant 14-pixel screen size; other map labels use the
  selected Small/Medium/Large size (10/12/14 pixels), growing with zoom up to 14 pixels.
  Aircraft labels retain a constant 14-pixel screen size. Placement is recalculated after
  zoom, pan, resize and state changes. Route labels have first priority, then navaids/main
  points, then secondary points.
- A deterministic placement pass avoids overlapping label rectangles and visible runway,
  centerline and route segments, including stroke clearance. Duplicate map labels at route
  waypoints are suppressed. Labels without a clear on-screen position are hidden rather
  than overlapped; symbols and the complete waypoint list remain available.

Validation includes geometry/collision tests, cross-window pinned-preview lifecycle tests,
production builds and the full Jest suite, plus real Chrome checks for right-click pinning,
expanded lists, cross-window clearing and exact viewport restoration. See
[route preview](validation/route-preview.png),
[pinned route with labels](validation/route-pinned-labels.png) and the
[browser report](validation/schedule-browser.json).

## Additional implemented features

- Selecting an aircraft highlights its strip and Schedule row across workspace windows.
- Command inputs offer ranked, context-sensitive action suggestions, followed by parameter
  choices (including lower arrival flight levels and remaining route fixes). Rankings are
  deterministic heuristics, not calibrated probabilities or a complete safety assessment.
  Mouse/keyboard selection fills a draft; only submission sends a command.
- Unfinished direct-to/holding commands accept a click on a radar waypoint symbol or label,
  including from a detached command panel. Changing input, Escape, stale aircraft IDs and
  ambiguous points cannot silently send a clearance.
- Strips use exclusive Arrivals / Departures / All buttons instead of a sort selector.
- Aircraft command results generate server-owned textual pilot readbacks in Communications.
  Partial commands acknowledge only applied actions; invalid/rejected instructions produce
  no pilot readback. Readbacks acknowledge instructions rather
  than claiming that maneuvers have completed. Radio history holds 100 ATC/pilot entries.
- Communications offers independent **Voice pilot readbacks** and **Voice ATC commands**
  options, both off by default. A provider-independent
  output interface currently uses browser speech synthesis. One window owns playback per
  workspace; disabling, disconnecting or resetting cancels queued speech. Restored history
  is never replayed. Browser/OS voices determine actual audio availability. Speech recognition
  and push-to-talk remain planned.
- Scheduled arrivals appear during the existing three-minute preview window as symbol/nose-line
  tracks without aircraft labels or command targets. Arrivals approach their STAR entry at
  a synthetic 240 kt; scheduled departures remain off radar until handoff. The backend supplies
  these positions, and handoff replaces the preview with the active, controllable aircraft.
  This is synthetic pre-handoff geometry, not upstream-sector/taxi simulation.

Additional validation covers staged command completion, local/detached waypoint picking,
strip filtering, readback linkage, optional speech with a fake browser output, exclusive
playback ownership and pre-handoff tracks. Actual audible OS voice output is not automated.

## Radio and arrival preview updates

- Radio history shows shared simulation UTC time (`HH:mm:ssZ`) for both ATC commands and
  pilot replies. It displays only the timestamp, speaker and message. Command validation
  feedback remains beside the input; it is no longer repeated below each history message.
- Invalid or fully rejected commands generate no pilot reply. A partially applied command
  reads back only its applied actions, without repeating the invalid remainder.
- Pilot and ATC speech can be enabled independently in Communications and share one ordered
  playback queue and one speaking workspace window. Invalid commands and simulation controls
  are not spoken. Translated ATC instructions are spoken only for applied actions; rejected portions are silent.
  The browser adapter chooses distinct English voices when installed; when only one is
  available, pitch/rate distinguish ATC from pilots. Both roles remain off by default.
- Pre-handoff radar tracks are arrivals only. Their heading line extends forward from the
  aircraft symbol; no aircraft label or command target is created before handoff.

## Airport conditions, clock and radio units

- Start/Reset regenerates flights and schedules while preserving the selected airport,
  runway assignments, METAR/weather, pause state and simulation rate.
- The header and simulation controls show the shared simulation UTC clock. Restarting
  traffic preserves UTC; pause and speed controls govern its progression.
- Published airport communications supply facility-specific names: APP for arrivals,
  RDR for departures, and TWR for tower handoff. Facilities sharing a frequency remain
  distinct. Airports without these records retain the scenario control name.
- **The published transition altitude is also used as the transition level**, even if
  the database contains a different TL. METAR displays both effective values. Altitudes
  at or below this cutoff use feet in radio text and speech; higher altitudes use flight
  levels. Missing TA is shown as unavailable and retains flight-level wording.
- Both `FL3000` and legacy `FL30` mean 3,000 feet. Command suggestions use the airport's
  cutoff, including altitude-loss circles. Feet are spoken as whole altitudes, such as
  “three thousand feet”; radar altitude plots retain abbreviated hundreds.


## Handoff presentation and coordination

- Unreleased flights have gray strips and dim, unlabelled radar symbols. An offered
  handoff flashes the strip five times, then leaves it light yellow. Accepted flights
  have white strips and normal radar labels. The server supplies the offer time so
  normal updates do not restart the flash sequence.
- `REL` accepts an existing offer immediately. Before an offer, it requests an earlier
  transfer with a two-minute simulated coordination/frequency-change delay. It also
  works for a planned flight before its aircraft is instantiated. Repeating `REL`
  preserves the original deadline. Arrivals can transfer before the normal handoff
  fix, subject to coordinated altitude/speed bounds; departures still require the
  runway holding point. `REL` grants no runway movement or takeoff authority.
- Without early `REL`, arrival handoff is offered within one nautical mile before the
  STAR entry, upstream of the approach. Offers remain visible after passing the fix.
- Pilot check-ins use the receiving station, aircraft callsign, UTC greeting, position
  relative to a route fix, next fix, and current level with climb/descent information.
  Ground departures report their runway holding point. Early coordination generates
  no pilot check-in until the aircraft switches frequency.

Validation: 42 Jest suites / 370 tests, server and client typechecks, both production
builds, and a private Chrome check of gray, five-flash yellow, and white strip states.
