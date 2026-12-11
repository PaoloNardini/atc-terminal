# Published approach simulation

The initial implementation executes a bounded set of the bundled **December 2017 (1712)**
ROME approaches. Geometry, altitude/speed restrictions and missed legs come from navdata;
unsupported procedures are rejected before replacing the current clearance.

## Commands

```text
AZA100 C 16R
AZA100 C 16R APP I16RY
AZA100 C 16R APP I16RY VIA EXAMA
AZA100 C 34R APP R34R
AZA100 GA
```

`C RUNWAY` uses the aircraft's destination airport. It succeeds only if exactly one executable
approach serves that available ARR runway. Use `APP NAME` to resolve ambiguity, and optionally
`VIA TRANSITION` to fly an executable published transition before final. Without `VIA`, the
aircraft joins the final procedure at its initial fix; it does not infer a radar-vector join
or the nearest leg. Entry altitude/position must allow the nominal entry altitude to be reached.
`PROC NAME` also uses this approach-clearance path when NAME identifies a FINAL procedure.

The initial audited set is:

| Airport | Approach | Kind | Executable transitions |
| --- | --- | --- | --- |
| LIRF | I16RY | ILS 16R | CMP, EXAMA, SUVOK, TAQ |
| LIRF | I25 | ILS 25 | Direct final entry |
| LIRF | I34L | ILS 34L | NEVUX, ODULA |
| LIRF | I34R | ILS 34R | NETUN, NEVUX, ODULA |
| LIRF | R34C | RNAV 34C | NETUN, NEVUX, ODULA, RATIR |
| LIRF | R34R | RNAV 34R | NETUN, NEVUX, ODULA, RATIR |
| LIRA | I15-U | ILS 15 | Direct final entry |
| LIRA | I15-X | ILS 15 | Direct final entry |

The catalog derives from executable leg coverage and validated geometry, not a hardcoded
allowlist. See [audit including rejected procedures](validation/approach-audit.json).
Unsupported transitions are excluded even when their final approach is executable.

## Guidance and ATC overrides

- Final and missed legs are separated using the encoded one-based MAP position. The final
  route preview stops at MAP; after GA it shows the remaining final bridge and missed route.
- The supported legs remain IF/TF/DF/CF/CA/VA/VM/HM. Approach guidance applies encoded
  altitude/speed constraints and turn direction. Altitude crossing tolerances are 100 ft;
  an unmet final constraint triggers missed approach, while a transition issue requires new
  instructions and appears in navigation state. There is no complete terrain/separation engine.
- ILS uses runway elevation, threshold-crossing height and the encoded glide angle (including
  3.5 degrees at 34L). Lateral capture requires within 0.1 NM of final and 5 degrees of course;
  vertical capture requires the aircraft to be close to the path (60 ft above / 80 ft below).
  A high aircraft does not capture a distant glideslope and dive to it. Vertical rate remains
  bounded at 2,500 ft/min for automatic approach guidance (2,000 ft/min for explicit level changes).
- RNAV follows the encoded lateral fixes and constraints. Between FAF and threshold, vertical
  guidance is a linear **advisory** profile derived from encoded heights. This is not an
  implementation of certified LNAV/VNAV, LPV, RNP-AR or satellite augmentation.
- `F/FL` overrides automatic approach vertical guidance until another approach clearance;
  the lateral procedure remains. Vectors/direct-to/radial/hold/new procedures cancel the
  approach. Cancelling captured final vertical guidance levels the aircraft at its current
  altitude; previously explicit altitude targets and missed climbs remain in effect.
- Closing the arrival runway on final activates its missed approach. Capture state, procedure,
  runway, transition and reason are synchronized and displayed in strips, radar labels and
  the floating route panel. Command-driven clearances/GA produce text and optional voice
  readbacks. Automatic misses are exposed through shared approach state and reason.

## GA and landing boundary

GA requires an active final approach. An early GA climbs while retaining the remaining final
lateral path to MAP, then executes the encoded missed legs and their turn/altitude restrictions.
It does not shortcut from an arbitrary point to a missed-approach holding fix. Repeated GA is
rejected. Completed missed paths require further instructions unless they end in a coded hold.

**Approach clearance is not landing clearance.** Landing clearance, decision minima, weather
minima, visual continuation, touchdown and rollout are not implemented. At MAP the aircraft
therefore automatically follows its published missed route. This is an explicit simulator
policy, not a claim to reproduce approach minima or every real pilot decision.

The early-missed lateral policy follows the principle described by the
[FAA AIP ENR 1.5](https://www.faa.gov/Air_traffic/Publications/atpubs/aip_html/part2_enr_section_1.5.html).
The bundled historical procedures have not been reconciled against current charts; magnetic
variation, navigation signal integrity, wind/terrain effects and aircraft-specific approach
performance are not fully modelled.

## Validation

After `pnpm build`, run:

```sh
node scripts/approach-audit.mjs docs/validation/approach-audit.json
node scripts/approach-smoke.mjs
```

Tests fly all eight finals through capture, MAP and missed approach, exercise representative
ILS/RNAV transitions, early GA, runway closure, overrides, ambiguity, invalid qualifier parsing
and preservation of the current clearance on rejection. The isolated Chrome test exercises
suggestions, commands, route details, readbacks and reconnect restoration. See the
[browser report](validation/approach-browser.json), [ILS](validation/approach-ils.png),
[RNAV](validation/approach-rnav.png) and [missed approach](validation/approach-missed.png).

After `C`, vertical guidance descends to published fix altitudes using the remaining distance and speed. An aircraft below the initial fix altitude levels off until it intercepts the final slope, then descends along it. Each new approach descent produces a leaving-flight-level pilot report. Explicit ATC altitude instructions still override approach guidance.

An entry turn greater than 90 degrees is held pending a pilot request to confirm left/right inbound to the initial fix. Reply with `<callsign> CONFIRM` to execute the clearance, or `<callsign> CORRECTION <replacement instruction>` to replace it, for example `AZA123 CORRECTION H180`. Bare `CORRECTION` is invalid.

## High-on-profile recovery

An approach is not accepted if reaching the next published fix altitude would require
more than **2,500 ft/min** at the aircraft's current speed and distance. Exactly 2,500
ft/min is accepted. The existing lateral clearance and altitude target remain in force;
the aircraft never starts a hold or 360 turns without ATC clearance. The pilot requests:

```text
TST1 UNABLE TO I16RY HIGH ON PROFILE, request holding to lose altitude or make some 360 turns.
```

Unanswered requests may use `UNABLE TO I16RY HIGH ON PROFILE, REQUEST DELAY VECTORS TO LOSE ALTITUDE`.
The same check runs before uncaptured approach legs; a newly excessive descent suspends
vertical guidance and requests recovery. Automatic approach descent never exceeds 2,500 ft/min.

ATC can issue an existing holding instruction and a descent level, then reissue the approach
when ready, or authorize 360 turns:

```text
TST1 HOLD GONGA 163 FL050
TST1 CLEARED TO 360 UNTIL REACHING FL 050
```

The 360 clearance authorizes repeated **right-hand, 3 degrees/second** circles and a
**2,000 ft/min** descent under the simulator's training model. Both HOLD and 360 descent
recovery target the aircraft type's initial approach speed, with normal deceleration:
220 kt for A319 and 250 kt for B738/B787 (training assumptions). The aircraft levels at the
cleared FL, finishes its current full circle, and automatically resumes the saved approach
toward the original fix when the required descent rate is within 2,500 ft/min. Procedure
legs do not advance during the circles. A level still too high for recovery is rejected;
vectors cancel the circles and their automatic resumption. A new lower altitude clearance
can extend the circling descent. Landing still requires a separate `LAND` clearance.

The radar command suggestions offer the full 360 instruction using the next fix's published
altitude rounded down to a whole flight level. Recovery and circling state are included in
snapshots for reconnecting clients.

## Final intercept turn anticipation

For ordinary fly-by fixes, approach guidance starts a standard-rate turn before the fix,
using current speed, the outgoing course, and any outgoing speed restriction. The lead
must fit the available leg geometry; published fly-over fixes and special procedure legs
retain their existing semantics. Descent planning accounts for the lead distance so the
initial-fix altitude is reached before the early turn. A fix already behind an aircraft
aligned on the published outbound segment is sequenced without turning back to chase it.

When a lateral intercept cannot be joined, the pilot requests **vectors for final** and
maintains heading/level until new instructions. Lateral alignment never requests or starts
360 turns. The existing high-on-profile request remains specific to excessive descent;
360 descent recovery requires the explicit ATC clearance documented above. Published missed
approach behavior remains separate from this entry-turn logic.

### Final-course reversals

An ILS/RNAV aircraft approaching the entry fix from the reciprocal direction can
reposition with a teardrop instead of abandoning the approach. It maintains level
and slows (or accelerates) to its aircraft profile's approach speed before turning.
The teardrop flies an offset outbound course, extends outside the entry fix with
space for the turn radius, then makes a directed 210-degree turn inbound. This
allows a turn beyond 180 degrees while keeping each planned turn within 300 degrees.
Ordinary fly-by tangent anticipation retains its geometric limits.

The pilot reports each maneuver heading, for example “turning left to 048 to
intercept”. These are reports: ATC may answer `ROGER` while the maneuver continues,
or issue a heading to cancel the maneuver and take over with vectors. Published
missed approaches and conventional procedure turns retain their own leg guidance.
