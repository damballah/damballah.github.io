// Espace personnel, gardé dans ce navigateur (aucun compte) : jeux suivis, historique, tableau de bord.
import { store } from './util.js';
import { catalog } from './api.js';

// ---------- Jeux suivis ----------
export const favorites = () => store('favs') || [];
export const isFavorite = id => favorites().some(f => f.id === id);
export function toggleFavorite(ds) {
  const list = favorites();
  const i = list.findIndex(f => f.id === ds.id);
  if (i >= 0) { list.splice(i, 1); store('favs', list); return false; }
  list.unshift({ id: ds.id, title: ds.title, org: ds.organization?.name || '', seenUpdate: ds.last_update || ds.last_modified || null, added: new Date().toISOString() });
  store('favs', list.slice(0, 200));
  return true;
}
export function markSeen(id, lastUpdate) {
  const list = favorites(); const f = list.find(x => x.id === id);
  if (f && lastUpdate) { f.seenUpdate = lastUpdate; f.updated = false; store('favs', list); }
}

// Vérifie si les jeux suivis ont été mis à jour depuis la dernière consultation (au plus une fois par heure).
export async function checkFavoriteUpdates({ force = false } = {}) {
  const list = favorites();
  if (!list.length) return [];
  const last = store('favsCheckedAt');
  if (!force && last && Date.now() - last < 3600e3) return list.filter(f => f.updated);
  await Promise.all(list.slice(0, 60).map(async f => {
    try {
      const ds = await catalog.dataset(f.id);
      f.title = ds.title; f.currentUpdate = ds.last_update;
      f.updated = !!(f.seenUpdate && ds.last_update && new Date(ds.last_update) > new Date(f.seenUpdate));
    } catch (e) { f.error = e.message; }
  }));
  store('favs', list); store('favsCheckedAt', Date.now());
  return list.filter(f => f.updated);
}

// ---------- Historique ----------
export const history = () => store('history') || [];
export function pushHistory(ds) {
  const list = history().filter(h => h.id !== ds.id);
  list.unshift({ id: ds.id, title: ds.title, org: ds.organization?.name || '', at: new Date().toISOString() });
  store('history', list.slice(0, 40));
}
export const clearHistory = () => store('history', []);

// ---------- Tableau de bord ----------
export const board = () => store('board') || [];
export function pin(spec) {
  const list = board();
  if (list.length >= 24) return { ok: false, message: 'Le tableau de bord contient déjà 24 vignettes : retirez-en une avant d\'en ajouter.' };
  list.push({ ...spec, pinId: Math.random().toString(36).slice(2), pinnedAt: new Date().toISOString() });
  store('board', list);
  return { ok: true, count: list.length };
}
export function unpin(pinId) { store('board', board().filter(t => t.pinId !== pinId)); }
export function moveTile(pinId, delta) {
  const list = board(); const i = list.findIndex(t => t.pinId === pinId); const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]]; store('board', list);
}
export const setBoard = list => store('board', list);
