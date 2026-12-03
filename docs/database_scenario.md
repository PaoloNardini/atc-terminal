# Database-backed scenarios: analysis and migration plan

Status: implemented database-backed runtime, with the original analysis and migration plan retained below.

## Implementation record

The application now uses `src/infrastructure/navdata/sqlLiteGateway/Scenario.ts` at runtime. It opens the configured source read-only, expands `~/`, validates the DFD v1.15 header/schema, serializes access, and builds candidates in read transactions. No regional preset or automatic airport load remains. The legacy text adapter is injected explicitly by historical regression tests only.

Simulation controls search the worldwide airport catalogue (`GET /api/airports`), preview the selected airport (`GET /api/airports/:icao`), then load it through `!LS ICAO`. Exactly that airport becomes the simulation centre. Search/preview do not mutate the running simulation. All published runway records, SID/STAR branches, approach transitions, finals and missed legs are retained. The controls also list commands for composed procedure variants (`PROC NAME VIA VARIANT`).

Initial background navigation uses a 100 NM radius. Procedure dependencies are retained outside it, and airway segments crossing the region retain both endpoints. Date-line filtering and centre-relative longitude wrapping are implemented; polar cases are included in the live audit. Synthetic remote traffic airports come from the same database, replacing the fixed European network.

DFD decoding now separates crossing constraints from glide altitudes, assembles common/runway/en-route branches, resolves typed references including GLS facilities, and records explicit FAF/MAP metadata. Database guidance includes arcs, DME/radial terminations, course intercepts, fix-to-altitude/distance/manual legs, procedure reversals and HA/HF/HM holds. Time-coded holding legs are timed in simulation seconds, including speed changes. Arc previews retain curved geometry. Genuine incomplete source geometry remains visible in diagnostics rather than receiving invented coordinates.

Courses use the selected airport's runway true-minus-magnetic offset as a terminal-area simulation approximation. Source magnetic courses are retained. This is not a worldwide declination model. Nonprecision approaches follow published step altitudes; ILS and advisory RNAV retain their respective final guidance. Existing MAP/go-around and ATC override semantics remain in place; touchdown is unchanged.

Verification uses synthetic SQLite fixtures in `Scenario.spec.ts`, motion regressions in `procedure-leg.spec.ts`, and `pnpm test:database` against the configured private source read-only. The latter audits EGLL, KJFK, RJTT, YSSY, NZAA, NSTU and NZSP, and exercises empty startup, airport search/preview, load, shared replacement, failed-load recovery, reload and scheduled traffic in headless Chrome. It does not claim that every procedure at every database airport has been flight-tested.

Format reference used for decoding: [Navigraph DFD v1 specification](https://developers.navigraph.com/docs/navigation-data/dfd-data-format).

---

Analysis date: 3 December 2026. Evidence comes from the SQLite file selected by the local `SQLITE_DB_PATH`, inspected with a read-only connection and `PRAGMA query_only=ON`, and the current repository. The database was not modified. Counts below describe this particular file, not a guarantee about future database versions.

## 1. Recommended outcome

Replace runtime reads of `data/1712` with a SQLite scenario gateway. Users select exactly one airport from the worldwide searchable database catalogue; the server builds a bounded scenario around that selection, loads its navigation dependencies, validates it, and installs it through the existing coordinated scenario-load flow.

Keep the simulation, commands, weather selection, navigation and snapshot architecture. Introduce explicit procedure metadata where the current model relies on the text-file encoding. All published runways and procedures for the selected airport must be available. Existing executor limitations are migration work to complete, not a basis for restricting the new simulation to a curated subset.

The database supplies aeronautical information, but it does **not** contain simulator scenarios, traffic schedules, operational runway status, or scenario bounds. Those remain application-owned settings. The new simulation has no legacy regional presets or implicit default airport. Airport selection and scenario construction are therefore part of this migration, rather than a direct substitution of file reads with SQL.

## 2. Database findings

### Identity and structure

- File size: 167,116,800 bytes, approximately 159.4 MiB.
- 27 tables; no indexes, views or declared primary/foreign-key constraints were found in the schema inspected.
- `PRAGMA quick_check` returned `ok`. This checks SQLite structure, not aeronautical correctness or complete reference integrity.
- `tbl_header`: version `1.15`, ARINC version `424-18`, record set `extended`, AIRAC `2205`, revision `1`, previous AIRAC `2204`, parsed `11/05/2022 - 11:25:24 UTC`.
- Raw effective-period field: `1905160622`. Decode it only after confirming the provider's format.
- This is historical data. Switching from bundled cycle 1712 to this file also changes navigation content; it is not a data-equivalent storage migration.

### Relevant inventory

| Source table | Rows | Planned role |
| --- | ---: | --- |
| `tbl_airports` | 14,906 | Airport search, scenario centres and remote traffic airports |
| `tbl_runways` | 35,749 | Directional runway thresholds, dimensions, elevations and bearings |
| `tbl_enroute_waypoints` | 75,146 | Geographic background and route dependencies |
| `tbl_terminal_waypoints` | 153,449 | Airport/procedure fixes |
| `tbl_vhfnavaids` | 7,921 | VOR/DME and related navigation facilities |
| `tbl_enroute_ndbnavaids` | 2,882 | En-route NDBs |
| `tbl_terminal_ndbnavaids` | 1,142 | Terminal NDBs |
| `tbl_enroute_airways` | 103,895 | Ordered airway points and restrictions carried by their rows |
| `tbl_sids` | 199,018 | Departure procedure segments |
| `tbl_stars` | 155,136 | Arrival procedure segments |
| `tbl_iaps` | 403,107 | Approach transitions, finals and missed procedures |
| `tbl_localizers_glideslopes` | 4,263 | ILS frequency, course, slope and station data |
| `tbl_pathpoints` | 6,774 | Procedure-specific RNAV path/threshold information |
| `tbl_holdings` | 26,741 | Published holding definitions |
| `tbl_airport_communication` | 51,039 | Optional later radio-frequency enrichment |

Other tables cover airport MSA, gates, GLS, en-route communications, FIR/UIR boundaries, controlled/restricted airspace, airway restrictions, cruising tables and grid MORA. Do not make their visualization or simulation mandatory for the first migration. Preserve a clear distinction between stored restrictions and restrictions actually enforced by the simulator.

SID records exist for 2,732 airports, STAR records for 2,096, and IAP records for 7,012. The selector must include the worldwide airport list. Airports naturally differ in published inventory; an airport with no published SID, STAR or IAP remains selectable and must show the actual absence of those records. There are 3,029 airport records south of the equator. Sampled airports include LIRF, LIRA, LIRE, EGLL, KJFK, RJTT, YSSY and NZAA.

### Sample source records (inspection evidence only)

These samples illustrate the database encoding. They do not define a scenario, default airport, preferred region or release scope.

| Airport | SID rows / distinct names | STAR rows / distinct names | IAP rows / distinct names |
| --- | ---: | ---: | ---: |
| LIRF | 853 / 49 | 599 / 62 | 277 / 17 |
| LIRA | 542 / 20 | 95 / 16 | 247 / 12 |
| LIRE | 80 / 23 | 44 / 9 | 96 / 7 |

Names count source procedure identifiers, not assembled executable routes.

LIRF has six directional runway records: `RW07`, `RW25`, `RW16L`, `RW34R`, `RW16R`, `RW34L`. The old scenery also references `16C` and `34C`, which are absent from this database's LIRF runway set. Do not recreate those runways or copy old procedure assignments into the new cycle.

`I16RY` still exists, with transitions CMP, EXAMA, SUVOK and TAQ. Its final records provide a concrete conversion fixture:

| Sequence | Fix / termination | Source description | Altitude encoding |
| --- | --- | --- | --- |
| 10 | CI16R / IF | `E  I` | `J`, altitude1 2,500, altitude2 2,500 |
| 20 | OM16R / CF | `E  F` | `H`, altitude1 2,500, altitude2 1,338; vertical angle -3° |
| 30 | RW16R / CF | `G  M` | altitude1 64; vertical angle -3° |
| 40 | unnamed / CA | `  M` | `+`, altitude1 400 |
| 60–70 | D289H, D289S, HM | subsequent missed legs | includes 2,000 and minimum 3,000 |

The runway threshold is 7 ft with a 57 ft crossing height: the final's 64 ft crossing altitude agrees. The old missed route used different fix names/courses; validate against cycle 2205 rather than requiring identical 1712 tracks.

### Important encoding and quality findings

1. **References are typed strings.** A procedure `id` can be `tbl_terminal_waypoints|LIRFLICI16R` or `tbl_runways|LIRFLIRW16R`; the target row's `id` is the part after `|`. A direct equality join of the full procedure ID to the target ID fails. `recommanded_id` and `center_id` need equivalent handling. Preserve the actual schema spelling `recommanded_*` in the SQL adapter.
2. **Identifiers are not globally unique.** En-route labels such as VP002 occur many times. Preserve source table, region/airport, source ID and coordinates; never key the worldwide catalogue by displayed fix name alone. No duplicate airport identifiers were found in this file, but validate that assumption on each supported dataset.
3. **Procedure groups have separate sequences.** SID/STAR route types include `1`–`6`; approach transitions use `A`, ILS finals use `I`, and sampled RNAV finals use `R`. Other IAP types also exist. These codes are not interchangeable with the text gateway's `type_number` conventions, where RNAV finals use `G`.
4. **Altitude encoding needs a real decoder.** Observed descriptions include null, `+`, `-`, `B`, and IAP-specific `G/H/I/J`. Null can accompany an actual altitude. For I16RY's FAF, blindly taking `altitude1` would use 2,500 instead of the observed glide-related 1,338 value. Verify provider semantics before selecting which value drives each constraint and vertical path.
5. **Fixed-position markers matter.** Preserve spaces in `waypoint_description_code`; `G  M` and `  M` are not the same marker. Do not split final/missed legs by searching for any occurrence of `M`. The supplied schema has no explicit `mapFixPos` column.
6. **Distance and time are distinct.** Among IAP HM rows, 10,431 use `distance_time=D` and 14,768 use `T`; observed values are 2–12 and 1–4 respectively. The current executor expects holding leg distance in NM. Time-coded holds cannot be passed through as distances.
7. **Not every leg is executable.** The current guidance supports IF, TF, DF, CF, CA, VA, VM and HM. Source data also has AF, RF, CI, VI, CD, FD, FA, FC, FM, HA, HF, CR, VD, VR and PI. Some of these are not even in the current `StepType` enum. Preserve all source codes and extend execution support for the published procedures; during development, report unimplemented behavior explicitly rather than hiding records. Such gaps block full-availability acceptance; never approximate an arc or procedure turn with a direct leg.
8. **Runway data is mostly populated, but exceptions exist.** All rows have non-null true/magnetic bearings, crossing height and threshold elevation. CCB6's two runway rows have width zero and fail today's runway validator. Define explicit diagnostics/exclusion rather than inventing dimensions.
9. **Angles use different frames.** LIRF RW16R has magnetic bearing 159° and true bearing 162.657°; its ILS course is magnetic 159°. The simulation's geographic bearings derive from coordinates. Importing magnetic courses unchanged would preserve an existing inconsistency and become more significant worldwide.
10. **Pathpoint units cannot be inferred from column names.** LIRF R07 has `path_point_tch=150`, `tch_units_indicator=M`, orthometric threshold height 2.1 and ellipsoid height 50.0. Confirm scaling, units and vertical datum before using these values. Ellipsoid height must not become runway elevation in feet.

### Query cost

There are no source indexes. `EXPLAIN QUERY PLAN` for airport-filtered IAP loading shows a full table scan and a temporary B-tree for ordering. On this local inspection, filtered procedure queries took roughly 7–42 ms; these are indicative warm/local observations, not end-to-end load benchmarks.

Start with bounded queries and batched dependency resolution. Do not modify the supplied DB to add indexes. Measure search latency, complete scenario loading, conversion cost and snapshot size before introducing a derived indexed cache. A derived cache, if needed, must be application-owned and keyed by source fingerprint/schema/cycle.

## 3. Current integration points

| Area | Current behavior | Planned change |
| --- | --- | --- |
| `src/config/index.ts` | Loads dotenv and validates an explicit environment schema; no SQLite path entry | Validate and expose `SQLITE_DB_PATH` server-side |
| `src/start.ts` | Constructs the plain-text gateway directly | Construct/inject SQLite gateway and own its lifecycle |
| `src/infrastructure/navdata/sqlLiteGateway/Scenario.ts` | Placeholder returning the live context's scenario | Replace with independent candidate construction; no live-context dependency |
| `src/core/gateways/ScenarioGateway.ts` | Load by name or airport code | Add typed selection/catalogue contracts without overloading arbitrary names |
| `src/infrastructure/navdata/plainTextGateway/Scenario.ts` | Reads `data/scenery.txt`, then airports, fixes, navaids, airways and per-airport procedures from `data/1712` | Retain only as an explicit legacy/testing adapter during rollout |
| `src/core/usecases/LoadScenario.ts` | Defaults to ROME; builds candidate outside mutation queue, then installs through Coordinator | Remove the ROME default; preserve ordered loading, validation and atomic installation for exactly one airport |
| `src/core/usecases/HandleCommand.ts` | `!LS` / `!LOADSCENARIO` passes one name argument | Require one airport identifier; remove regional preset aliases and implicit defaults |
| `resources/js/workspace/panels.ts` | Hard-coded “Load ROME” action | Search/select/preview/load scenario UI |
| `src/shared/protocol.ts`, `src/core/snapshots.ts` | Source-independent scenario snapshots with approach availability | Add typed catalogue/selection responses, data-cycle metadata and diagnostics |
| `src/core/navigation/approach.ts` | FAF detection reads `sourceFields` at a text-specific array position | Read explicit normalized FAF/MAP metadata; keep legacy decoding in the text adapter |
| `src/core/traffic.ts` | Fixed seven-airport European remote network using 1712 coordinates | Use a bounded database-derived remote-airport pool |
| `src/core/scenario.ts`, `resources/js/graphic/view.ts` | Ordered non-wrapping bounds and linear longitude projection | Handle or explicitly reject date-line/polar selections until supported |

Existing `Scenario`, `Airport`, `Runway`, `Waypoint`, `AtsRoute` and `Step` classes remain the executable domain objects. A database-backed `Scenario.airports` contains exactly the selected simulation airport; remote traffic airports and background catalogue records remain separate. Raw database rows should not reach browser clients. Today `ScenarioSnapshot` does not transmit geographic bounds; extend it if the selector/view fitting needs them.

## 4. Scenario selection and construction

### Confirmed requirements

- Select exactly one airport from the worldwide database list. That airport is the centre of the simulation, using its published reference coordinates.
- Remove the current ROME/LIRF scenario assumptions entirely. No regional presets, multi-airport selection, implicit airport default or curated airport shortlist belongs in the new workflow.
- On initial startup, present the airport selector and wait for an explicit choice. Do not start a simulation at an automatically selected airport.
- Load all published directional runways, SIDs, STARs, approach transitions, approaches and missed procedures associated with the selected airport, including every published variant and runway applicability.
- Existing guidance limitations must be resolved to meet this requirement. Loading a procedure only to mark it permanently unavailable is not completion of the requested migration.
- Availability of published inventory is separate from the operational runway direction chosen for wind or by ATC. Keep every runway and its procedures accessible; current wind selection must not remove them from the inventory.

### Selection workflow

- Search by ICAO, IATA or airport name, select one airport, review its full published inventory, then load. Other nearby airports are background/remote traffic data only; they are not additional simulation centres.
- Preview shows the selected airport, AIRAC, all runways and procedure variants. Source-data errors and implementation gaps remain explicit diagnostics; they must not silently filter the list.
- Keep the centre at the selected airport reference coordinates even when long procedures extend beyond the initial view. A proposed 100 NM initial background-data radius is a performance/view setting only; it must never clip the selected airport's procedure inventory or dependencies.
- Loading replaces the shared simulation and clears its aircraft/traffic as it does today. Make that consequence visible before the load action. Failed search, preview, conversion or installation must preserve the current running scenario.
- Replace named-scenario command semantics with `!LS <airport ICAO>` through the same selection service. Bare `!LS` requests airport selection or returns a missing-airport error; `!LS ROME` is not a retained preset alias.

### Loading algorithm

1. Resolve exactly one selected airport against the catalogue and validate its identity/geometry. Reject ambiguous records and requests containing multiple airport selections before building.
2. Use the selected airport reference coordinates as the fixed simulation centre and calculate an initial display/background-query region around it. Keep display bounds separate from dependency completeness: procedure legs can extend outside the viewport.
3. Fetch all runway records and complete SID/STAR/IAP segment groups for the selected airport. Do not spatially clip procedure legs.
4. Resolve all referenced fixes, navaids, runway thresholds, recommended navaids and arc centres, including those outside the region. Use typed IDs and explicit coordinates as applicable; do not make a viewport-limited dictionary the reference authority.
5. Load bounded background waypoints/navaids and airway geometry. For airways, fetch ordered groups/neighbor rows needed to draw segments crossing the region, including crossings with both endpoints outside. Do not connect unrelated points simply because intermediate points were filtered away.
6. Normalize entities and compose all published procedure variants. Preserve source identity and the complete inventory. Record any execution gaps during development and complete them before full-availability acceptance.
7. Validate full runway/procedure coverage and calculate traffic eligibility and diagnostics. Validate the candidate with the domain validator; add missing checks for composed route identity, source references and declared metadata.
8. Install only after successful construction and validation, using the existing ordered load queue and Coordinator. Rebase the scheduler and broadcast a complete snapshot once. Install fresh mutable objects so weather/runway selection cannot mutate a cached candidate or source catalogue.

World coverage requires date-line handling both in SQL bounds and rendering. The current `minLon < maxLon` validator cannot represent a wrapping region. Add split longitude queries and centre-relative longitude wrapping with tests before declaring those regions supported. Treat date-line and polar support as required work for worldwide selection, with explicit development diagnostics until implemented. Do not use a regional restriction as the final release solution.

## 5. Mapping and procedure conversion

### Entity mapping

| Domain field | Source / conversion |
| --- | --- |
| Airport ICAO/name/coordinate | `tbl_airports.airport_identifier`, `airport_name`, reference latitude/longitude |
| Airport metadata | Preserve source elevation and transition values where needed; adding domain fields is explicit, not implicit conversion of altitude to a flight-level code |
| Runway name | Normalize `RW16R` to `16R`; retain original ID in provenance; handle nonstandard identifiers diagnostically |
| Runway threshold | Runway latitude/longitude; pair reciprocal rows for the opposite threshold using airport and validated runway designators |
| Runway dimensions | `runway_length`, `runway_width`; validate provider units before committing to feet contract |
| Vertical runway data | Threshold elevation and crossing height; ILS slope from associated localizer/GS row; RNAV path metadata from the actual procedure where validated |
| ILS association | Airport + normalized runway + localizer identifier, not identifier alone |
| Waypoint key/label | Stable qualified internal identity; original identifier as label; retain direct-command ambiguity detection |
| Navaid position/type/frequency | Respective VHF/NDB table; distinguish VOR and DME coordinates and confirm frequency units by facility type |
| Step geometry | Explicit waypoint coordinates or resolved typed reference; missing fix coordinates are expected for heading/altitude legs |
| Step source metadata | Preserve sequence, raw termination, reference IDs, route type, constraints, units and marker codes in typed provenance |

Do not invent an opposite threshold from the full runway length: displaced thresholds and incomplete reciprocal records require separate treatment. A missing reciprocal can remain absent where supported by the current model; invalid essential geometry makes that runway unavailable.

### Procedure identities and composition

Use source segment identity `(table, airport, procedure_identifier, route_type, transition_identifier)` and numeric `seqno` order. Reject duplicate sequence numbers within a segment unless the provider's continuation rules explicitly resolve them. Keep aircraft-category or other variant distinctions when they would otherwise collide.

SID and STAR common segments, runway transitions and en-route transitions are not independent complete clearances. Confirm the provider's meanings for route types 1–6, assemble only compatible paths in the published direction, and retain every chosen transition in the executable route identity. An example is LIRF ELKA3T: one common IF segment and separate RW07/RW25 branches, each with a fresh sequence beginning at 10. Sorting all rows for the procedure by sequence would interleave the two branches.

Handle runway applicability patterns explicitly. LIRF STARs include `RW16B` and `RW34B`, which do not name physical runway rows. Decode the provider's “both”/runway-family convention before expanding applicability; never create a runway named `16B`, and never turn an unknown transition into `ALL`.

Preserve `PROC` ambiguity handling and extend route keys/snapshots/UI selection to identify composed variants. Today's route uniqueness/key logic does not include every proposed transition/runway dimension and must be audited together with the gateway.

### Approach-specific changes

- Represent approach kind, runway association, transition, FAF index and MAP/missed boundary explicitly. Normalize database RNAV `R` to the domain's RNAV representation without treating source `G` as universally equivalent.
- Keep raw source markers for diagnostics. Decode provider-defined positions and validate them against geometry. Prefer actual runway references over guessing runway association from the procedure name; non-runway/circling approaches require explicit association and execution behavior rather than exclusion based on today's final validator.
- Replace text-array FAF detection in `supportedFinal` with normalized metadata populated by both adapters. Do not fabricate old `sourceFields` arrays to make SQLite data appear compatible.
- Decode `G/H/I/J` vertical altitude semantics and final angle signs; test I16RY's 2,500/1,338 FAF case and 64 ft threshold. Unknown encodings cannot silently degrade to “no altitude constraint”.
- Separate final and missed legs using validated markers and source order. Keep the existing automatic missed procedure at MAP, early go-around bridge, runway closure behavior and approach-versus-landing distinction.
- Preserve automatic published-profile descent, hold below the entry profile, descent reports, ATC altitude overrides, and >90° entry-turn confirmation/`CORRECTION` behavior.
- The current strict final validator requires a supported runway-threshold MAP and complete final/missed geometry. Extend that boundary as needed for the published approach inventory, including missed-leg execution. Unsupported missed legs are an implementation gap to resolve, not grounds for dropping an approach from the completed simulation.
- Make RNAV guidance procedure-specific where needed. A single `runway.glideAngle` cannot represent every RNAV procedure to that runway. Retain the application's advisory RNAV status.

### Units, angles and unsupported capabilities

Create a documented, table-driven normalization layer. Domain motion uses feet, knots, NM and true geographic degrees. Confirm provider encodings using its format specification and controlled fixtures before implementing conversions; SQLite column types and sample magnitudes alone are insufficient evidence.

For courses, use runway true bearings where the simulator needs geographic runway headings. Preserve magnetic source courses separately. Determine a supported magnetic-to-true policy for procedure headings, localizer courses and holds: the supplied tables do not provide a complete worldwide declination model at every fix. Airport runway true-minus-magnetic offsets could be a disclosed terminal-area simulation approximation, but should not be silently applied as exact en-route corrections. Choose and test the policy before enabling affected procedures.

Map ordinary validated altitude/speed encodings to current constraints (none/exact/minimum/maximum/window). Do not use truthiness to turn null and zero into the same value. Preserve window ordering and special glide-related altitude pairs.

Time-coded holds require a distinct minutes field and guidance support as part of complete procedure availability. Converting a one-minute hold to a fixed one-NM leg is incorrect. Include time-coded holding execution in the release verification. Likewise, unknown ARINC leg codes must survive ingestion in source metadata without being forced into `StepType`; extend the domain and guidance deliberately for each required encoding before exposing it as executable.

Keep separate statuses: source loaded, domain conversion valid, lateral execution supported, vertical guidance supported, and traffic eligibility. During implementation, a route with incomplete execution support must not enter automatic flight generation. All such implementation gaps must be resolved for the final full-availability release; source-data defects remain visible and must never be disguised with invented geometry.

## 6. Database access, configuration and lifecycle

- Add `SQLITE_DB_PATH` to the validated config and expose a server-only resolved path. The current addition to `.env` alone does not connect the runtime to SQLite.
- Expand a leading `~/` explicitly: dotenv/SQLite do not perform shell tilde expansion. Resolve relative paths against a documented application root. Reject empty, missing or unreadable files without creating a new empty database.
- Use the existing `sqlite3` dependency with explicit read-only open flags, a small Promise wrapper and parameterized SQL. Do not add an ORM or another driver for this migration unless the existing driver proves unusable in the supported runtime.
- Validate required tables/columns and header version at opening. Report schema/cycle incompatibility clearly. Allow only known table names when resolving typed references; never interpolate an untrusted source table tag into SQL.
- Keep the source immutable from the application's perspective: no migrations, indexes, WAL mode changes or write pragmas on the supplied file. Use a read transaction for a consistent multi-query candidate, and do not replace the source file underneath an active connection.
- Own one explicit gateway/connection lifecycle in the application. Open before serving database-dependent requests; drain loads before closing the connection during shutdown. Inject test gateways so tests never depend on the personal local path.
- Reuse the existing load ordering and shutdown semantics. A failed candidate leaves the old scenario, generation, aircraft and radio history untouched.
- Make SQLite the explicit production source after acceptance. During migration, preserve text loading as an explicit development/test option; do not silently fall back to 1712 when database configuration or conversion fails.
- Keep database credentials/path details out of browser payloads. Deploy with an explicit readable read-only file mount/path; do not assume the developer's Downloads location exists on a server.

## 7. Traffic and frontend changes required for usable worldwide scenarios

Replace `traffic.ts`'s hard-coded EDDF/EGLL/EHAM/LEBL/LFPG/LOWW/LSZH network with a bounded, deterministic remote-airport pool from the same database. Query or cache that pool before traffic starts; no SQLite access inside simulation ticks. Prefer geographically relevant candidates across bearing sectors, exclude the selected simulation airport, and use existing executable-route direction matching. Remote airports need coordinates and identity, not full loaded terminal procedures.

Retain synthetic aircraft types, callsigns, slots, delays and weather for this migration. The database is not a real timetable, aircraft-performance source or live METAR feed. If no compatible traffic option exists, show the existing actionable inability to start traffic rather than manufacture a route. A scenario can remain useful for manual control with reduced capabilities.

Replace “Load ROME” with a single-airport worldwide selector and preview. Add bounded asynchronous catalogue requests, request IDs and stale-response handling. Only an explicit load mutates the shared scenario; search/preview must not reset it. Extend runtime protocol codecs, snapshots, reconnect handling, and any scenario-sensitive browser layout/selection state together. Keep the cycle and capability summary visible without exposing SQL or filesystem details in product flows.

## 8. Implementation sequence and acceptance gates

### Phase 1 — Prove source semantics and define contracts

Deliver schema checks, read-only catalogue queries, a conversion specification and small synthetic SQLite fixtures. Confirm route-type composition, `RWxxB`, waypoint marker positions, altitude descriptions, hold units, frequency/length scaling and course-frame policy. Audit a geographically varied set of airports, including EGLL, KJFK, RJTT and YSSY/NZAA; the inspected Italian examples are encoding fixtures only.

**Gate:** a written mapping with expected decoded legs for I16RY and representative SID/STAR branches; unresolved encodings produce explicit unsupported statuses. No “all procedures supported” claim from table counts.

### Phase 2 — Implement an independent SQLite gateway

Implement configuration/path handling, connection lifecycle, airport/runway/navaid/fix mapping, dependency closure and deterministic bounds. Add source/cycle metadata, typed diagnostics and fresh candidate construction. Preserve old file tests through injected adapters.

**Gate:** repeat loads produce equal normalized content with independent mutable objects; the selected airport and all referenced fixes resolve; malformed data and failed loads preserve the active simulation.

### Phase 3 — Compose procedures and adapt navigation metadata

Implement SID/STAR branch composition, stable variant identity, approach FAF/MAP metadata and ordinary/special constraint decoding. Update the text adapter to populate normalized metadata so executor logic no longer depends on CSV field positions. Implement time-coded holds and the additional path terminations required by the complete published procedure inventory. Establish actual flyable capability counts.

**Gate:** all published procedure variants for the selected airport are retained, correctly assembled and executable where their source data is valid. Exercise additional leg types, approaches and missed procedures across worldwide fixtures. Ambiguous references and missing source data produce precise diagnostics, not fabricated paths. Existing approach clearance/radio behaviors remain covered without privileging a legacy airport.

### Phase 4 — Add scenario selection and worldwide usability

Add catalogue search, exactly-one-airport selection and initial-view settings, preview, load requests and updated `!LS` handling. Derive remote traffic airports from SQLite. Add date-line-aware bounds/rendering and the polar-region handling needed for worldwide selection. Verify multi-client reset/reconnect behavior and radar centring.

**Gate:** startup has no preselected airport; users can select any database airport as the sole centre without editing files. Worldwide fixtures include North American, Asian, southern-hemisphere, date-line and polar cases. For each selected airport, its complete published runway/procedure inventory is available; absent source procedures are shown as absent. A radius/view change cannot remove procedures.

### Phase 5 — Switch runtime source and retire static dependencies

Make SQLite the normal source after the preceding gates. Update startup/docs and test scripts, remove runtime reliance on `data/scenery.txt` navigation data and `data/1712`, and replace 1712-specific audit expectations with source-aware fixtures. Keep only deliberately retained legacy adapter/fixture coverage. Search source, scripts, build assets and documentation for stale defaults and fixed remote coordinates before removing bundled assets.

**Gate:** the built application can search/load/start/reset/reconnect/shut down with `data/1712` absent; every remaining reference is an intentional legacy test or historical document. No production path silently needs a static text file.

## 9. Verification plan

1. **Access/config tests:** quoted `~/` and relative paths, absent database, invalid schema/header, read-only source, open/close errors, application shutdown during a pending load.
2. **Mapping fixtures:** qualified duplicate fixes, typed references with `table|id`, missing references, legitimate null geometry on heading legs, zero/null distinction, `RW16B`, reciprocal/displaced thresholds, feet/metres and frequency conversions, magnetic/true courses, positive/negative angle conventions.
3. **Composition fixtures:** repeated sequence values across distinct branches; illegal duplicates within one segment; common/runway/en-route segment assembly; category variants; precise shared-fix deduplication retaining the appropriate constraints.
4. **Approach regression:** explicit FAF/MAP metadata; I16RY altitude pair; ILS versus RNAV association; published missed path; time-coded holds; unsupported final/missed legs; above-entry calculated descent; below-entry level flight/slope capture; descent reports; >90° confirmation; correction and ATC overrides.
5. **Selection/atomicity:** bad airport, unsupported capability, excessive region, dateline/polar boundary, stale preview response, competing loads, failed candidate preserving the old scenario, correct generation/broadcast and reconnect snapshot.
6. **Worldwide integration:** use the configured private source read-only for a local capability audit of LIRF/LIRA/LIRE, EGLL, KJFK, RJTT, YSSY and NZAA. Do not require every airport to have the same capabilities. CI uses small synthetic database fixtures, not a copy of the user's database.
7. **Performance:** measure airport search, selected-preview conversion, complete load and serialization time, number of queries, entity counts and snapshot bytes. Batch lookups to avoid one full-table scan per reference. Suggested initial targets: warm search under 300 ms and a typical single-airport load with its complete procedure inventory under 2 seconds on documented development hardware; validate targets rather than asserting them from the inspection timings.
8. **Release checks:** server/client type checks, relevant unit/integration suites, built frontend, browser selection/load/radar/radio/traffic flow, and loading with the static navigation directory temporarily unavailable in an isolated test setup.

## 10. Remaining technical decisions

The single-airport worldwide selection, airport-centred simulation, removal of regional presets/defaults and availability of all published runways/procedures are confirmed requirements, not open questions.

- Set the initial background-data/view radius and resource limits without limiting the selected airport's full procedures or moving its centre.
- Obtain/identify the database provider's field specification for this schema; the header identifies a format/version but the file alone does not establish every encoding's semantics.
- Choose magnetic-to-true conversion policy and determine whether a documented terminal-area approximation satisfies the simulation's required accuracy.
- Specify execution behavior for additional leg types, time-coded holds, circling/non-threshold approaches and worldwide projection cases. These are required implementation tasks rather than optional procedure exclusions.
- Define how genuine missing or contradictory source records are reported while retaining the complete inventory. Never invent navigation data to present a broken record as executable.

The implementation record above documents the chosen technical behavior. The remaining items in this original plan are reference material for subsequent accuracy improvements; the confirmed product requirements remain unchanged.

## 11. Reproducing the inspection

Open the configured file read-only, enable query-only mode, and run metadata/count queries. Do not create indexes on the source to reproduce the timings.

```sql
PRAGMA query_only = ON;
PRAGMA quick_check;
SELECT * FROM tbl_header;
SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name;
SELECT COUNT(*) FROM tbl_airports;
SELECT route_type, COUNT(*) FROM tbl_iaps GROUP BY route_type;
SELECT path_termination, COUNT(*) FROM tbl_iaps GROUP BY path_termination;
SELECT altitude_description, COUNT(*) FROM tbl_iaps GROUP BY altitude_description;
SELECT procedure_identifier, route_type, transition_identifier, seqno,
       waypoint_identifier, waypoint_description_code, path_termination,
       altitude_description, altitude1, altitude2, vertical_angle, id
FROM tbl_iaps
WHERE airport_identifier = 'LIRF' AND procedure_identifier = 'I16RY'
ORDER BY route_type, transition_identifier, seqno;
EXPLAIN QUERY PLAN
SELECT * FROM tbl_iaps WHERE airport_identifier = 'LIRF'
ORDER BY procedure_identifier, route_type, transition_identifier, seqno;
```
