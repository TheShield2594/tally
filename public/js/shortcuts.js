// Single-key shortcuts can clash with speech input and are easy to hit by accident,
// so they can be turned off. The choice is about this device, so it's kept in this browser.
const KEY = 'tally-shortcuts';
let on = true;
try { on = localStorage.getItem(KEY) !== 'off'; } catch {}

export const shortcutsOn = () => on;
export function setShortcuts(value) {
  on = value;
  try { localStorage.setItem(KEY, value ? 'on' : 'off'); } catch {}
}
