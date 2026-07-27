/**
 * ModuLab — application entry point.
 *
 * Deliberately short. Its whole job is composition: register the built-in modules,
 * create the audio context, build a studio, load the demo, mount the view. Every
 * decision of consequence has already been made in a layer that can be tested without a
 * browser.
 *
 * The one browser-specific concern that has to live here is the autoplay policy: an
 * `AudioContext` starts suspended and may only be resumed from a user gesture. That is
 * why `Studio.play()` is async and why nothing tries to start playback on load — a page
 * that appeared to be playing while producing silence would be the most confusing
 * possible first impression.
 */

import { registerBuiltInEffects } from '@/effects';
import { registerBuiltInInstruments } from '@/modules';
import { Studio } from '@/Studio';
import { requireElement, StudioView } from '@/ui';

import { buildDemoProject } from './demo';
import './ui/styles.css';

// Populate the registries before anything can reference a module by id.
registerBuiltInInstruments();
registerBuiltInEffects();

const studio = new Studio({ context: new AudioContext(), name: 'ModuLab Demo' });
buildDemoProject(studio);

const view = new StudioView(studio, requireElement<HTMLElement>('#app'));
view.start();

/**
 * Space toggles playback, as it does in every DAW.
 *
 * Ignored while a control has focus, so typing a tempo or dragging a slider is not
 * interrupted by the transport starting.
 */
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat) {
    return;
  }

  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) {
    return;
  }

  event.preventDefault();
  if (studio.isPlaying) {
    studio.pause();
  } else {
    void studio.play();
  }
});

// Release the audio graph on navigation. Browsers limit how many contexts a page may
// create, and a reload that leaves one running eventually exhausts that budget.
window.addEventListener('pagehide', () => {
  view.dispose();
  studio.dispose();
});

// Exposed for exploration from the console — the fastest way to try out the API by hand.
Object.assign(globalThis, { modulab: { studio, view } });
