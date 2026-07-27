/**
 * A control panel generated from a module's parameter descriptors.
 *
 * This is where the self-describing parameter system pays off. There is no
 * `PolySynthPanel`, no `DelayPanel`, and no `switch` on module type — this one class
 * renders any {@link ParameterSet}, including one belonging to a module written years
 * from now by someone else. Adding a synth means writing the synth.
 *
 * Two details that make the controls feel right rather than merely work:
 *
 * - **Sliders operate in normalised space.** A parameter declared `exponential` (cutoff,
 *   time) is driven through `setNormalized`, so the control's travel matches how the ear
 *   hears the quantity. A linear cutoff slider spends its upper two thirds on a range
 *   that all sounds equally bright.
 * - **The panel follows the parameter, not the other way round.** It subscribes to
 *   `parameter:change`, so a value altered by loading a project, by automation, or by
 *   another view updates here too. A panel that only wrote and never listened would go
 *   stale the first time anything else touched the module.
 */

import type { ParameterDescriptor, ParameterSet } from '@/engine';

import { el, formatNumber } from './dom';

/** Steps a continuous slider is divided into. Fine enough to feel stepless. */
const SLIDER_RESOLUTION = 1000;

export class ParameterPanel {
  readonly element: HTMLElement;

  readonly #parameters: ParameterSet;
  readonly #readouts = new Map<string, HTMLElement>();
  readonly #inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  readonly #unsubscribe: () => void;

  constructor(parameters: ParameterSet, title?: string) {
    this.#parameters = parameters;
    this.element = el('div', { className: 'panel' });

    if (title !== undefined) {
      this.element.append(el('h4', { className: 'panel-title', text: title }));
    }

    const grid = el('div', { className: 'panel-grid' });
    for (const descriptor of parameters.descriptors) {
      grid.append(this.#buildRow(descriptor));
    }
    this.element.append(grid);

    // Keep the view in step with the model whatever changed it.
    this.#unsubscribe = parameters.events.on('parameter:change', ({ id, value }) => {
      this.#syncControl(id, value);
    });
  }

  /** Detaches the change listener. Required to avoid leaking a disposed module. */
  dispose(): void {
    this.#unsubscribe();
    this.element.remove();
  }

  #buildRow(descriptor: ParameterDescriptor): HTMLElement {
    const value = this.#parameters.get(descriptor.id);

    const readout = el('span', {
      className: 'param-value',
      text: this.#format(descriptor, value),
    });
    this.#readouts.set(descriptor.id, readout);

    const control =
      descriptor.choices === undefined
        ? this.#buildSlider(descriptor)
        : this.#buildSelect(descriptor, descriptor.choices);
    this.#inputs.set(descriptor.id, control);

    return el('label', {
      className: 'param',
      children: [
        el('span', {
          className: 'param-name',
          text: descriptor.name,
          title: `${descriptor.id} · ${formatNumber(descriptor.min)} to ${formatNumber(
            descriptor.max,
          )}${descriptor.unit === undefined ? '' : ` ${descriptor.unit}`}`,
        }),
        control,
        readout,
      ],
    });
  }

  /**
   * Builds a slider in normalised space.
   *
   * The DOM range input always spans 0–1000 regardless of the parameter's own range;
   * the mapping — and the response curve with it — is the `ParameterSet`'s business,
   * which is precisely why the panel needs no knowledge of any specific parameter.
   */
  #buildSlider(descriptor: ParameterDescriptor): HTMLInputElement {
    const input = el('input', {
      className: 'param-slider',
      attrs: {
        type: 'range',
        min: '0',
        max: String(SLIDER_RESOLUTION),
        step: '1',
      },
    });
    input.valueAsNumber = this.#parameters.getNormalized(descriptor.id) * SLIDER_RESOLUTION;

    input.addEventListener('input', () => {
      this.#parameters.setNormalized(descriptor.id, input.valueAsNumber / SLIDER_RESOLUTION);
    });

    return input;
  }

  /** Builds a menu for an enumerated parameter, whose value is still a number. */
  #buildSelect(descriptor: ParameterDescriptor, choices: readonly string[]): HTMLSelectElement {
    const select = el('select', { className: 'param-select' });

    choices.forEach((label, value) => {
      const option = el('option', { text: label, attrs: { value: String(value) } });
      select.append(option);
    });
    select.value = String(Math.round(this.#parameters.get(descriptor.id)));

    select.addEventListener('change', () => {
      this.#parameters.set(descriptor.id, Number(select.value));
    });

    return select;
  }

  /** Mirrors an external change into the control and its readout. */
  #syncControl(id: string, value: number): void {
    const descriptor = this.#parameters.descriptor(id);

    const readout = this.#readouts.get(id);
    if (readout) {
      readout.textContent = this.#format(descriptor, value);
    }

    const input = this.#inputs.get(id);
    if (!input) {
      return;
    }

    if (input instanceof HTMLSelectElement) {
      input.value = String(Math.round(value));
      return;
    }

    // Skip the write while the user is dragging this very control: assigning to a range
    // input mid-gesture fights the pointer and makes the knob stutter.
    if (document.activeElement !== input) {
      input.valueAsNumber = this.#parameters.getNormalized(id) * SLIDER_RESOLUTION;
    }
  }

  #format(descriptor: ParameterDescriptor, value: number): string {
    if (descriptor.choices !== undefined) {
      return descriptor.choices[Math.round(value)] ?? String(value);
    }
    return formatNumber(value, descriptor.unit);
  }
}
