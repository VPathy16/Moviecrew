// The bright/black theme switch, shared with the studio through localStorage.
const KEY = 'moviecrew-theme';
const root = document.documentElement;

function stored() {
  try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

function apply(theme) {
  root.dataset.theme = theme;
  const button = document.getElementById('theme-toggle');
  if (button) button.setAttribute('aria-label', theme === 'dark' ? 'Switch to the bright theme' : 'Switch to the black theme');
  // The ruler is drawn on a canvas, so it has to be asked to repaint.
  document.querySelector('.tl-scroll')?.dispatchEvent(new Event('scroll'));
}

apply(stored());
document.getElementById('theme-toggle')?.addEventListener('click', () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(KEY, theme); } catch { /* private mode: the switch still works for this visit */ }
  apply(theme);
});
