// Page d'intégration (dans une iframe) : une seule vignette, le logo et la source, sans le reste du site.
import { esc } from '../util.js';
import { decodeSpec, renderTile, specTitle } from '../ui/widgets.js';

export default async function embed(root, ctx) {
  const t = ctx.params.get('theme');
  if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  const spec = decodeSpec(ctx.params.get('s') || '');
  if (!spec) { root.innerHTML = '<div class="notice bad"><span class="ico">⚠</span><div>Code d\'intégration invalide ou incomplet.</div></div>'; return; }
  document.title = `${specTitle(spec)} — DataVision France`;
  root.innerHTML = `<div class="embedbox"><div class="embedhead"><a class="brandmark" href="${esc(location.pathname)}#/jeu/${encodeURIComponent(spec.datasetId)}" target="_blank" rel="noopener" title="Ouvrir dans DataVision France" aria-label="DataVision France"></a><div style="min-width:0"><h1>${esc(specTitle(spec))}</h1><a class="xs" href="${esc(location.pathname)}#/jeu/${encodeURIComponent(spec.datasetId)}?r=${encodeURIComponent(spec.resource.id)}" target="_blank" rel="noopener">Explorer ce jeu dans DataVision France ↗</a></div></div><div id="tile"></div></div>`;
  const h = Math.max(220, window.innerHeight - 130);
  const out = await renderTile(root.querySelector('#tile'), spec, { height: h, header: false });
  return { cleanup: out.cleanup };
}
