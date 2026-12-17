// Aktivitäten-Speicher: IndexedDB im Browser dieses Geräts. Kein Server, niemand sonst sieht die Daten.
const DB = 'loop';
const STORE = 'activities';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore(STORE, { keyPath: 'id' });
      s.createIndex('start', 'start');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(out && 'result' in out ? out.result : out); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}

export const saveActivity = (a) => tx('readwrite', (s) => s.put(a));
export const deleteActivity = (id) => tx('readwrite', (s) => s.delete(id));
export const getActivity = (id) => tx('readonly', (s) => s.get(id));
/** Aktivitäten eines Profils, neueste zuerst (ohne profileId zählen zum ersten Profil) */
export async function listActivities(profileId, firstProfileId) {
  const all = await tx('readonly', (s) => s.getAll());
  return all.filter((a) => !profileId || (a.profileId || firstProfileId) === profileId).sort((a, b) => b.start - a.start);
}
/** Alle Aktivitäten eines Profils löschen */
export async function deleteProfileActivities(profileId) {
  const list = await listActivities(profileId);
  for (const a of list) await deleteActivity(a.id);
  return list.length;
}

/** Browser bitten, die Daten nicht automatisch zu löschen */
export async function askPersistent() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}

/** Kennzahlen aus den Sekundenpunkten */
export function summarize(samples) {
  const n = samples.length;
  if (!n) return { movingS: 0, distM: 0, avgW: 0, maxW: 0, kJ: 0, avgCad: 0, avgHr: 0, maxHr: 0, elevGainM: 0, avgKmh: 0, maxKmh: 0, np: 0 };
  const sum = (f) => samples.reduce((a, s) => a + (f(s) || 0), 0);
  const pos = (f) => samples.filter((s) => f(s) > 0);
  const avg = (arr, f) => (arr.length ? Math.round(arr.reduce((a, s) => a + f(s), 0) / arr.length) : 0);
  const distM = samples[n - 1].dist - (samples[0].dist - (samples[0].speed || 0));
  let elev = 0;
  for (let i = 1; i < n; i++) {
    const a = samples[i - 1].ele; const b = samples[i].ele;
    if (a != null && b != null && b > a) elev += b - a;
  }
  // Normalized Power: 30-s-Mittel, 4. Potenz
  let np = 0;
  if (n >= 30) {
    let acc = 0; let cnt = 0; let win = 0;
    for (let i = 0; i < n; i++) {
      win += samples[i].power || 0;
      if (i >= 30) win -= samples[i - 30].power || 0;
      if (i >= 29) { acc += (win / 30) ** 4; cnt++; }
    }
    np = Math.round((acc / cnt) ** 0.25);
  }
  const hrs = pos((s) => s.hr);
  return {
    movingS: n,
    distM: Math.max(0, Math.round(distM)),
    avgW: Math.round(sum((s) => s.power) / n),
    maxW: Math.max(...samples.map((s) => s.power || 0)),
    kJ: Math.round(sum((s) => s.power) / 1000),
    avgCad: avg(pos((s) => s.cad), (s) => s.cad),
    avgHr: avg(hrs, (s) => s.hr),
    maxHr: hrs.length ? Math.max(...hrs.map((s) => s.hr)) : 0,
    elevGainM: Math.round(elev),
    avgKmh: +((sum((s) => s.speed) / n) * 3.6).toFixed(1),
    maxKmh: +(Math.max(...samples.map((s) => s.speed || 0)) * 3.6).toFixed(1),
    np,
  };
}

/** Sicherung: alle Aktivitäten als JSON */
export async function exportBackup(profile, firstProfileId) {
  const all = await listActivities(profile.id, firstProfileId);
  return JSON.stringify({ app: 'Loop', version: 1, profile: profile.name, exported: new Date().toISOString(), activities: all });
}
/** Sicherung einlesen; vorhandene (gleiche ID) werden übersprungen. Gibt Anzahl neu zurück. */
export async function importBackup(text, profileId) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data.activities;
  if (!Array.isArray(list)) throw new Error('Keine Loop-Sicherung');
  const existing = new Set((await listActivities()).map((a) => a.id));
  let added = 0;
  for (const a of list) {
    if (!a || !a.id || !Array.isArray(a.samples) || existing.has(a.id)) continue;
    await saveActivity({ ...a, profileId }); added++;
  }
  return added;
}
