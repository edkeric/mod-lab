/**
 * The whole application view.
 *
 * Assembles a {@link TransportBar}, one section per track — mixer controls plus generic
 * panels for the instrument and each effect — and a grid for every pattern. Everything
 * except the animated readouts is rebuilt from the studio's current contents, so
 * loading a project needs no incremental diffing: {@link rebuild} and the view matches.
 *
 * Rebuilding wholesale is the right trade here. The alternative earns its complexity
 * when a view has many elements and frequent partial updates; this one has a few dozen
 * elements and rebuilds on project load. What it does need is careful teardown, since
 * every panel and grid holds an event subscription — hence {@link #disposeChildren}.
 *
 * A single animation frame drives the position readout and the step playheads. Those are
 * continuous quantities; publishing them as events would mean sixty events a second.
 */

import { midiNote, type MidiNote } from '@/core';
import type { Effect, Track } from '@/engine';
import type { Pattern } from '@/sequencer';
import type { Studio } from '@/Studio';

import { button, clear, el, formatNumber } from './dom';
import { ParameterPanel } from './ParameterPanel';
import { PatternGrid } from './PatternGrid';
import { TransportBar } from './TransportBar';

export class StudioView {
  readonly #studio: Studio;
  readonly #mount: HTMLElement;
  readonly #body: HTMLElement;
  readonly #transportBar: TransportBar;

  readonly #panels: ParameterPanel[] = [];
  readonly #grids: { pattern: Pattern; grid: PatternGrid }[] = [];
  readonly #unsubscribe: (() => void)[] = [];

  #frame: number | undefined;

  constructor(studio: Studio, mount: HTMLElement) {
    this.#studio = studio;
    this.#mount = mount;

    this.#transportBar = new TransportBar(studio, () => {
      this.rebuild();
    });
    this.#body = el('main', { className: 'body' });

    clear(mount);
    mount.append(this.#transportBar.element, this.#body);

    // A source added or removed changes which grids exist.
    this.#unsubscribe.push(
      studio.events.on('studio:sourceAdded', () => {
        this.rebuild();
      }),
      studio.events.on('studio:sourceRemoved', () => {
        this.rebuild();
      }),
      studio.engine.events.on('engine:trackAdded', () => {
        this.rebuild();
      }),
      studio.engine.events.on('engine:trackRemoved', () => {
        this.rebuild();
      }),
    );

    this.rebuild();
  }

  /** Rebuilds every track section and pattern grid from the studio's contents. */
  rebuild(): void {
    this.#disposeChildren();
    clear(this.#body);

    if (this.#studio.engine.tracks.length === 0) {
      this.#body.append(
        el('p', { className: 'empty', text: 'No tracks. Load a project to get started.' }),
      );
      return;
    }

    for (const track of this.#studio.engine.tracks) {
      this.#body.append(this.#buildTrackSection(track));
    }
  }

  /** Starts the animation frame driving playheads and the position readout. */
  start(): void {
    if (this.#frame !== undefined) {
      return;
    }

    const tick = (): void => {
      this.#refresh();
      this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.#frame !== undefined) {
      cancelAnimationFrame(this.#frame);
      this.#frame = undefined;
    }
  }

  dispose(): void {
    this.stop();
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    this.#unsubscribe.length = 0;
    this.#transportBar.dispose();
    this.#disposeChildren();
    clear(this.#mount);
  }

  /** One frame: position readout, then each grid's playhead. */
  #refresh(): void {
    this.#transportBar.refresh();

    const playing = this.#studio.isPlaying;
    const position = this.#studio.transport.position;

    for (const { pattern, grid } of this.#grids) {
      if (!playing) {
        grid.setPlayhead(undefined);
        continue;
      }
      // Patterns loop independently of the transport, so each one's playhead is its own
      // position modulo its own length.
      const withinPattern = ((position % pattern.lengthBeats) + pattern.lengthBeats) %
        pattern.lengthBeats;
      grid.setPlayhead(Math.floor(withinPattern * pattern.stepsPerBeat));
    }
  }

  #buildTrackSection(track: Track): HTMLElement {
    const patterns = this.#studio.patterns.filter((pattern) => pattern.trackId === track.id);

    const grids = el('div', { className: 'grids' });
    for (const pattern of patterns) {
      const pitch = derivePitch(pattern);
      const grid = new PatternGrid(pattern, { pitch, label: pattern.name });
      this.#grids.push({ pattern, grid });
      grids.append(grid.element);
    }
    if (patterns.length === 0) {
      grids.append(el('p', { className: 'empty', text: 'No patterns on this track.' }));
    }

    const instrumentPanel = new ParameterPanel(
      track.instrument.parameters,
      `${track.instrument.definitionId}`,
    );
    this.#panels.push(instrumentPanel);

    const panels = el('div', { className: 'panels', children: [instrumentPanel.element] });
    for (const effect of track.effects.effects) {
      panels.append(this.#buildEffectPanel(track, effect));
    }

    return el('section', {
      className: 'track',
      children: [
        this.#buildTrackHeader(track),
        grids,
        el('details', {
          className: 'sound',
          children: [el('summary', { text: 'Sound' }), panels],
        }),
      ],
    });
  }

  #buildTrackHeader(track: Track): HTMLElement {
    const mute = button(
      'M',
      () => {
        track.setMuted(!track.muted);
        mute.classList.toggle('active', track.muted);
      },
      { className: `toggle${track.muted ? ' active' : ''}`, title: 'Mute' },
    );

    const solo = button(
      'S',
      () => {
        const soloed = this.#studio.engine.soloedTrackIds.includes(track.id);
        this.#studio.engine.setSolo(track.id, !soloed);
        // Solo suppresses other tracks, so every header's state may have changed.
        this.rebuild();
      },
      {
        className: `toggle${this.#studio.engine.soloedTrackIds.includes(track.id) ? ' active' : ''}`,
        title: 'Solo',
      },
    );

    const volume = el('input', {
      className: 'param-slider',
      attrs: { type: 'range', min: '-40', max: '6', step: '0.5' },
    });
    volume.valueAsNumber = track.volumeDb;
    const volumeReadout = el('span', {
      className: 'param-value',
      text: formatNumber(track.volumeDb, 'dB'),
    });
    volume.addEventListener('input', () => {
      track.setVolumeDb(volume.valueAsNumber);
      volumeReadout.textContent = formatNumber(track.volumeDb, 'dB');
    });

    const pan = el('input', {
      className: 'param-slider narrow',
      attrs: { type: 'range', min: '-1', max: '1', step: '0.01' },
    });
    pan.valueAsNumber = track.pan;
    pan.addEventListener('input', () => {
      track.setPan(pan.valueAsNumber);
    });

    return el('div', {
      className: 'track-header',
      children: [
        el('h3', { className: 'track-name', text: track.name }),
        mute,
        solo,
        el('span', { className: 'field', children: [el('label', { text: 'Vol' }), volume, volumeReadout] }),
        el('span', { className: 'field', children: [el('label', { text: 'Pan' }), pan] }),
      ],
    });
  }

  #buildEffectPanel(track: Track, effect: Effect): HTMLElement {
    const panel = new ParameterPanel(effect.parameters, effect.definitionId);
    this.#panels.push(panel);

    const remove = button(
      '×',
      () => {
        track.removeEffect(effect.id);
        this.rebuild();
      },
      { className: 'remove', title: `Remove ${effect.definitionId}` },
    );

    panel.element.classList.add('effect');
    panel.element.append(remove);
    return panel.element;
  }

  /**
   * Releases every child view's subscriptions.
   *
   * Without this, each rebuild would leave the previous panels listening to their
   * modules — the leak that makes a long-lived audio application gradually slow down.
   */
  #disposeChildren(): void {
    for (const panel of this.#panels) {
      panel.dispose();
    }
    this.#panels.length = 0;

    for (const { grid } of this.#grids) {
      grid.dispose();
    }
    this.#grids.length = 0;
  }
}

/**
 * Chooses the pitch a grid writes into new steps.
 *
 * Taken from the pattern's first existing note, so a loaded project keeps editing the
 * sound it already contains — a drum pattern of hi-hats stays hi-hats. Falls back to
 * middle C for an empty pattern.
 */
function derivePitch(pattern: Pattern): MidiNote {
  for (const step of pattern.steps) {
    if (step) {
      return step.pitch;
    }
  }
  return midiNote(60);
}
