/**
 * Transport controls: play, tempo, loop, master level, save and load.
 *
 * All state lives in the {@link Studio}; this only issues commands and reflects what
 * comes back. The position readout is the sole exception and is driven by
 * {@link refresh} from the view's animation frame, because musical position is a
 * continuous quantity — announcing it as an event would mean sixty events a second for
 * a piece of text.
 */

import { beats, MAX_BPM, MIN_BPM } from '@/core';
import { loadProject, parseProject, stringifyProject, ProjectValidationError } from '@/io';
import type { Studio } from '@/Studio';

import { button, downloadText, el, formatNumber, pickTextFile } from './dom';

/** Loop length offered by the loop button, in beats. One bar of 4/4. */
const LOOP_BARS = 4;

export class TransportBar {
  readonly element: HTMLElement;

  readonly #studio: Studio;
  readonly #position: HTMLElement;
  readonly #status: HTMLElement;
  readonly #playButton: HTMLButtonElement;
  readonly #loopButton: HTMLButtonElement;
  readonly #tempoInput: HTMLInputElement;
  readonly #unsubscribe: (() => void)[] = [];

  /** Called after a project is loaded, so the view can rebuild itself. */
  readonly #onProjectLoaded: () => void;

  constructor(studio: Studio, onProjectLoaded: () => void) {
    this.#studio = studio;
    this.#onProjectLoaded = onProjectLoaded;

    this.#playButton = button('▶ Play', () => {
      void this.#togglePlay();
    }, { className: 'primary' });

    this.#loopButton = button('Loop', () => {
      this.#toggleLoop();
    });

    this.#tempoInput = this.#buildTempoInput();
    this.#position = el('span', { className: 'readout', text: '1 . 1' });
    this.#status = el('span', { className: 'status' });

    this.element = el('header', {
      className: 'transport',
      children: [
        el('h1', { className: 'brand', text: 'ModuLab' }),
        this.#playButton,
        button('■ Stop', () => {
          this.#studio.stop();
          this.#syncPlayButton();
        }),
        this.#loopButton,
        el('span', { className: 'field', children: [el('label', { text: 'BPM' }), this.#tempoInput] }),
        el('span', {
          className: 'field',
          children: [el('label', { text: 'Master' }), this.#buildMasterSlider()],
        }),
        this.#position,
        el('span', { className: 'spacer' }),
        button('Save', () => {
          this.#save();
        }),
        button('Load', () => {
          void this.#load();
        }),
        button('Panic', () => {
          this.#studio.panic();
        }, { title: 'Silence everything immediately' }),
        this.#status,
      ],
    });

    this.#unsubscribe.push(
      studio.transport.events.on('transport:tempo', ({ bpm }) => {
        // Reflect a tempo set from anywhere else — loading a project, for instance.
        if (document.activeElement !== this.#tempoInput) {
          this.#tempoInput.valueAsNumber = bpm;
        }
      }),
      studio.transport.events.on('transport:loop', ({ loop }) => {
        this.#loopButton.classList.toggle('active', loop !== undefined);
      }),
    );

    this.#syncPlayButton();
  }

  /**
   * Updates the continuously changing readouts. Called once per animation frame.
   *
   * The play button is synced here too, not only on click, so it stays correct when the
   * transport is driven from somewhere else — the space-bar shortcut, or a script in the
   * console. Both writes are guarded, so an idle frame touches no DOM.
   */
  refresh(): void {
    const { bar, beat } = this.#studio.transport.toBarBeatTick();
    const text = `${bar} . ${beat}`;
    if (this.#position.textContent !== text) {
      this.#position.textContent = text;
    }
    this.#syncPlayButton();
  }

  dispose(): void {
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    this.#unsubscribe.length = 0;
  }

  /**
   * Starts or pauses playback.
   *
   * `play()` is async because it resumes the audio context, which browsers only permit
   * from a user gesture — this click is that gesture.
   */
  async #togglePlay(): Promise<void> {
    if (this.#studio.isPlaying) {
      this.#studio.pause();
    } else {
      await this.#studio.play();
    }
    this.#syncPlayButton();
  }

  #syncPlayButton(): void {
    const playing = this.#studio.isPlaying;
    const label = playing ? '❙❙ Pause' : '▶ Play';
    if (this.#playButton.textContent !== label) {
      this.#playButton.textContent = label;
      this.#playButton.classList.toggle('active', playing);
    }
  }

  #toggleLoop(): void {
    const { transport } = this.#studio;
    transport.setLoop(
      transport.loop ? undefined : { start: beats(0), end: beats(LOOP_BARS * transport.beatsPerBar) },
    );
  }

  #buildTempoInput(): HTMLInputElement {
    const input = el('input', {
      className: 'tempo',
      attrs: { type: 'number', min: String(MIN_BPM), max: String(MAX_BPM), step: '1' },
    });
    input.valueAsNumber = this.#studio.transport.bpm;

    input.addEventListener('change', () => {
      this.#studio.transport.setBpm(input.valueAsNumber);
      // The transport clamps; show what was actually applied rather than what was typed.
      input.valueAsNumber = this.#studio.transport.bpm;
    });

    return input;
  }

  #buildMasterSlider(): HTMLInputElement {
    const input = el('input', {
      className: 'param-slider',
      attrs: { type: 'range', min: '-60', max: '6', step: '0.5' },
    });
    input.valueAsNumber = this.#studio.engine.masterVolumeDb;

    input.addEventListener('input', () => {
      this.#studio.engine.setMasterVolumeDb(input.valueAsNumber);
      this.#note(`Master ${formatNumber(input.valueAsNumber, 'dB')}`);
    });

    return input;
  }

  #save(): void {
    const name = this.#studio.name.replace(/[^\w-]+/g, '-').toLowerCase();
    downloadText(`${name || 'project'}.modulab.json`, stringifyProject(this.#studio));
    this.#note('Project saved');
  }

  /**
   * Loads a project file.
   *
   * Failures are reported in the status line rather than thrown at the console: an
   * invalid file is an ordinary event, and {@link ProjectValidationError} already carries
   * the exact path of the problem, which is the useful part to show.
   */
  async #load(): Promise<void> {
    const text = await pickTextFile();
    if (text === undefined) {
      return;
    }

    try {
      const report = loadProject(this.#studio, parseProject(text), { lenient: true });
      this.#onProjectLoaded();
      this.#note(
        report.warnings.length > 0
          ? `Loaded "${report.name}" with ${report.warnings.length} warning(s)`
          : `Loaded "${report.name}"`,
      );
      if (report.warnings.length > 0) {
        console.warn('[ModuLab] project loaded with warnings:', report.warnings);
      }
    } catch (error) {
      const message =
        error instanceof ProjectValidationError
          ? `Invalid project — ${error.message}`
          : `Could not load: ${error instanceof Error ? error.message : 'unknown error'}`;
      this.#note(message, true);
      console.error('[ModuLab] load failed:', error);
    }
  }

  /** Shows a transient message in the status line. */
  #note(message: string, isError = false): void {
    this.#status.textContent = message;
    this.#status.classList.toggle('error', isError);
  }
}
