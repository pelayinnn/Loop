// Profile: jede Person auf diesem Gerät hat eigene Einstellungen und eigenen Verlauf.
const KEY = 'profiles';
const CUR = 'profileId';

export function loadProfiles() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { list = []; }
  if (!list.length) {
    list = [{ id: 'p' + Date.now().toString(36), name: 'Ich' }];
    localStorage.setItem(KEY, JSON.stringify(list));
    // bisherige Einstellungen übernehmen
    const old = localStorage.getItem('settings');
    if (old) localStorage.setItem(`settings:${list[0].id}`, old);
  }
  let cur = localStorage.getItem(CUR);
  if (!list.some((p) => p.id === cur)) { cur = list[0].id; localStorage.setItem(CUR, cur); }
  return { list, current: list.find((p) => p.id === cur) };
}
export function saveProfiles(list) { localStorage.setItem(KEY, JSON.stringify(list)); }
export function switchProfile(id) { localStorage.setItem(CUR, id); }
export function addProfile(name) {
  const { list } = loadProfiles();
  const p = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name.trim().slice(0, 30) || 'Profil' };
  list.push(p); saveProfiles(list);
  return p;
}
export function renameProfile(id, name) {
  const { list } = loadProfiles();
  const p = list.find((x) => x.id === id); if (p) p.name = name.trim().slice(0, 30) || p.name;
  saveProfiles(list);
}
export function removeProfile(id) {
  const { list } = loadProfiles();
  saveProfiles(list.filter((p) => p.id !== id));
  localStorage.removeItem(`settings:${id}`);
  if (localStorage.getItem(CUR) === id) localStorage.removeItem(CUR);
}
