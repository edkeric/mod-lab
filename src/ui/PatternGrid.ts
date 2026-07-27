/**
 * A clickable step grid for one {@link Pattern}.
 *
 * One grid is one row, because a {@link Pattern} step holds a single note. That is a
 * real constraint of the model rather than of this view, and it has a pleasant
 * consequence: a drum part is built from several monophonic patterns on one track — a
 * kick pattern, a snare pattern, a hat pattern — which is also how it demonstrates that
 * a track happily accepts any number of note sources.
 *
 * The grid never polls the pattern. It subscribes to `pattern:step`, so a change made
 * by loading a project or by another view is reflected here without the two views
 * knowing about each other.
 */

import type { MidiNote } from '@/core';
import type { Pattern } from '@/sequencer';
import { noteName } from '@/theory';

import { button, el } from './dom';

export interface PatternGridOptions {
  /** Pitch written into a step when the user switches it on. */
  readonly pitch: MidiNote;
  /** Row label. Defaults to the pattern's name. */
  readonly label?: string;
  readonly velocity?: number;
}

export class PatternGrid {
  readonly element: HTMLElement;

  readonly #pattern: Pattern;
  readonly #pitch: MidiNote;
  readonly #velocity: number;
  readonly #cells: HTMLButtonElement[] = [];
  readonly #unsubscribe: (() => void)[] = [];

  #playhead: number | undefined;

  constructor(pattern: Pattern, options: PatternGridOptions) {
    this.#pattern = pattern;
    this.#pitch = options.pitch;
    this.#velocity = options.velocity ?? 0.85;

    const label = el('span', {
      className: 'grid-label',
      text: options.label ?? pattern.name,
      title: `${pattern.id} · writes ${noteName(options.pitch)}`,
    });

    const toggle = button(
      pattern.enabled ? 'on' : 'off',
      () => {
        pattern.setEnabled(!pattern.enabled);
      },
      { className: 'grid-enable' },
    );

    const cells = el('div', { className: 'grid-cells' });
    for (let index = 0; index < pattern.stepCount; index += 1) {
      const cell = this.#buildCell(index);
      this.#cells.push(cell);
      cells.append(cell);
    }

    this.element = el('div', { className: 'grid', children: [label, toggle, cells] });

    this.#unsubscribe.push(
      pattern.events.on('pattern:step', ({ index, step }) => {
        this.#cells[index]?.classList.toggle('on', step !== undefined);
      }),
      pattern.events.on('pattern:enabled', ({ enabled }) => {
        toggle.textContent = enabled ? 'on' : 'off';
        this.element.classList.toggle('disabled', !enabled);
      }),
    );

    this.element.classList.toggle('disabled', !pattern.enabled);
  }

  /**
   * Highlights the step currently sounding, or clears it when `undefined`.
   *
   * Only the two cells that change are touched. Rewriting every cell each frame would
   * be 16 or 64 DOM writes per frame for one visual change.
   */
  setPlayhead(step: number | undefined): void {
    if (step === this.#playhead) {
      return;
    }
    if (this.#playhead !== undefined) {
      this.#cells[this.#playhead]?.classList.remove('playing');
    }
    if (step !== undefined) {
      this.#cells[step]?.classList.add('playing');
    }
    this.#playhead = step;
  }

  dispose(): void {
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    this.#unsubscribe.length = 0;
    this.element.remove();
  }

  #buildCell(index: number): HTMLButtonElement {
    // Mark the first step of each beat, so a 16-step bar is readable at a glance.
    const isDownbeat = index % this.#pattern.stepsPerBeat === 0;

    const cell = button(
      '',
      () => {
        this.#pattern.toggleStep(index, { pitch: this.#pitch, velocity: this.#velocity });
      },
      {
        className: `cell${isDownbeat ? ' downbeat' : ''}`,
        title: `Step ${index + 1}`,
      },
    );

    cell.classList.toggle('on', this.#pattern.getStep(index) !== undefined);
    return cell;
  }
}
