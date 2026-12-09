// Runs before the page paints so dark-mode users don't see a light flash.
(function () {
  var pref = 'system';
  try { pref = localStorage.getItem('tally-theme') || 'system'; } catch (e) {}
  var dark = pref === 'dark' || (pref !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
