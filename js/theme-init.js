/* Runs before first paint so the page never flashes the wrong theme. */
(function () {
  // A link straight to a tool: keep the home page out of sight until the tool opens (see js/nav.js)
  if (location.hash.length > 1 && location.hash !== '#tools') document.documentElement.dataset.opening = '';
  try {
    var t = localStorage.getItem('pdfstudio-theme');
    if (!t) t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {}
})();
