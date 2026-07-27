/**
 * Minimal DOM helpers.
 *
 * The UI layer is intentionally framework-free and intentionally thin: every decision
 * worth testing lives in `core`, `engine`, `sequencer` and `io`, all of which are
 * covered without a browser. What remains here is translation — a click becomes a
 * `Studio` call, an event becomes a text update — and a few helpers are enough for
 * that.
 *
 * The trade-off is deliberate and worth stating: a framework would earn its place in
 * an application with substantial view state. This one has almost none, because the
 * engine owns the state and announces changes. Adding React here would mean shipping a
 * reconciler to update a handful of text nodes.
 */

/** Options for {@link el}. */
export interface ElementOptions {
  readonly className?: string;
  readonly text?: string;
  readonly title?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly children?: readonly Node[];
}

/**
 * Creates an element.
 *
 * `text` is assigned via `textContent`, never `innerHTML`: pattern and track names come
 * from project files, and a file should never be able to inject markup.
 */
export function el<TTag extends keyof HTMLElementTagNameMap>(
  tag: TTag,
  options: ElementOptions = {},
): HTMLElementTagNameMap[TTag] {
  const element = document.createElement(tag);

  if (options.className !== undefined) {
    element.className = options.className;
  }
  if (options.text !== undefined) {
    element.textContent = options.text;
  }
  if (options.title !== undefined) {
    element.title = options.title;
  }
  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    element.setAttribute(name, value);
  }
  for (const child of options.children ?? []) {
    element.append(child);
  }

  return element;
}

/** Creates a button with a click handler. */
export function button(
  label: string,
  onClick: () => void,
  options: ElementOptions = {},
): HTMLButtonElement {
  const element = el('button', { ...options, text: label });
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

/** Removes every child of `node`. */
export function clear(node: Node): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

/** Finds an element, throwing if it is absent — a missing mount point is a bug. */
export function requireElement<TElement extends Element>(selector: string): TElement {
  const found = document.querySelector<TElement>(selector);
  if (!found) {
    throw new Error(`Expected an element matching "${selector}"`);
  }
  return found;
}

/** Formats a number for display, trimming pointless decimals. */
export function formatNumber(value: number, unit?: string): string {
  const magnitude = Math.abs(value);
  const decimals = magnitude >= 100 ? 0 : magnitude >= 10 ? 1 : magnitude >= 1 ? 2 : 3;
  const text = value.toFixed(decimals).replace(/\.?0+$/, '');
  return unit === undefined ? text : `${text} ${unit}`;
}

/**
 * Triggers a file download of `text`.
 *
 * The object URL is revoked afterwards; without that, every save leaks the whole
 * project string for the lifetime of the page.
 */
export function downloadText(filename: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a', { attrs: { href: url, download: filename } });

  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Prompts for a file and resolves with its text, or `undefined` if cancelled. */
export async function pickTextFile(accept = '.json'): Promise<string | undefined> {
  return new Promise((resolve) => {
    const input = el('input', { attrs: { type: 'file', accept } });

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(undefined);
        return;
      }
      void file.text().then(resolve);
    });
    // Cancelling a file dialog fires no event in some browsers, so the promise may
    // simply never settle. Acceptable here: the only cost is one pending promise, and
    // the alternatives all involve guessing from window focus events.
    input.click();
  });
}
