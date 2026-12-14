// Makes the studio installable: registers the service worker and, when the
// browser says the app can be installed, offers it once in a small bar.
(() => {
  if ('serviceWorker' in navigator) {
    addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* not a secure address: the pages still work */ }); });
  }
  const DISMISSED = 'moviecrew-install-dismissed';
  const dismissed = () => { try { return localStorage.getItem(DISMISSED) === '1'; } catch { return false; } };
  let offer = null, bar = null;

  function close(remember) {
    bar?.remove(); bar = null;
    if (remember) { try { localStorage.setItem(DISMISSED, '1'); } catch { /* private mode */ } }
  }

  function button(label, primary) {
    const el = document.createElement('button');
    el.type = 'button'; el.textContent = label;
    Object.assign(el.style, { font: 'inherit', fontWeight: '700', minHeight: '44px', padding: '8px 16px', borderRadius: '999px', cursor: 'pointer',
      border: '2px solid #17191d', background: primary ? '#f27656' : '#fbf6ee', color: '#17191d', boxShadow: 'none', margin: '0', width: 'auto' });
    return el;
  }

  function show() {
    if (bar || !offer || dismissed()) return;
    bar = document.createElement('div');
    bar.id = 'install-bar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Install MovieCrew');
    Object.assign(bar.style, { position: 'fixed', left: '12px', right: '12px', bottom: 'calc(84px + env(safe-area-inset-bottom))', zIndex: '1000', maxWidth: '460px', margin: '0 auto',
      display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px 10px 16px', borderRadius: '18px', border: '2px solid #17191d',
      background: '#ffcb47', color: '#17191d', font: '600 15px/1.3 system-ui, sans-serif', boxShadow: '0 4px 0 #17191d' });
    const text = document.createElement('span');
    text.textContent = 'Install MovieCrew on this device'; text.style.flex = '1';
    const install = button('Install', true), later = button('Not now', false);
    install.onclick = async () => {
      const prompt = offer; offer = null; close(false);
      prompt.prompt();
      try { await prompt.userChoice; } catch { /* closed */ }
    };
    later.onclick = () => close(true);
    bar.append(text, install, later);
    document.body.append(bar);
  }

  addEventListener('beforeinstallprompt', event => { event.preventDefault(); offer = event; show(); });
  addEventListener('appinstalled', () => { offer = null; close(true); });
})();
