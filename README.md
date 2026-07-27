# ModuLab — a modular synthesiser and step sequencer

A proof of concept built on the Web Audio API in TypeScript, with no runtime
dependencies. It plays: three synthesis engines, four effects, a sample-accurate
sequencer, a music-theory layer, and a versioned save format.

The brief asked for a durable, modular foundation rather than a demo, so the interesting
part of this repository is not the feature list — it is where the seams are, and why they
are there. This README covers both.

```
npm install
npm run dev        # http://localhost:5173 — press Play, or Space
```

An `AudioContext` starts suspended until a user gesture, so nothing plays until you
click. That is a browser policy, not a bug.

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload |
| `npm run build` | Type-check, then bundle to `dist/` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Run the suite once |
| `npm run test:watch` | Watch mode |

---

## Layout

```
src/
  core/        timing, units, events, registry      — no dependencies at all
  theory/      pitch, scales, chords                — depends on core
  engine/      Web Audio graph, voices, parameters  — depends on core
  modules/     instruments (poly, FM, drums)        — depends on engine
  effects/     delay, reverb, distortion, filter    — depends on engine
  sequencer/   patterns, arpeggiator                — depends on core + theory
  io/          project format, validation, migration
  ui/          the only layer that touches the DOM
  Studio.ts    composition root: wires the above together
  demo.ts      the project the app opens with
```

Dependencies point one way, inward. `core` imports nothing — not Web Audio, not the DOM,
not a single package. `sequencer` does not depend on `engine`: a pattern has no idea
whether a synthesiser, a sampler or a text log is listening. Nothing depends on `ui`.

| Layer | Lines | Files |
| --- | --- | --- |
| `core` | 1,275 | 9 |
| `engine` | 1,683 | 10 |
| `modules` | 1,084 | 4 |
| `ui` | 955 | 6 |
| `io` | 822 | 5 |
| `theory` | 745 | 4 |
| `sequencer` | 568 | 3 |
| `effects` | 516 | 5 |
| **`src` total** | **8,133** | **49** |
| **tests** | **4,364** | **19** |

374 tests, none of which need audio hardware or a browser.

---

## The decisions that shaped it

### Timing is derived, never accumulated

A sequencer that increments a position counter on every tick accumulates floating-point
error and drifts audibly away from the audio hardware within minutes. `Transport` instead
stores an *anchor* — the musical position when playback last started, plus the clock
reading at that instant — and computes the current position on demand. It therefore
cannot drift relative to its clock, and tempo changes, seeking and loop wrapping all
reduce to re-anchoring.

### Nothing is ever played "now"

JavaScript timers are wildly imprecise; `setInterval(f, 25)` may fire at 90 ms under
load. So `Scheduler` never triggers a note when it wakes up. It looks ~100 ms ahead, asks
each source "which notes fall in this window?", and hands Web Audio absolute timestamps.
The hardware plays them sample-accurately. A late wake-up eats into the safety margin; it
cannot smear the beat.

Windows are half-open and tile the timeline exactly, so every note is emitted once. Loop
support falls out of this: a loop boundary just ends a window early and the next one
resumes at the loop start. There is no special case for looping anywhere else in the
system.

### Time units are distinct types

`Seconds`, `Beats`, `Ticks`, `Bpm`, `MidiNote` and `Hertz` are branded numbers — zero
runtime cost, but the compiler refuses to substitute one for another. Passing wall-clock
time where musical time is expected does not compile. This class of bug is otherwise
found by ear, which is a slow way to find it.

### Clock and ticker are injected

Timing logic depends on `Clock` and `Ticker` *interfaces*. In the browser they are backed
by `AudioContext.currentTime` and `setInterval`; in tests they are `ManualClock` and
`ManualTicker`, which a test steps by hand. This is why the whole chain — pattern through
transport, scheduler, engine, instrument, to "an oscillator was told to start at t=0.5" —
is a deterministic assertion rather than something you listen to and hope.

### Modules describe their own parameters

Every instrument and effect declares its controls as data: id, range, default, unit,
response curve, and enumerated choices where relevant. Three things follow without any
per-module code:

- **One** UI control component renders any module, including ones added later.
- **One** serialiser persists any module, so the save format gains no fields when a
  module is added.
- Range validation happens at a single choke point. That matters more than it sounds: a
  `NaN` reaching an `AudioParam` silences the entire graph until the context is rebuilt.

Response curves are declared because frequency and time are perceived logarithmically. A
linear cutoff slider spends its upper two-thirds on a range that all sounds equally
bright.

### Everything pluggable lives in a registry

Scales, chord qualities, instruments and effects are all entries in a generic
`Registry<T>` rather than cases in a `switch`. That is the difference between a design
that is extensible and one that only claims to be — a `switch` in the middle of the
engine is exactly where extensibility quietly stops.

Registering a duplicate id throws unless replacement is explicit, and lookup failures
report the ids that *are* known. When a project references a module this build lacks, the
error says what was available.

### Randomness is seeded

`Math.random()` is used nowhere. Noise buffers, reverb impulse responses and the
arpeggiator's random mode all draw from a seeded generator, so a project sounds identical
every time it is opened — otherwise it is not really saved — and generated output can be
asserted in tests.

The arpeggiator makes this concrete. Its pitch is a pure function of the *absolute step
index* on the timeline, not of how many times it has been called. That is required by the
`NoteSource` contract (a seek can re-query a window), and it means "random" survives
saving, loading and seeking unchanged.

---

## Extending it

Each of these is a new file plus one line. No existing file changes shape.

**An instrument.** Extend `AbstractInstrument`, implement `createVoice` and
`releaseTail`, export a definition, add it to `BUILT_IN_INSTRUMENTS`. The base class
handles parameter wiring, the voice pool and teardown. `FmSynth` and `DrumKit` share no
signal-path code with `PolySynth` — only the interface — and `DrumKit` interprets pitch as
*which drum* rather than which frequency, which the contract accommodated without change.

**An effect.** Extend `AbstractEffect`, which already provides stable input/output nodes
and an equal-power wet/dry mix. `Filter.ts` is 110 lines including its documentation.

**A scale or chord.** One `defineScale`/`defineChord` call and a `register`. Every
consumer — pickers, quantiser, generative sources — picks it up by iterating the registry.

**A note source.** Implement `NoteSource`: an id, an `enabled` flag, and
`notesInWindow`. The one obligation is purity with respect to the window. A MIDI-file
reader, a Euclidean rhythm generator or a live keyboard all fit, and the scheduler cannot
tell them apart from a stored pattern.

---

## Project format

JSON, versioned, with a migration chain. Reading is **migrate → validate → apply**, in
that order, and the order is the design:

- Migrating first means the validator only ever describes one shape, instead of growing a
  conditional per historical variant.
- Validating before applying means a bad file is refused *before* any state is touched, so
  a failed load cannot leave a half-built project behind.

Each migration handles exactly one version bump, operates on raw records rather than typed
objects, and is never revised afterwards — editing one changes how already-saved files
load. A file from a newer build is refused outright rather than guessed at. A test fails
if `PROJECT_VERSION` is bumped without adding a migration.

Validation threads a path through the read, so a failure reads
`tracks[1].effects[0].parameters.feedback: expected a finite number, received "loud"`
rather than `Cannot read properties of undefined`. Non-finite values are rejected rather
than clamped: `NaN` in a file means the file is wrong, and substituting `0` would hide
that while producing a project that no longer sounds like the one saved.

Unknown modules fail the load by default — silently opening a different-sounding version
of someone's work is worse than refusing. Lenient mode recovers what it can and reports
every loss; a pattern whose track was skipped is kept, so a missing module never becomes
lost music.

---

## Testing

Two things made the suite worth writing.

**A recording fake `AudioContext`** (`tests/support/FakeAudioContext.ts`) implements only
the surface this project uses, and records what happened: which nodes were connected to
which, what automation was scheduled on each parameter, when sources were started and
stopped. Questions that would otherwise need a human listening become assertions — does
the effect chain rewire correctly when an effect is removed from the middle, does a stolen
voice really get its oscillators stopped early, does a muted track's fader reach zero.

**A shared contract suite** runs the same expectations against every instrument. Because
the three share no implementation, anything it asserts is a property of the interface
rather than of one module.

Tiling-window sweeps cover the boundary conditions that produce the worst bugs in a
sequencer — a note emitted twice, or dropped, once every few bars.

---

## Known limitations

Stated plainly, since a proof of concept that pretends to be finished is less useful than
one that knows what it is.

- **A pattern step holds one note.** Chords on a single track need several patterns. This
  is a deliberate simplification, and the drum kit exploits it, but a piano-roll editor
  would want a different model.
- **Patterns loop; there is no arrangement.** Song structure — verse, chorus, per-section
  pattern changes — has no representation.
- **No undo.** The event bus makes a command-history layer straightforward to add, but it
  does not exist.
- **Generative sources are not persisted.** The arpeggiator has no schema entry, so it
  survives a reload only because `demo.ts` rebuilds it.
- **Continuous synth parameters are sampled per voice.** Turning the cutoff affects the
  next note, not notes already sounding. This matches hardware with per-voice analogue
  circuits and costs far less, but it is not what a modern soft-synth does.
- **The UI has no unit tests.** It is thin by design and holds no state, so the tested
  layers cover the behaviour; testing it would mean adding a DOM environment for a layer
  that mostly forwards clicks. A judgement call, not an oversight.
- **Not tested outside Chromium-based browsers.** `cancelAndHoldAtTime` has a fallback for
  Firefox, but nothing has been verified there.

---

## Assignment brief

The original task, preserved:

> ## Rapid Extendable Prototyping
>
> Entwickle einen komplexen, robusten Proof of Concept (PoC) nach professionellen
> Standards. Ziel ist eine langlebige, modulare Software-Basis, die über eine einfache
> Bastelarbeit hinausgeht.
>
> Wähle ein eigenes, anspruchsvolles Thema, mit dem du dich einigermaßen auskennst (z. B.
> Simulation, Engine, Tool). Der Umfang soll ca. 2000+ Zeilen Code umfassen. Achte auf
> Wartbarkeit und Erweiterbarkeit.
>
> ## Abgabe
>
> Pushe deine Lösung in dieses Repository und warte auf Feedback im Feedback PR.
