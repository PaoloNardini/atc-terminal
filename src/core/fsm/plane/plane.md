# Aircraft state machine

The active XState actor owns the aircraft's current numeric state and targets. `Plane`
is an identity/metadata facade with read-only numeric getters and explicit command
methods. The defaults are the machine's defaults: zero altitude, heading, speed and
rates; ground true; all parallel regions in Rest. Test traffic is initialized through
explicit current-value methods, then assigned targets.

| Actor value | Meaning and unit |
| --- | --- |
| `FL`, `TARGET_FL` | Current and cleared target altitude in feet |
| `HDG`, `TARGET_HDG` | Current and target heading in degrees, normalized to [0, 360) |
| `KTS`, `TARGET_KTS` | Current and target speed in knots |
| `ROC` | Signed vertical rate in feet/minute; positive climb, negative descent |
| `ROT` | Signed turn rate in degrees/second; positive right, negative left |
| `latitude`, `longitude` | Position in decimal degrees |
| `GROUND` | Ground flag under the current zero-altitude ground model |
| `PHASE` | Canonical flight-phase label, assigned by FlightPhase state entry |
| `V2`, `MAS` | Existing takeoff/approach guard speeds in knots |
| `isDeparting` | Flight-phase routing direction for the existing taxi transitions |
| `legacyStatus` | Compatibility radio/status tags; not an alternative physical flight phase |

`fl_cleared` and `fl_target` in wire snapshots both read `TARGET_FL`. No magnitude-based
altitude inference remains in command APIs. Radio `F`/`FL` values are converted by a
factor of 100 in the parser; domain commands and procedure altitude targets use feet.
Legacy `fl_initial`/`fl_final` snapshot fields remain unavailable (-1) unless actor metadata is populated; they do not control the active altitude target.
No separate target climb-rate copy is stored: rates are applied immediately in this model.

## Four parallel regions

- Vertical: Rest, Climbing, Descending. Climb/Descent commands validate rate sign and
  target relative to current altitude. A new command can retarget or reverse an ongoing
  climb/descent. Level cancels the maneuver at the current altitude.
- Horizontal: Rest, Turning Right, Turning Left. New turn commands can retarget or
  reverse an ongoing turn. Stop Turn sets current/target heading and zero turn rate.
- Speed: Rest, Accelerating, Decelerating. Speed changes can retarget or reverse an
  ongoing change. The facade interprets a target equal to current speed as Maintain Speed.
- FlightPhase: Rest → Taxi → Hold → Take-Off-Run → Take-Off → SID → Cruise → STAR →
  App → Final → Landing → Landed, with the existing parking/taxi branches.

Commands are handled at each numeric region's parent so they work in every child
state. `Update Motion` commits one numeric movement result. Completion guards then
capture the exact target and put the relevant region in Rest; climb/turn rates become
zero. Physical movement and actor modes therefore agree after each operation.

## Motion, guidance, and timing

`core/motion.ts` computes motion without side effects. Rates retain the prototype's
3 degrees/second turn, 2,000 feet/minute climb/descent, and 1.5 knots/second speed
change. It clamps at targets, handles circular headings, and retains fractional values.
The geographic projection uses endpoint heading/speed, preserving the previous
integration convention; it is not a detailed aircraft dynamics model. Short samples
no longer lose fractional altitude/speed changes through flooring.

`core/navigation/guidance.ts` owns guidance against a single `Plane.navigation`
record: active mode, route metadata, cloned legs, current index, target, interception,
and hold geometry. Direct-to uses initial bearing, supports zero latitude/longitude,
and captures crossed targets using the movement segment. Supported procedure legs
are IF, TF, DF, CF, CA, VA, VM and HM. Legs advance on completion, not on timer ticks;
manual vectors and explicit holds wait for a new instruction. Unsupported or malformed
procedures are rejected before replacing active guidance. An ATC vector cancels prior
route/direct/radial/hold guidance; speed/altitude amendments keep lateral guidance.

Radials use a basic geometric intercept and track controller; CF requires course
alignment at capture. Holding uses the existing four-point geometry, now actively
followed and replaceable. Neither implements the complete published RNAV leg/constraint
set, procedure-turn entries, terrain protection, or operational flight-envelope checks.
These limitations are explicit; unsupported legs are never silently skipped and route
completion never invents an approach or hold. Pilot requests and clearance policies
remain Phase 9 work.

Flight-phase policy is unchanged by the numeric/guidance refactor. In particular, the
existing Taxi (180 s), Hold (60 s), Take-Off-Run (30 s), and Landed (60 s) delayed
transitions still exist; this phase does not add or authorize operational clearances.
They run on the injected simulation clock, including pause/rate scaling. Legacy delayed
radio/status callbacks share that clock and are canceled when the aircraft is disposed.
