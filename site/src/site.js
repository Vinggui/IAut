const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const story = document.querySelector('.story'), stage = story.querySelector('.stage');
const chapters = [...story.querySelectorAll('.chapter')], clock = story.querySelector('.clock span');
const minutes = chapters.map(({ dataset }) => { const [h, m] = dataset.time.split(':').map(Number); return (h < 12 ? h + 24 : h) * 60 + m; });
let scene;

/** 0 at the first chapter, 1 at the second, and so on. */
function progress() {
  const middle = innerHeight / 2;
  const centers = chapters.map((chapter) => { const box = chapter.getBoundingClientRect(); return box.top + box.height / 2; });
  const next = centers.findIndex((center) => center > middle);
  if (next === 0) return 0;
  if (next < 0) return chapters.length - 1;
  return next - 1 + (middle - centers[next - 1]) / (centers[next] - centers[next - 1]);
}

function update() {
  const at = progress(), index = Math.min(chapters.length - 2, Math.floor(at));
  const time = Math.round(minutes[index] + (minutes[index + 1] - minutes[index]) * (at - index));
  clock.textContent = `${String(Math.floor(time / 60) % 24).padStart(2, '0')}:${String(time % 60).padStart(2, '0')}`;
  const morning = at > chapters.length - 1.5;
  stage.classList.toggle('morning', morning);
  scene?.moveTo(at);
}
let waiting = false;
addEventListener('scroll', () => {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => { waiting = false; update(); });
}, { passive: true });
addEventListener('resize', update);
update();

// The 3D library is only fetched after the text is on screen. Without WebGL the picture stays.
import('./scene.js').then(({ createScene }) => createScene(stage, { still })).then((ready) => {
  scene = ready;
  stage.classList.add('ready');
  update();
}).catch((error) => console.warn('IAut: showing a picture instead of the 3D house.', error));

const tabs = [...document.querySelectorAll('[role=tab]')];
function choose(tab, focus) {
  for (const item of tabs) {
    const chosen = item === tab;
    item.setAttribute('aria-selected', chosen);
    item.tabIndex = chosen ? 0 : -1;
    document.getElementById(item.getAttribute('aria-controls')).hidden = !chosen;
  }
  if (focus) tab.focus();
}
for (const [i, tab] of tabs.entries()) {
  tab.onclick = () => choose(tab);
  tab.onkeydown = (event) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    choose(tabs[(i + step + tabs.length) % tabs.length], true);
  };
}

const filters = [...document.querySelectorAll('.filters button')], empty = document.querySelector('[data-empty]');
const rows = [...document.querySelectorAll('.registry li')];
empty.hidden = true;
for (const filter of filters) {
  filter.onclick = () => {
    for (const item of filters) item.setAttribute('aria-pressed', item === filter);
    for (const row of rows) row.hidden = !!filter.dataset.group && row.dataset.group !== filter.dataset.group;
    empty.hidden = rows.some((row) => !row.hidden);
  };
}
