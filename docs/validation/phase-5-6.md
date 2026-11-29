# Phase 5–6 validation

Verified on 2026-11-28. The reference machine was a Linux laptop with a 12th Gen Intel Core i7-1255U (12 logical CPUs) and Intel Iris Xe graphics. Browser runs used Chrome 157; the final explicit WebGL checks used Chrome 157.0.8103.78 through ANGLE/Mesa OpenGL 4.6 on X11. These are local observations, not a hardware-independent capacity promise.

## Scenario loading

The active gateway reads files asynchronously and returns a complete candidate without access to the simulation context. Fixtures cover successful loading, repeated equivalent loads, required missing files, malformed numbers, unknown references, bounds, preserved unsupported leg encodings, reused terminal identifiers, actor shutdown/reset on successful installation, and ordered failure recovery while the mutation coordinator remains available. Socket integration verifies failed named loads preserve aircraft and generation, and successful loads publish full replacement snapshots.

ROME consistently produces 3 airports, 12 runways, 1,937 geographic fixes and 912 ATS/procedure variants. Distinct terminal fixes that reuse a name are preserved; bare ambiguous instructions fail. Procedure headers are no longer inserted twice, terminal ATS endpoints are included, CF altitude/speed fields retain their proper meaning, and source feet/knots/degrees/NM are retained. This is parser/data correctness, not complete operational RNAV guidance.

[Load measurements](navdata-report.json), using Node 22.22.0, recorded about 1.23–1.51 seconds per complete ROME load and maximum observed event-loop delays of 528–538 ms. Earlier runs measured about 0.84 seconds / 310 ms. Reads are asynchronous, but parsing the worldwide text files remains synchronous CPU work. These measurements include local machine contention and do not establish a server SLA. No cache or worker was introduced. If loading latency becomes a problem, benchmark cooperative parsing or a worker boundary against these fixtures before adding caching; atomic installation already permits that change without changing the simulation interface. The historical LONDON scenery has reversed latitude bounds and is rejected safely.

## Renderer baseline and measurements

The frozen [ROME scene](rome-baseline.json) contains the old client's 1,874 navigation objects, including its historical placeholder runway entries. It isolates rendering comparisons from Phase 5's corrected data counts. Aircraft are deterministic: 20 aircraft in a 5×4 arrangement and 500 aircraft in a 20×25 arrangement, all at 18,000 feet and 250 knots, with heading `(index * 37) % 360`. Both use labels, connectors and the existing one-minute projected speed/heading line. That line is not a history trail. Projection remains 1,500 pixels/degree with a local origin of (512,384).

The viewport was 1700×1120 CSS pixels, radar 1280×1024, DPR 1, with 80 samples per scene. Each sample timed aircraft display updates and render submission. GPU completion, compositor latency and end-to-end FPS were not measured. Creation/scene replacement was outside the timed steady-state section. The initial comparison used the connected browser's ANGLE/Mesa OpenGL ES 3.2 path; later X11 checks used the normal hardware WebGL path. See [comparison observations](comparison-report.json) and the separate [final browser report](browser-report.json).

| Renderer | 20 aircraft median / p95 | 500 aircraft median / p95 |
| --- | --- | --- |
| CreateJS baseline | 11.7 / 31.7 ms | 17.3 / 41.8 ms |
| Initial PixiJS port | 4.5 / 11.0 ms | 13.2 / 18.8 ms |

A later explicit-WebGL representative run after lifecycle fixes measured 7.9 ms median / 16.0 ms p95. The recorded representative submission work meets the 16.7 ms target; this does not guarantee 60 FPS on every device. The 500-aircraft stress scene exceeds the p95 target and is a documented capacity limit. Follow-up optimization should first avoid redrawing unchanged geometry during forced updates, then measure batching/culling and label density. Interpolation, WebGPU and simulation/network-frequency changes were not introduced. Normal runtime renders on invalidation rather than continuously forcing every aircraft to update as the benchmark does.

A separate diagnostic discovered that PixiJS 8.23's string renderer preference can select Canvas when WebGL is unavailable. That path showed sustained retained graphics in replacement tests. Production now uses `preference: ['webgl']`, with no fallback renderer. A browser lacking WebGL receives an initialization error. Software/headless/fallback measurements are not substituted for the hardware WebGL results above.

## Visual and interaction checks

The pre-migration CreateJS source was retained temporarily outside the worktree from commit `82d50edb91eb65c70fb776a69caaff60db106696`, using its own compatibility asset and the frozen scene. It was not left as a production renderer. Final comparisons cover normal and 1.5× zoom at native DPR 1 and 2:

| View | CreateJS | PixiJS |
| --- | --- | --- |
| DPR 1, 1× zoom | [reference](createjs-rome-20.png) | [current](pixi-rome-20.png) |
| DPR 1, 1.5× zoom | [reference](createjs-rome-zoom.png) | [current](pixi-rome-zoom.png) |
| DPR 2, 1× zoom | [reference](createjs-normal-dpr2.png) | [current](pixi-normal-dpr2.png) |
| DPR 2, 1.5× zoom | [reference](createjs-zoom-dpr2.png) | [current](pixi-zoom-dpr2.png) |

Captures export the radar backing canvas. CreateJS retains its fixed 1280×1024 backing buffer at DPR 2; PixiJS correctly uses 2560×2048. Geometry, aircraft heading lines, square symbols, reciprocal runway strips/extensions, waypoint types, label contents/offsets and layering were checked. Aircraft labels preserve the heading-dependent left/below versus right/above placement. Font rasterization differs; waypoint label offsets are deliberately deterministic instead of randomly changing on replacement. All symbols and labels zoom with the map, starting with the legacy 1.4× aircraft text/box size at zoom 1. [Final visual checks](visual-report.json) confirm WebGL, backing sizes and heading-dependent label offsets at both densities.

The [browser report](browser-report.json) and [post-pan/resize interaction checks](interaction-report.json) record:

- Wheel zoom preserves the world point under (600,500) to floating-point precision and remains bounded to 0.2–5.
- A captured pointer drag pans by its screen displacement; movement does not issue an aircraft selection.
- Clicking an aircraft fills `T0 ` in the command input and highlights its symbol locally.
- Resizing the host updates the renderer to 1100×850 and applies the corresponding viewport-center delta.
- Five application mount/render/dispose cycles destroy the stage, ticker and owned geometry and leave zero aircraft references. Disposal leaves a fresh canvas for subsequent WebGL initialization, including HMR/async-init races.
- No uncaught browser JavaScript exceptions occurred.

The connected automation browser and compositor screenshot path stalled during some diagnostics. Final checks used a separate task-only Chrome profile and direct backing-canvas captures. Temporary browsers/servers were cleaned up; user development servers were not used as test targets.

## Replacement resources and two browsers

[Resource checks](resources-report.json) replaced the entire frozen scene 60 times. Navigation remained at 1,874 objects, aircraft at 20 and stage event types at five. Other checks retained four layers, 20 trail/symbol/label objects, one private ticker listener and a stopped private ticker. Old owned GraphicsContexts are explicitly destroyed, private text styles are released, shared bitmap fonts survive replacement and are removed only on disposal. Released-resource hashes are compacted on full replacement.

After forced JavaScript collection, samples were approximately 33.5, 33.3 and 34.1 MB, then 34.1 MB after 35 seconds of settling. This is bounded behavior over the tested run, not a long-duration production soak test. It replaces the failed fallback-renderer observations described above.

The [two-browser production smoke test](two-browser-report.json), using isolated browser contexts and each page's real Socket.IO messages, covered load, aircraft creation, combined heading/speed/altitude commands, movement after resume, refresh, forced transport reconnection, failed named loading, successful replacement and explicit reset. Both views had the same aircraft ID and targets. Refresh/reconnect preserved it; failed loading preserved generation/aircraft; successful replacement and reset cleared both views. Browser exception collections were empty. The isolated production server log had no uncaught errors. Existing deterministic server trajectory tests remain unchanged by the renderer.

## Reproduction and remaining scope

Run `pnpm build` for both applications, browser type checking and the Jest suites. Phase 5–6 finished with 18 passing suites / 105 tests. The final graphics-only adjustments were additionally checked with `pnpm typecheck:client` and `pnpm build:assets`.

For the offline renderer fixture, run `pnpm dev:client`, open `/benchmark.html`, then use:

```js
await window.radarBenchmark.ready
await window.radarBenchmark.run(20)
await window.radarBenchmark.run(500)
```

Keep the tab foregrounded and record browser, GPU, viewport and DPR alongside new results. The entry has no backend connection and is excluded from the production HTML build. `window.radarBenchmark.canvas` exposes view/lifecycle controls for manual checks. The frozen fixture is versioned; updated production ROME data must not silently replace it in comparisons. To repeat the legacy comparison, use the recorded pre-migration commit in a separate checkout and the same fixture/aircraft coordinates, leaving the active worktree intact.

Supported runtime: WebGL-capable browsers, verified here in Chrome on Linux. Firefox/Safari/device-specific GPU behavior and long-duration memory soak testing remain additional coverage, not claimed results. No physical multi-monitor test was required at this stage. Docking/detachment, speech, autonomous pilots, full RNAV constraints, safety/scoring and ETA/ETD scheduling remain later plan phases.

API/version references used during implementation: [official versions](https://pixijs.com/versions), [Application lifecycle](https://pixijs.com/8.x/guides/components/application), [Graphics](https://pixijs.com/8.x/guides/components/scene-objects/graphics), and [pointer events](https://pixijs.com/8.x/guides/components/events). Renderer preference-array behavior and resource ownership were verified against the installed 8.23.0 source/types.
