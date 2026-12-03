# Aircraft state machine

The XState actor in `index.ts` owns all mutable flight state. `Plane` is an identity/event facade with frozen state projections. Navigation, approach, radio, clearance, responsibility, contact and lifecycle decisions execute inside this package. The old machine and timer-driven phase permissions have been removed.

Parallel regions: Vertical, Horizontal, Speed, FlightPhase, FlightProcessing, Navigation, Responsibility, Clearance, Radio. Procedure navigation has fix/altitude/manual/arc/intercept/reversal/hold states. A simulation sample traverses Guidance → Integration → Capture → Completion, integrating motion once. Numeric region modes follow actual rates/targets, including reversal by procedure or clearance events.

All domain altitudes are feet MSL, speeds knots, headings degrees, vertical rates feet/minute, and turn rates degrees/second. `GROUND`/`contact` are explicit; zero MSL does not imply ground. Runway-relative contact uses `groundElevation`. Ground deadlines, radio repetition and IDENT use simulation time and respect pause/rate/reset.

`contracts.ts` defines IFR plans, clearance revisions, finite limits, issued fallback holds and coordination packets. Local operational commands require responsibility. Off-frequency amendments use the atomic expected-revision coordination transaction. Transfer readiness and runway permissions are independent. Timed readiness cannot grant takeoff.

`engine.ts` applies typed events transactionally using a private draft; failed commands retain their prior operational state. `operations.ts` owns authority/lifecycle/background decisions. `navigation.ts`, `procedure-leg.ts` and `approach.ts` preserve the tested geometry and published leg termination logic. Their external modules only dispatch events. `radio.ts` owns request evaluation; the shared channel remains a simulation service.

`aircraft-types.ts` defines the user-approved category training profiles: A319 light, B738 medium and B787 heavy. The actor owns the selected type, rotation/minimum speeds and landing criteria; holding and rollout use that profile. Admission requires a runway suitable for both landing and takeoff; local runway clearances and scheduled traffic use the same capability checks. LAND is independent of approach authority and provides the final-speed target. Final checks use runway geometry and the training envelope; touchdown/rollout/vacated completion require landing authority. Missing authority or failed conditions execute the published missed route. The strip identifies this training profile; it does not represent published minima or certified aircraft performance.

See [the FSM plan and implementation record](../../../../docs/fsm.md) for user decisions, remaining performance/data gates and verification scope.
