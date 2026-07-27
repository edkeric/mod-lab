/**
 * ModuLab — application entry point.
 *
 * This file is deliberately thin: it only wires the audio engine to the UI.
 * All behaviour lives in the modules under `src/`, so the engine can be reused
 * headlessly (tests, CLI, a different front end) without dragging in the DOM.
 */

const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('ModuLab: mount point #app not found in index.html');
}

app.textContent = 'ModuLab — engine bootstrapping…';
