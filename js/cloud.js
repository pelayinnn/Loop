// Cloud-Sync über Supabase (Auth + REST). Jeder sieht nur seine eigenen Aktivitäten (Row Level Security).
// URL und Publishable Key sind für den Browser gedacht und dürfen öffentlich sein.
export const SUPABASE_URL = 'https://iicwmalcpacckjycveyy.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_uU35S3eNGPotdOvK4hZsvg_ncGv09RX';

const skey = (profileId) => `cloud:${profileId}`;
const delKey = (profileId) => `cloudDeletes:${profileId}`;

export function getSession(profileId) {
  try { return JSON.parse(localStorage.getItem(skey(profileId)) || 'null'); } catch { return null; }
}
function setSession(profileId, s) {
  if (s) localStorage.setItem(skey(profileId), JSON.stringify(s)); else localStorage.removeItem(skey(profileId));
}

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(SUPABASE_URL + path, {
    method,
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.msg || data.message || data.error_description || data.error)) || `HTTP ${res.status}`;
    const e = new Error(translate(String(msg))); e.status = res.status; throw e;
  }
  return data;
}
function translate(m) {
  if (/Invalid login credentials/i.test(m)) return 'E-Mail oder Passwort falsch.';
  if (/Email not confirmed/i.test(m)) return 'Bitte zuerst den Link in der Bestätigungs-Mail anklicken.';
  if (/already registered|already exists/i.test(m)) return 'Für diese E-Mail gibt es schon ein Konto. Bitte anmelden.';
  if (/Password should be/i.test(m)) return 'Das Passwort ist zu kurz (mindestens 6 Zeichen).';
  if (/rate limit/i.test(m)) return 'Zu viele Versuche. Bitte kurz warten.';
  return m;
}
const toSession = (d) => ({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in || 3600) * 1000, user: { id: d.user?.id, email: d.user?.email } });

export async function signIn(profileId, email, password) {
  const d = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  setSession(profileId, toSession(d));
  return getSession(profileId);
}
/** Gibt { confirm: true } zurück, wenn erst die E-Mail bestätigt werden muss */
export async function signUp(profileId, email, password) {
  const d = await call('/auth/v1/signup', { method: 'POST', body: { email, password } });
  if (d && d.access_token) { setSession(profileId, toSession(d)); return { confirm: false }; }
  return { confirm: true };
}
export async function signOut(profileId) {
  const s = getSession(profileId);
  setSession(profileId, null);
  localStorage.removeItem(delKey(profileId));
  if (s) { try { await call('/auth/v1/logout', { method: 'POST', token: s.access_token }); } catch { /* egal */ } }
}
async function token(profileId) {
  const s = getSession(profileId);
  if (!s) throw new Error('Nicht angemeldet');
  if (Date.now() < s.expires_at - 60000) return s.access_token;
  try {
    const d = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } });
    const n = toSession(d); setSession(profileId, n); return n.access_token;
  } catch (e) {
    if (e.status === 400 || e.status === 401) { setSession(profileId, null); throw new Error('Anmeldung abgelaufen – bitte neu anmelden.'); }
    throw e;
  }
}

// ---------------------------------------------------------------- Umwandlung
export function toRemote(a) {
  return {
    id: a.id, name: a.name, start_at: new Date(a.start).toISOString(), end_at: a.end ? new Date(a.end).toISOString() : null,
    place: a.place || null, summary: { ...(a.summary || {}), startLngLat: a.startLngLat || null }, samples: a.samples, deleted: false,
    updated_at: new Date().toISOString(),
  };
}
export function fromRemote(r, profileId) {
  const { startLngLat = null, ...summary } = r.summary || {};
  return { id: r.id, name: r.name, start: Date.parse(r.start_at), end: r.end_at ? Date.parse(r.end_at) : null, place: r.place || '', startLngLat, summary, samples: r.samples || [], profileId, syncedAt: Date.now() };
}

/** Was ist zu tun? (reine Logik, getestet) */
export function planSync(local, remote, pendingDeletes = []) {
  const rmap = new Map(remote.map((r) => [r.id, r]));
  const lmap = new Map(local.map((a) => [a.id, a]));
  const pend = new Set(pendingDeletes);
  const upload = local.filter((a) => !pend.has(a.id) && (!rmap.has(a.id) ? true : !a.syncedAt) && !(rmap.get(a.id)?.deleted));
  const download = remote.filter((r) => !r.deleted && !lmap.has(r.id) && !pend.has(r.id)).map((r) => r.id);
  const removeLocal = remote.filter((r) => r.deleted && lmap.has(r.id)).map((r) => r.id);
  return { upload, download, removeLocal, deleteRemote: [...pend] };
}

/** Lokale Löschung merken und (wenn möglich) gleich in der Cloud markieren */
export async function markDeleted(profileId, id) {
  if (!getSession(profileId)) return;
  const list = new Set(JSON.parse(localStorage.getItem(delKey(profileId)) || '[]')); list.add(id);
  localStorage.setItem(delKey(profileId), JSON.stringify([...list]));
}

/**
 * Abgleich. store: { list(), save(a), remove(id) } für das aktive Profil.
 * Gibt { up, down, removed } zurück.
 */
export async function sync(profileId, store) {
  const t = await token(profileId);
  const pending = JSON.parse(localStorage.getItem(delKey(profileId)) || '[]');
  // 1. Löschungen hochschicken
  for (const id of pending) {
    await call(`/rest/v1/activities?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', token: t, body: { deleted: true, samples: [], updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  }
  localStorage.removeItem(delKey(profileId));
  // 2. Stand vergleichen
  const remote = await call('/rest/v1/activities?select=id,updated_at,deleted', { token: t });
  const local = await store.list();
  const plan = planSync(local, remote, []);
  for (const a of plan.upload) {
    await call('/rest/v1/activities?on_conflict=id', { method: 'POST', token: t, body: toRemote(a), headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
    await store.save({ ...a, syncedAt: Date.now() });
  }
  for (const id of plan.download) {
    const rows = await call(`/rest/v1/activities?id=eq.${encodeURIComponent(id)}&select=*`, { token: t });
    if (rows && rows[0]) await store.save(fromRemote(rows[0], profileId));
  }
  for (const id of plan.removeLocal) await store.remove(id);
  return { up: plan.upload.length, down: plan.download.length, removed: plan.removeLocal.length };
}
