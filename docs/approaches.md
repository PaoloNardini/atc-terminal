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
  bounded by the current aircraft model at 2,000 ft/min.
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
