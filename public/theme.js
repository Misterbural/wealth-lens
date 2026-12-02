// Bouton clair/sombre du header, partagé par toutes les pages.
// Sans choix enregistré, la page suit le thème du système ; un clic bascule
// vers l'autre thème et le mémorise. Les pages redessinent leurs graphiques
// sur l'événement « themechange » émis sur window.

const media = window.matchMedia('(prefers-color-scheme: dark)');
const button = document.getElementById('theme-toggle');

function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t === 'light' || t === 'dark') return t;
  return media.matches ? 'dark' : 'light';
}

function render() {
  if (!button) return;
  const dark = currentTheme() === 'dark';
  button.setAttribute('aria-pressed', String(dark));
  const fr = document.documentElement.lang === 'fr';
  const label = dark ? (fr ? 'Passer en mode clair' : 'Switch to light mode') : (fr ? 'Passer en mode sombre' : 'Switch to dark mode');
  button.setAttribute('aria-label', label);
  button.title = label;
}

function changed() {
  render();
  window.dispatchEvent(new Event('themechange'));
}

if (button) {
  button.addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch {}
    changed();
  });
}

media.addEventListener('change', () => {
  if (!document.documentElement.dataset.theme) changed();
});

render();

// Barres de défilement : invisibles au repos, affichées pendant le défilement (voir la
// classe « scrolling » en fin de feuille de style). Écoute en capture : couvre la page et
// chaque bloc défilant (tableaux, onglets, panneaux).
const scrollTimers = new WeakMap();
document.addEventListener('scroll', (e) => {
  // La barre de la page prend son style sur <body> dans Chrome (pas sur <html>).
  const el = e.target === document ? document.body : e.target;
  if (!(el instanceof Element)) return;
  el.classList.add('scrolling');
  clearTimeout(scrollTimers.get(el));
  scrollTimers.set(el, setTimeout(() => el.classList.remove('scrolling'), 900));
}, { capture: true, passive: true });
