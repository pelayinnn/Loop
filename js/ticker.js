// Takt, der auch im Hintergrund-Tab weiterläuft: Chrome bremst setInterval in versteckten Tabs
// stark (nach 5 min nur noch 1x pro Minute), Timer in einem Web Worker aber nicht.
let worker = null;
const handlers = new Map();
let nextId = 1;

function getWorker() {
  if (worker !== null) return worker;
  try {
    const src = 'const t={};onmessage=(e)=>{const{id,ms}=e.data;t[id]=setInterval(()=>postMessage(id),ms);};';
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    worker.onmessage = (e) => handlers.get(e.data)?.();
  } catch { worker = false; }
  return worker;
}

/** Wie setInterval, aber im Hintergrund zuverlässig */
export function every(ms, fn) {
  const w = getWorker();
  if (!w) return setInterval(fn, ms);
  const id = nextId++;
  handlers.set(id, fn);
  w.postMessage({ id, ms });
  return id;
}
