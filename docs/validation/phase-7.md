# Phase 7 validation — panel workspace

Validated on 2026-11-29 with Node.js 22.22.0, pnpm 10.11.0 and installed Google
Chrome on Linux. The machine-readable browser result is
[phase-7-browser.json](phase-7-browser.json).

The workspace uses the supported public [Dockview](https://dockview.dev/docs/core/overview/)
8.10.0 package and its vanilla API. Dockview manages in-window docking; application code
manages independent popup bootstrapping and ownership. No React migration or enterprise
layout package was introduced. The existing PixiJS renderer remains private to each radar.

## Reproduction

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:workspace
```

The browser script starts its own application on an ephemeral loopback port and closes it
and Chrome afterward. It never connects to a user server. Installed Chrome is required;
`CHROME_BIN` overrides the executable. The recorded run uses headed Chrome with X11.

The build includes browser type checking, production client/server compilation and 19 Jest
suites / 110 passing tests. Added regressions cover layout validation/settings/reset,
communications serialization and ordering, bounded reconnect history, and rejection of a
stale aircraft ID after simulation reset.

The browser regression exercises live strips and stable-ID commands, shared communications,
independent radar settings, repeated detach/attach, reload without an opener, exclusive
panel/writer ownership, socket reconnection, popup blocking, closed-window recovery,
explicit reopening, layout restoration, keyboard arrangement/size controls, hide/show,
duplicate main-window rejection, corrupt layout recovery, main-window closure, writer
takeover, and attaching back through an explicitly reopened main window. It also checks
that retired-window settings cannot overwrite the current owner's state and that workspace
reset leaves the backend simulation unchanged. Open application WebSockets and held locks
are inspected during repeated handoffs; browser page errors fail the run.

A detached radar's backing resolution is checked using Chrome DPR emulation alongside a
viewport change. This exercises the resize path; a physical second-monitor transition was
not tested. Dragging windows onto physical monitors remains a manual operator action.

## Screenshots

- [Default workspace](phase-7-default.png)
- [Rearranged workspace](phase-7-arranged.png)
- [Detached strips](phase-7-detached.png)

## Operational boundaries

Use HTTPS or localhost with Web Locks and BroadcastChannel in one browser profile and
origin. Each window has one direct Socket.IO connection. Simulation traffic never depends
on the opener or the layout channel. Workspace names isolate layout preferences, while all
windows still control the one backend simulation.

There is one layout writer, selected by an exclusive Web Lock. Peers check presence and
writer availability every two seconds; presence expires after ten seconds. Panel locks
fence actual renderer ownership. An unresponsive live window cannot be forcibly reclaimed:
close it, then retry recovery. Layout actions have a six-second acknowledgment timeout;
detach readiness has a twelve-second timeout. Saved detached windows reopen only through
an explicit user action. Popup blocking retains the source panel.

Communications retain at most 100 server-owned command results and clear with simulation
reset/scenario replacement. They are not synthesized pilot dialogue. Scheduled ETA/ETD,
speech, safety warnings and scoring remain later plan phases. Layout persistence does not
persist the simulation. Command acknowledgment loss still requires state review before
manual retry; this phase does not introduce automatic replay.
