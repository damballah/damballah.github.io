// Fenêtre « Intégrer dans un autre site » : code <iframe> prêt à coller.
import { esc, h } from '../util.js';
import { encodeSpec, specTitle } from '../ui/widgets.js';

export function embedUrl(spec) {
  const { pinId, pinnedAt, ...s } = spec;
  const skin = document.documentElement.dataset.skin || '';
  const theme = document.documentElement.dataset.theme || 'light';
  return `${location.origin}${location.pathname}${skin ? `?habillage=${skin}` : ''}#/integrer?theme=${theme}&s=${encodeSpec(s)}`;
}

export function embedDialog(spec) {
  const url = embedUrl(spec);
  const isMap = spec.type === 'map';
  const code = w => `<iframe src="${url}" title="${esc(specTitle(spec))} — DataVision France" width="100%" height="${w}" style="border:0;max-width:900px" loading="lazy"></iframe>`;
  const dlg = h(`<dialog class="sharedlg"><form method="dialog">
    <div class="row" style="flex-wrap:nowrap;gap:10px;margin-bottom:6px"><span class="brandmark" aria-hidden="true"></span><h2 style="margin:0">Intégrer dans un autre site</h2></div>
    <p class="small muted">Collez ce code dans une page web, un blog ou un article. ${isMap ? 'La carte' : 'Le graphique'} relit les données sur data.gouv.fr à chaque affichage : ${isMap ? 'elle se met' : 'il se met'} à jour tout seul, avec le logo et la source.</p>
    <label class="field">Hauteur<select id="eh"><option>360</option><option selected>460</option><option>600</option></select></label>
    <textarea readonly rows="5" style="width:100%;font-family:var(--mono);font-size:.78rem;margin-top:8px">${esc(code(460))}</textarea>
    <p class="xs muted">Aperçu direct : <a href="${esc(url)}" target="_blank" rel="noopener">ouvrir dans un nouvel onglet ↗</a></p>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn primary" type="button" id="ecopy">Copier le code</button><button class="btn" value="close">Fermer</button></div>
  </form></dialog>`);
  document.body.append(dlg);
  const ta = dlg.querySelector('textarea');
  dlg.querySelector('#eh').onchange = e => { ta.value = code(e.target.value); };
  dlg.querySelector('#ecopy').onclick = async () => { try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); } dlg.querySelector('#ecopy').textContent = 'Copié ✓'; };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}
