[x] Make the floating route panel high enough to list all route waypoints. A right click instead of left mouse click will keep the route visible and the panel opened until another click on the same plane or other planes occurs.

[x] When route is displayed, make the route waypoints labels bigger to be well visible, avoiding overlappings.

[x] When waypoints and other points label are displayed, avoid overlapping labels. Also avoid labels overlapping with runways and centerlines, and overlapping routes when displayed.

* In Radar panel add a Label font size selector as Small/Medium/Large. The current size 10px is the Small. Enlarge font size when zoom-in, up to 14px.

* When a plane is selected, highlight the Plane strip and Schedule.

* When a callsign is selected in a communication box, open a drop-down to suggest the next command sort by probability based on plane route and FSM.

* When suggesting next command, use a step by step approach. e.g. for an arriving plane, show a first option "Descend to FL", then when selected, open a second option offering possible lower levels. e.g. show the option "Go direct to", then when selected open a second option with possible waypoints compatible with route or destination.

* When a waypoint is requested, allow clicking on a waypoint or its label on the radar to select it adding to command line.

* Remove sort option in stripes panel. Add a "Arrivals", "Departures", "All" three buttons exclusive selector to quick filter the strips.

* Plane labels must not be zoomed-out but keep visible at at least 11px.

* Implement plane readback when a command is issued.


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
- Route waypoint labels use a constant 14-pixel screen size; other map labels use their normal
  10-pixel size. Placement is recalculated after zoom, pan, resize and state changes. Route
  labels have first priority, then navaids/main points, then secondary points.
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
