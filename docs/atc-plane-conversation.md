# ATC <-> Plane conversations improvement

- [x] In plane readback messages, the plane callsign must be always at the end of the phrase, while for ATC message it's at the beginning.

- [x] The ATC short commands must be translated in radio messages before sending to TTS and added to message history. The same as Pilot readback.

- [x] Flight levels must be read as single digits, e.g. 120 become one-two-zero, 90 become nine-zero.

- [x] Also planes callsign must be spelled as single letters and digits, e.g. BAW1250 become B-A-W-one-two-five-zero.

## Planes sending radio messages

Planes could send radio messages when need further instructions or to solicitate ATC controller when they miss important informations. Real cases would be:

- [x] Plane need descending to avoid a late steep descend with high ratio. The plane just say "Request descent".

- [x] Plane need a higher FL to continue it's climbing without leveling at intermediate assigned level. The plane just say "<plane> request higher level".

- [x] Plane call when they are close to last waypoint of their SID or STAR to request further instructions. They might say "<plane> approaching <fix> for further instructions".

- [x] When released from other ATCs, plane must call ATC to greet and wait for instructions. It might say just "<ATC name> this is <plane> with you, good <morning|afternoon|evening>"

- [x] In plane messages, when not readback, the plane callsing must be in front of the message.

- [x] When a plane send a message and it's waiting for an answer, other planes must respect the radio blank, and another plane may send its message after the 10-second reply reservation, but the unanswered plane must wait at least 30 simulation seconds before repeating. Active ATC exchanges defer unsolicited calls further.

- [x] Try to assign different voices to planes, using always the same voice to the same plane for the duration of simulation.

## Implemented behavior

- Accepted aircraft commands produce ATC radio text with the full callsign first and pilot
  readbacks with the callsign last. For example, from FL120, `BAW1250 F090` becomes ATC:
  "BAW1250, descend to flight level 90." and pilot:
  "Descending to FL 90, leaving now 120, BAW1250." Unsolicited pilot requests and greetings instead put the callsign first, as requested in
  the follow-up points: "BAW1250, Request descent." Manual REL check-ins use this order too.
- History shows readable numeric levels and compact callsigns. Separate provider-independent
  `speechText` spells callsigns letter by letter/digit by digit and pronounces levels as
  individual digits: `B A W one two five zero`, `flight level nine zero`. Heading, squawk,
  speed and runway numbers also use individual digits; runway suffixes become left/center/right.
- The original compact command is retained as `rawCommand` metadata and a history tooltip;
  input, parsing and command results remain unchanged. Invalid instructions are not spoken
  or acknowledged. A partial command translates/reads back only its applied instructions.
- Pilot requests originate on the backend and do not modify targets, route progress or
  control ownership. After a valid ATC answer, aircraft respect a 30-simulation-second command quiet gap and
  ordinary repeated conditions have a 120-second cooldown. Unanswered calls may repeat after
  at least 30 simulation seconds, subject to fair turns for other waiting aircraft and active ATC exchanges. Requests are silent
  off-frequency, during pause, and on active approach/missed guidance. Reset discards them.
- Arrival descent requests use an initial heuristic: a nominal 1,500-ft/min descent to
  3,000 ft plus 10 NM for final setup, based on current distance/speed/altitude. They are
  suppressed while descending toward a lower clearance or climbing under an explicit instruction.
- Departures request higher near an intermediate cleared level (within 500 ft), below a known
  final level or a provisional 18,000-ft cruise target. They do not request higher while
  following an explicit descent instruction. These thresholds are simulator heuristics, not
  a complete aircraft performance, terrain or clearance-safety assessment.
- A SID/STAR aircraft requests onward routing on the last/penultimate geographic leg when
  the remaining known path is within two flight minutes or 5 NM, or when the route completes.
  A cleared vector/new route removes the obsolete onward condition; no hold is invented.
- Scheduled handoff emits one check-in. Manual `REL` produces its check-in as the pilot reply,
  so it does not also enqueue a duplicate greeting. The station name uses the loaded scenery
  (e.g. ROME control). Greetings follow the shared UTC simulation clock: morning 05–11,
  afternoon 12–17, evening otherwise. The clock starts at server startup UTC and advances
  with simulation time; tests can inject its origin. All radio timestamps use that clock.
- Requests/check-ins enter the bounded 100-entry radio history and the existing single-window
  optional pilot speech queue. Snapshots restore text without replaying audio or generating
  new calls. ATC and pilot playback remain separately selectable.

## Shared reply reservation and aircraft voices

- One shared backend radio channel governs unsolicited calls. A request/check-in reserves
  ten **simulation** seconds for an answer. Another aircraft cannot initiate a call inside
  that window. A successful instruction addressed to the waiting aircraft releases it early;
  commands to another aircraft and invalid instructions do not count as its answer.
- After timeout, aircraft that have waited longest get priority; ties use stable aircraft
  order. The original aircraft can repeat if still unanswered and at least 30 simulation seconds have elapsed since its last call. Candidates are re-evaluated
  against current conditions, so obsolete requests disappear. Radio arbitration never
  changes clearances and is independent of browser windows and audio enablement.
- Each valid aircraft instruction reserves a further ten simulation seconds of conversation quiet time, renewed by subsequent instructions. Requests/check-ins wait until this exchange window expires, even when their 30-second repeat interval has elapsed. Invalid commands do not extend it; reset clears it. Required descent reports retain their existing priority.
- ATC messages and their solicited command readbacks retain immediate priority. The
  ten-second wait applies to unsolicited pilot calls, not a delay on command execution or
  required readbacks. The single speaking-window queue serializes actual audio playback;
  simulation-time reservations do not measure OS speech duration.
- Every aircraft receives a stable voice index for its simulation generation. All pilot
  events carry it. Browser output reserves one installed English voice for ATC and distributes
  the remaining English voices across aircraft. Each aircraft's selected voice and pitch/rate
  stay pinned for the simulation; returning calls and readbacks use the same profile.
- ATC and pilot speech uses the current 1.3 voice-profile multiplier, with an ATC base rate of 0.8 and pilot base rates starting at 0.95; per-aircraft voice and rate differences are preserved.
- If voices are insufficient, aircraft reuse installed voices with stable pitch/rate variations.
  Reloads/owner changes select deterministically from the available voice list and server index.
  A browser removing/changing installed voices can limit consistency; no cloud service is needed.
  Voice profiles reset only for a new simulation generation, not when toggling playback.

## Validation

Production builds and unit/integration tests cover phrase order, digit pronunciation,
request conditions and cooldowns, explicit instruction handling, pause/reset and socket
history. `node scripts/conversation-smoke.mjs` (after building) exercises all request types,
check-in, translated ATC/pilot messages, fake speech output, ten-second reply arbitration,
per-aircraft voice stability and reconnect without replay.
See [conversation panel](validation/conversation-panel.png) and
[browser report](validation/conversation-browser.json).

Speech recognition, free-form conversations, full flight-performance prediction and
operational safety/refusal rules remain separate planned work. Actual installed OS voices
are provider-dependent; automated browser checks use fake output rather than playing audio.

## Explicit holding assignments

`HOLD GONGA 90 FL75` sets the category standard approach-speed target (A319 220 kt; B738/B787 250 kt) immediately, keeping that target through inbound flight, entry and the holding pattern. Speed changes use the existing acceleration/deceleration model; later explicit ATC speed instructions override this default. It suppresses ordinary onward, descent and higher-level requests while inbound or changing level. The pilot instead sends one report upon entering the holding and one upon reaching the assigned level, when those events occur separately. Examples:

- `TST1, entering holding over GONGA, descending to FL 75.`
- `TST1, maintain FL 75, inbound to GONGA holding.`

These are status reports, not questions: they do not reserve a reply slot or repeat as unanswered requests. They respect the shared conversation quiet period and the aircraft's radio spacing, and are spoken by the normal pilot voice queue.

Only after an actual complete circuit, with the assigned level reached, may the pilot call `TST1, maintaining GONGA holding pattern at FL 75. Request further instructions when possible.` Unanswered requests keep the normal repeat and shared-channel rules. `CAI` or its `MAINTAIN` alias preserves the hold, cursor and motion targets, clears the pending question, and defers the next request until another circuit completes. A revised holding assignment resets entry/circuit reporting; a changed level requires level capture and a further completed circuit. Inbound flight to the holding fix never counts as a circuit. Automatic fallback holding at an unanswered finite route limit retains its existing onward-request behavior.

## Manual acknowledgments

The operator can send `TST1 ROGER` to acknowledge a non-request pilot report, readback or check-in. ATC transmits `TST1, ROGER.`; no pilot acknowledgment is generated in response. Receipt leaves the operational clearance, navigation, holding circuit gate, targets and diagnostics unchanged. Check-in acknowledgments stop repeated greetings. ROGER does not answer a pending instruction request or an approach-turn confirmation question; those require the appropriate clearance or confirmation. No automatic ATC acknowledgment is sent.

`TST1 MAINTAIN` transmits `TST1, Ok Maintain.` and receives the pilot readback `maintaining as instructed, TST1.` Its operational behavior remains the same as CAI, including the next-circuit gate for holding questions. CAI retains its existing `continue as instructed` radio wording.
