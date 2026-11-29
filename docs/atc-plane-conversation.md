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

- In plane messages, not readback, the plane callsing must be in front of the message.

- When a plane send a message and it's waiting for an answer, other planes must respect the radio blank, and only in case the ATC doesn't answer for 10 seconds, another plane could send its message, or the same plane could repeat its message.

## Implemented behavior

- Accepted aircraft commands produce ATC radio text with the full callsign first and pilot
  readbacks with the callsign last. For example, `BAW1250 F090` becomes ATC:
  "BAW1250, descend to flight level 90." and pilot:
  "descend to flight level 90, BAW1250." The callsign-at-end rule also applies to pilot
  requests and greetings, taking precedence over its position in the examples above.
- History shows readable numeric levels and compact callsigns. Separate provider-independent
  `speechText` spells callsigns letter by letter/digit by digit and pronounces levels as
  individual digits: `B A W one two five zero`, `flight level nine zero`. Heading, squawk,
  speed and runway numbers also use individual digits; runway suffixes become left/center/right.
- The original compact command is retained as `rawCommand` metadata and a history tooltip;
  input, parsing and command results remain unchanged. Invalid instructions are not spoken
  or acknowledged. A partial command translates/reads back only its applied instructions.
- Pilot requests originate on the backend and do not modify targets, route progress or
  control ownership. Each aircraft has a 30-simulation-second radio/command quiet gap;
  unresolved requests repeat no faster than every 120 simulation seconds. Requests are silent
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

## Validation

Production builds and unit/integration tests cover phrase order, digit pronunciation,
request conditions and cooldowns, explicit instruction handling, pause/reset and socket
history. `node scripts/conversation-smoke.mjs` (after building) exercises all request types,
check-in, translated ATC/pilot messages, fake speech output and reconnect without replay.
See [conversation panel](validation/conversation-panel.png) and
[browser report](validation/conversation-browser.json).

Speech recognition, free-form conversations, full flight-performance prediction and
operational safety/refusal rules remain separate planned work. Actual installed OS voices
are provider-dependent; automated browser checks use fake output rather than playing audio.
