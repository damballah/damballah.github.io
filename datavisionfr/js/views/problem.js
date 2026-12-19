// « Signaler un problème » : prépare un message pour le producteur à partir des anomalies détectées,
// puis ouvre la page du jeu sur data.gouv.fr (onglet Discussions) ou l'adresse de contact publiée.
import { esc, h, fmtNum } from '../util.js';

export function detectIssues({ cur, res, error }) {
  const out = [];
  if (error) out.push(`La ressource n'a pas pu être lue : ${error.message}`);
  if (cur && cur.available === false) out.push('Le dernier contrôle de data.gouv.fr indique que la ressource est indisponible.');
  if (!res) return out;
  const p = res.profile;
  for (const w of p.warnings || []) out.push(w);
  for (const n of p.read?.notes || []) if (/malform|ignor|tronqu|incomplet|colonnes en trop|illisible|sans en-tête/i.test(n)) out.push(n);
  for (const c of p.columns) {
    const miss = p.rowCount ? c.missing / p.rowCount : 0;
    if (miss >= 0.5 && miss < 1) out.push(`La colonne « ${c.name} » est vide pour ${Math.round(miss * 100)} % des lignes.`);
    if (miss === 1) out.push(`La colonne « ${c.name} » est entièrement vide.`);
  }
  if (p.duplicates) out.push(`${fmtNum(p.duplicates)} ligne(s) en double strict.`);
  for (const g of p.geo?.candidates || []) if (g.confidence >= 0.5 && g.confidence < 0.9) out.push(`Les codes géographiques de « ${g.columns.join(' / ')} » ne sont reconnus qu'à ${Math.round(g.confidence * 100)} % (valeurs mal formées ou obsolètes ?).`);
  return [...new Set(out)].slice(0, 15);
}

export function reportProblem(ctx) {
  const { ds, cur } = ctx;
  const issues = detectIssues(ctx);
  const contact = (ds.contact_points || []).map(c => c.email).find(Boolean);
  const msg = `Bonjour,

En consultant le jeu de données « ${ds.title} »${cur ? `, ressource « ${cur.title} » (${cur.url})` : ''}, j'ai relevé ${issues.length ? 'les points suivants' : 'le problème suivant'} :
${issues.length ? issues.map(i => `- ${i}`).join('\n') : '- (décrivez le problème)'}

Pourriez-vous vérifier ? Merci pour la publication de ces données.

(Analyse faite avec DataVision France.)`;
  const dlg = h(`<dialog class="sharedlg"><form method="dialog">
    <div class="row" style="flex-wrap:nowrap;gap:10px;margin-bottom:6px"><span class="brandmark" aria-hidden="true"></span><h2 style="margin:0">Signaler un problème au producteur</h2></div>
    <p class="small muted">${issues.length ? `DataVision a détecté ${issues.length} point(s) qui méritent peut-être d'être signalés. Relisez et complétez le message :` : 'Aucune anomalie détectée automatiquement. Décrivez ce que vous avez constaté :'} il n'est envoyé nulle part tant que vous ne le publiez pas vous-même.</p>
    <textarea rows="12" style="width:100%;font:inherit;font-size:.85rem">${esc(msg)}</textarea>
    <ol class="small" style="margin:10px 0"><li>Copiez le message.</li><li>Ouvrez la page du jeu sur data.gouv.fr, onglet <b>Discussions</b>, et créez une discussion (un compte data.gouv.fr est nécessaire)${contact ? ', ou écrivez directement au contact publié' : ''}.</li></ol>
    <div class="row" style="justify-content:flex-end;flex-wrap:wrap"><button class="btn primary" type="button" id="pcopy">Copier le message</button><a class="btn" href="${esc(ds.page)}" target="_blank" rel="noopener noreferrer">Ouvrir le jeu sur data.gouv.fr ↗</a>${contact ? `<a class="btn" id="pmail" href="#">Écrire au contact</a>` : ''}<button class="btn" value="close">Fermer</button></div>
  </form></dialog>`);
  document.body.append(dlg);
  const ta = dlg.querySelector('textarea');
  dlg.querySelector('#pcopy').onclick = async () => { try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); } dlg.querySelector('#pcopy').textContent = 'Copié ✓'; };
  dlg.querySelector('#pmail')?.addEventListener('click', e => { e.preventDefault(); location.href = `mailto:${contact}?subject=${encodeURIComponent(`Jeu de données « ${ds.title} »`)}&body=${encodeURIComponent(ta.value)}`; });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}
