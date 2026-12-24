/* Offline support and the "new version is ready" notice.
   The service worker keeps a new version waiting until the person says to switch, so an open editor is never
   reloaded by surprise. The notice names the new version and warns before it would discard unsaved edits. */
(function () {
  const current = self.APP_VERSION;
  const tag = document.getElementById('appVersion');
  if (tag && current) tag.textContent = 'v' + current;
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;

  let reg = null, shown = null, reloading = false;
  let controlled = !!navigator.serviceWorker.controller;               // false on a first visit, until the worker takes over

  // The version the waiting worker will install, read from the live version file (never served from cache)
  async function latestVersion() {
    try {
      const text = await (await fetch('js/version.js?t=' + Date.now(), { cache: 'no-store' })).text();
      const m = text.match(/APP_VERSION\s*=\s*(\d+)/);
      return m ? +m[1] : null;
    } catch (e) { return null; }
  }

  async function offer() {
    const next = await latestVersion();
    if (next !== null && current && next <= current) return;           // nothing newer than what is running
    if (shown === (next || 'x') || sessionStorage.getItem('pdfstudio-later') === String(next)) return;
    shown = next || 'x';
    render(next);
  }

  function render(next) {
    document.getElementById('updateNotice')?.remove();
    const box = document.createElement('div');
    box.id = 'updateNotice'; box.className = 'update-notice'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
    box.innerHTML =
      '<div class="update-ver" aria-hidden="true">' + (next ? 'v' + next : 'New') + '</div>' +
      '<div class="update-text"><strong class="update-title"></strong><span class="update-sub"></span></div>' +
      '<div class="update-actions"><button type="button" class="btn-primary update-go">Update now</button>' +
      '<button type="button" class="btn-secondary update-later">Later</button></div>';
    const title = box.querySelector('.update-title'), sub = box.querySelector('.update-sub');
    const go = box.querySelector('.update-go'), later = box.querySelector('.update-later');
    title.textContent = next ? 'Version ' + next + ' is ready' : 'A new version is ready';
    const calm = () => {
      sub.textContent = (current ? 'You are on v' + current + '. ' : '') + 'Updating reloads the app.';
      go.textContent = 'Update now'; later.textContent = 'Later'; go.dataset.armed = '';
    };
    calm();
    go.addEventListener('click', () => {
      const places = unsavedPlaces();                                 // shared with the leave-the-site check in carry.js
      if (places.length && !go.dataset.armed) {                                   // unsaved edits: ask once more, plainly
        sub.textContent = 'Updating reloads the app and clears your unsaved work in ' + listNames(places) + '. Download your PDF first, or update anyway.';
        go.textContent = 'Update anyway'; later.textContent = 'Not now'; go.dataset.armed = '1';
        return;
      }
      activate();
    });
    later.addEventListener('click', () => {
      try { sessionStorage.setItem('pdfstudio-later', String(next)); } catch (e) { /* private mode */ }
      box.classList.add('leaving'); setTimeout(() => box.remove(), 220);
    });
    document.body.appendChild(box);
  }

  function activate() {
    LEAVE.agreed = true;                                               // already asked here, so the browser must not ask again
    const w = reg && reg.waiting;
    if (!w) { location.reload(); return; }
    w.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(() => { if (!reloading) location.reload(); }, 4000);   // safety net if the worker is slow to switch
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !navigator.serviceWorker.controller) return;
    if (!controlled) { controlled = true; return; }                    // first visit: this page is already the current version
    // Another tab chose to update. With unsaved work here, offer the same choice instead of reloading under it.
    if (!LEAVE.agreed && unsavedPlaces().length) { latestVersion().then(render); return; }
    LEAVE.agreed = true; reloading = true; location.reload();
  });

  function watch(r) {
    reg = r;
    if (r.waiting && navigator.serviceWorker.controller) offer();
    r.addEventListener('updatefound', () => {
      const w = r.installing; if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(); });
    });
  }
  const check = () => { if (reg && navigator.onLine) reg.update().catch(() => {}); };

  window.addEventListener('load', () => {
    // 'none': the browser also asks the server for js/version.js, which sw.js imports, so a release is noticed at once
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(watch).catch(() => {});
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('online', check);
  setInterval(check, 30 * 60 * 1000);
})();
