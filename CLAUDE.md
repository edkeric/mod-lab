# CLAUDE.md

Guidance for working in this repository. See `README.md` for the reasoning behind the
architecture; this file is the operational summary.

## Commands

```bash
npm run typecheck     # tsc --noEmit — run this before claiming anything works
npm test              # 374 tests, ~1.5s, no browser or audio hardware needed
npm run test:watch
npm run dev           # Vite dev server, http://localhost:5173
npm run build         # typecheck + bundle
npx vitest run tests/core          # one directory
npx vitest run -t 'loop boundary'  # one test by name
```

`npm run typecheck` and `npm test` are both fast. Run both after any change; the strict
compiler options catch a lot before the tests do.

## What this is

ModuLab: a modular synth and step sequencer on the Web Audio API. TypeScript, Vite,
Vitest. **Zero runtime dependencies** — keep it that way unless there is a strong reason,
and say what the reason is.

It is a graded assignment judged on maintainability and extensibility, so design choices
that look over-engineered for a prototype (registries, branded units, injected clocks,
versioned save format) are the deliverable. Small, well-described commits matter because
the git history is reviewed.

## Layer rules

Dependencies point inward. Violating this is the one change most likely to be wrong:

```
core  ← theory  ← sequencer
  ↑       ↑
engine ← modules, effects
  ↑
 io, ui, Studio
```

- **`core` imports nothing.** No Web Audio, no DOM, no packages. If something needs to go
  in `core` but touches either, it belongs elsewhere — or the part that does not touch
  them belongs in `core` (this is why `createRandom` lives there).
- **`sequencer` must not import `engine`.** A pattern does not know what a sound is.
- **Only `engine` touches Web Audio. Only `ui` touches the DOM.**
- `Studio.ts` is the composition root and the only place that knows about transport,
  scheduler and engine simultaneously. New cross-layer wiring goes there, not into the
  layers being wired.

## Conventions

- **Time and pitch are branded types** (`Seconds`, `Beats`, `Ticks`, `Bpm`, `MidiNote`,
  `Hertz`). Use the constructors — `seconds()`, `beats()`, `midiNote()` — not `as`.
  Arithmetic loses the brand, so re-wrap: `seconds(a + b)`.
- **`#private` fields**, not `private`. Getters for read-only state.
- **Injected dependencies**: `AudioContext`, `Clock` and `Ticker` are always passed in,
  never constructed inside the class that uses them. This is what makes the suite
  deterministic; do not "simplify" it away.
- **Registries over switches.** Anything pluggable goes in a `Registry<T>`.
- **`dispose()` is idempotent** and unsubscribes. Every class holding a subscription needs
  one, and a UI rebuild must dispose its children.
- **Tests use `ManualClock` / `ManualTicker` and `tests/support/FakeAudioContext.ts`.**
  Never `setTimeout` in a test, and never assert with a tolerance window where an exact
  value is available.
- Comments explain *why*, and are worth writing where the reasoning is not obvious from
  the code. Do not add comments restating what the line does.

## Gotchas that have already caused bugs

- **Never play a note "now".** Schedule ahead with absolute timestamps. See the class
  comment on `Scheduler`.
- **`exponentialRampToValueAtTime` throws on a target of zero.** Ramp to `MIN_GAIN`
  (`1e-4`) instead. The fake context enforces this too.
- **Clear pending automation before starting a new envelope**, or a released note keeps
  rising to its old target. Use `cancelAndHold`.
- **Do not add float tolerances to window/loop bounds.** An earlier version used `1e-9`,
  which was larger than the error it corrected and silently dropped steps. Make loop
  bounds generous and let the exact half-open comparison decide membership.
- **`NoteSource.notesInWindow` must be pure with respect to the window.** No cursors, no
  `Math.random()`. A seek legitimately re-queries the same window. Derive everything from
  the absolute position or step index.
- **A `NaN` reaching an `AudioParam` silences the whole graph** until the context is
  rebuilt. `ParameterSet.set` rejects non-finite values; keep it that way.
- **`Transport` position is derived from an anchor, not accumulated.** Do not add a
  position field.
- **Half-open windows `[start, end)`** everywhere. A closed interval double-triggers notes
  on boundaries.

## Adding things

- **Instrument**: extend `AbstractInstrument`, implement `createVoice` + `releaseTail`,
  export a definition, add to `BUILT_IN_INSTRUMENTS` in `src/modules/index.ts`.
- **Effect**: extend `AbstractEffect` (gives stable input/output and the wet/dry mix),
  add to `BUILT_IN_EFFECTS`.
- **Scale / chord**: `defineScale` / `defineChord`, then `register` on the relevant
  registry.
- **Note source**: implement `NoteSource` and register it with `Studio.addSource`.
- **New parameter on an existing module**: just add the descriptor. Persistence and UI
  follow automatically — do not write per-module serialisation or panels.

## Changing the project format

Bumping `PROJECT_VERSION` in `src/io/schema.ts` requires a matching entry in `MIGRATIONS`
(`src/io/migrations.ts`); a test fails otherwise. Never edit an existing migration — that
changes how already-saved files load. Keep the validator in step with what the runtime
accepts, so a file that validates is guaranteed to load.

## Git

Push to `main`; that is the assignment's submission channel and the school opens its
feedback PR against it. Commit messages explain the reasoning, not just the change.
