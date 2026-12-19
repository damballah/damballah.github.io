// Logo du site : la bonne variante selon l'habillage et le mode clair/sombre.
// L'en-tête l'affiche par CSS (--logo) ; ce module sert l'icône d'onglet, les exports, le rapport et l'intégration.

const BY_SKIN = { '': 'bleu', atlas: 'noir', journal: 'noir', terminal: 'vert', pop: 'violet' };

export function logoName({ forLight } = {}) {
  const root = document.documentElement;
  const color = BY_SKIN[root.dataset.skin || ''] || 'bleu';
  const dark = forLight === undefined ? root.dataset.theme === 'dark' : !forLight;
  return `${color}${dark ? '-clair' : ''}`;
}

// size : 'full' (512 px, points détaillés) ou 'small' (128 px, silhouette lisible en petit)
export function logoUrl(size = 'full', opts = {}) {
  const n = logoName(opts);
  const file = size === 'small' ? `logo-${n}-128.png` : `logo-${n}.png`;
  return new URL(`img/logo/${file}`, document.baseURI).href;
}

export function updateFavicon() {
  const link = document.getElementById('favicon');
  if (link) link.href = new URL(`img/logo/favicon-${logoName()}.png`, document.baseURI).href;
}

const cache = new Map();
// Image prête à dessiner dans un canvas (exports PNG, rapport).
export function loadLogo(size = 'full', opts = {}) {
  const url = logoUrl(size, opts);
  if (!cache.has(url)) {
    cache.set(url, new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => { cache.delete(url); rej(new Error('logo introuvable')); }; img.src = url; }));
  }
  return cache.get(url);
}

// Logo en data URI (pour l'intégrer dans un SVG exporté, qui doit rester autonome).
export async function logoDataUri(size = 'small', opts = {}) {
  const img = await loadLogo(size, opts);
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  return c.toDataURL('image/png');
}

// Bandeau « marque » dessiné en bas d'un export : logo + nom + mentions.
export async function drawBrandFooter(g, { x, y, h, width, dpr = 1, text = '', color, font }) {
  let lx = x;
  try {
    const img = await loadLogo('small');
    const s = h - 6 * dpr; g.drawImage(img, x, y + (h - s) / 2, s, s); lx = x + s + 8 * dpr;
  } catch { /* sans logo, on écrit quand même la mention */ }
  g.fillStyle = color; g.textBaseline = 'middle';
  g.font = `700 ${12 * dpr}px ${font}`; g.fillText('DataVision France', lx, y + h / 2);
  const w = g.measureText('DataVision France ').width;
  if (text) { g.font = `${11 * dpr}px ${font}`; g.fillText('· ' + text, lx + w, y + h / 2, Math.max(0, x + width - lx - w)); }
}

// En-tête « marque » d'un export : logo bien visible à gauche, « DataVision France » et le titre à droite.
export async function drawBrandHeader(g, { x, y, h, width, dpr = 1, title = '', color, muted, font }) {
  const s = h - 8 * dpr;
  let tx = x;
  try { const img = await loadLogo('small'); g.drawImage(img, x, y + (h - s) / 2, s, s); tx = x + s + 12 * dpr; } catch { /* sans logo */ }
  g.textBaseline = 'alphabetic';
  if (title) {
    g.fillStyle = muted; g.font = `700 ${11 * dpr}px ${font}`; g.fillText('DataVision France', tx, y + h * 0.40, x + width - tx);
    g.fillStyle = color; g.font = `600 ${16 * dpr}px ${font}`; g.fillText(title, tx, y + h * 0.80, x + width - tx);
  } else {
    g.fillStyle = color; g.font = `700 ${16 * dpr}px ${font}`; g.fillText('DataVision France', tx, y + h * 0.62, x + width - tx);
  }
}

// Pied d'export : la source (le logo est déjà en en-tête).
export function drawSourceFooter(g, { x, y, h, width, dpr = 1, text = '', color, font }) {
  g.fillStyle = color; g.textBaseline = 'middle'; g.font = `${11 * dpr}px ${font}`;
  g.fillText(text, x, y + h / 2, width);
}
