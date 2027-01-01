import { setUpTabs } from './tabs.js';

const parts = [...document.querySelectorAll('.map [data-part]')];
/** Numbers the parts of the map that the chosen example passes, in order. */
function show(flow) {
  const steps = [...flow.querySelectorAll('li')].map((step) => step.dataset.at);
  for (const part of parts) {
    const at = steps.flatMap((name, i) => (name === part.dataset.part ? [i + 1] : []));
    part.classList.toggle('on', at.length > 0);
    part.dataset.steps = at.join(', ');
  }
}
setUpTabs((tab) => { const panel = document.getElementById(tab.getAttribute('aria-controls')); if (panel.matches('.flow')) show(panel); });
show(document.querySelector('.flow:not([hidden])'));
