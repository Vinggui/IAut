/** Makes every tab list on the page work, with the arrow keys too. */
export function setUpTabs(chosen = () => {}) {
  for (const list of document.querySelectorAll('[role=tablist]')) {
    const tabs = [...list.querySelectorAll('[role=tab]')];
    const choose = (tab, focus) => {
      for (const item of tabs) {
        item.setAttribute('aria-selected', item === tab);
        item.tabIndex = item === tab ? 0 : -1;
        document.getElementById(item.getAttribute('aria-controls')).hidden = item !== tab;
      }
      if (focus) tab.focus();
      chosen(tab);
    };
    for (const [i, tab] of tabs.entries()) {
      tab.onclick = () => choose(tab);
      tab.onkeydown = (event) => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        choose(tabs[(i + step + tabs.length) % tabs.length], true);
      };
    }
  }
}
