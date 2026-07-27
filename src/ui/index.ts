/**
 * Public surface of the `ui` layer.
 *
 * The only layer that touches the DOM, and the thinnest by design. It holds no state of
 * its own: every control issues a command to the {@link Studio} and every readout
 * reflects an event coming back. That is what keeps the interesting logic in layers
 * which are covered by tests without a browser.
 */

export { ParameterPanel } from './ParameterPanel';
export { PatternGrid, type PatternGridOptions } from './PatternGrid';
export { TransportBar } from './TransportBar';
export { StudioView } from './StudioView';
export {
  button,
  clear,
  downloadText,
  el,
  formatNumber,
  pickTextFile,
  requireElement,
  type ElementOptions,
} from './dom';
