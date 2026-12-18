// Rückblick: ein paar Sekunden Flug über die gefahrene Strecke, Zahlen zählen mit.
import { ensureMapLib, MAP_STYLE } from './ride.js?v=1.13.0';
import { registerDemProtocol, DEM_TILES, addWorldLayersFor } from './worlds.js?v=1.13.0';

const $ = (id) => document.getElementById(id);
const fmt = (n, d = 0) => n.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtDur = (sec) => { sec = Math.round(sec); const h = Math.floor(sec / 3600); const m = Math.floor(sec / 60) % 60; const x = sec % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

/** Spielt den Rückblick ab. Gibt ein Promise zurück, das beim Schließen erfüllt wird. */
export function playReplay({ name, samples, summary: m, closeLabel = 'Schließen', resumeLabel = '' }) {
  return new Promise((resolve) => {
    const pts = samples.filter((s) => s.lat != null);
    const step = Math.max(1, Math.ceil(pts.length / 700));
    const line = []; for (let i = 0; i < pts.length; i += step) line.push([pts[i].lon, pts[i].lat]);
    if (pts.length) line.push([pts[pts.length - 1].lon, pts[pts.length - 1].lat]);
    const hasRoute = line.length >= 2;
    // Tempo passend zur Länge: kurze Runden kurz, lange Touren länger (aber nie ewig)
    const km = (m.distM || 0) / 1000;
    const DURATION = hasRoute ? Math.round(Math.min(25000, Math.max(4000, 3000 + 4000 * Math.sqrt(km)))) : 4000;

    const ov = document.createElement('div');
    ov.className = 'replay';
    ov.innerHTML = `
      <div class="replay-map" id="replayMap"></div>
      <svg class="replay-svg hidden" id="replaySvg" viewBox="0 0 100 70" preserveAspectRatio="xMidYMid meet"></svg>
      <div class="replay-top"><div class="replay-name"></div><div class="replay-when"></div></div>
      <div class="replay-stats">
        <div><b id="rpDist">0</b><span>km</span></div>
        <div><b id="rpTime">0:00</b><span>Zeit</span></div>
        <div><b id="rpAvg">0</b><span>Ø Watt</span></div>
        <div class="${m.elevGainM ? '' : 'hidden'}"><b id="rpElev">0</b><span>Höhenmeter</span></div>
        <div><b id="rpKj">0</b><span>kJ</span></div>
        <div class="${m.avgHr ? '' : 'hidden'}"><b id="rpHr">0</b><span>Ø Puls</span></div>
      </div>
      <canvas class="replay-chart" id="rpChart" width="900" height="120"></canvas>
      <div class="replay-btns">${resumeLabel ? `<button id="rpResume" class="ghost">${resumeLabel}</button>` : '<button id="rpAgain" class="ghost">Nochmal</button>'}<button id="rpClose" class="primary">${closeLabel}</button></div>`;
    ov.querySelector('.replay-name').textContent = name;
    ov.querySelector('.replay-when').textContent = new Date(samples[0]?.t || Date.now()).toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' });
    document.body.appendChild(ov);

    // Leistungs-/Höhenstreifen
    const chart = ov.querySelector('#rpChart');
    const drawChart = (frac) => {
      const ctx = chart.getContext('2d'); const W = chart.width; const H = chart.height; const n = samples.length;
      ctx.clearRect(0, 0, W, H);
      if (n < 2) return;
      const eles = samples.map((s) => s.ele).filter((e) => e != null);
      if (eles.length > 1) {
        const lo = Math.min(...eles); const hi = Math.max(...eles);
        ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.beginPath(); ctx.moveTo(0, H);
        samples.forEach((s, i) => { if (s.ele != null) ctx.lineTo((i / (n - 1)) * W, H - 6 - ((s.ele - lo) / (hi - lo || 1)) * (H - 20)); });
        ctx.lineTo(W, H); ctx.fill();
      }
      const maxP = Math.max(100, ...samples.map((s) => s.power || 0));
      const upto = Math.floor(frac * (n - 1));
      ctx.strokeStyle = '#ff6b1a'; ctx.lineWidth = 2.5; ctx.beginPath();
      const k = Math.max(1, Math.floor(n / W));
      for (let i = 0; i <= upto; i += k) {
        let a = 0; let c = 0; for (let j = Math.max(0, i - 3 * k); j <= Math.min(n - 1, i + 3 * k); j++) { a += samples[j].power || 0; c++; }
        const x = (i / (n - 1)) * W; const y = H - 6 - (a / c / maxP) * (H - 20);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillRect((upto / (n - 1)) * W - 1, 0, 2, H);
    };
    const setStats = (f) => {
      ov.querySelector('#rpDist').textContent = fmt((m.distM / 1000) * f, 2);
      ov.querySelector('#rpTime').textContent = fmtDur(m.movingS * f);
      ov.querySelector('#rpAvg').textContent = fmt(m.avgW * Math.min(1, f * 1.6));
      ov.querySelector('#rpElev').textContent = fmt(m.elevGainM * f);
      ov.querySelector('#rpKj').textContent = fmt(m.kJ * f);
      ov.querySelector('#rpHr').textContent = fmt(m.avgHr * Math.min(1, f * 1.6));
      drawChart(f);
    };

    let raf = 0; let map = null; let svgPath = null; let svgLen = 0;
    const close = (how = 'close') => { cancelAnimationFrame(raf); try { map?.remove(); } catch { /* egal */ } ov.remove(); resolve(how); };
    ov.querySelector('#rpClose').onclick = () => close('close');
    const res = ov.querySelector('#rpResume'); if (res) res.onclick = () => close('resume');

    // Distanz entlang der Linie für gleichmäßige Bewegung
    const cum = [0];
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]; const b = line[i]; const kx = Math.cos((a[1] * Math.PI) / 180);
      cum.push(cum[i - 1] + Math.hypot((b[0] - a[0]) * kx, b[1] - a[1]));
    }
    const total = cum[cum.length - 1] || 1;
    const at = (f) => {
      const d = f * total; let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
      const t = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      const a = line[i - 1]; const b = line[i];
      return { i, p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
    };
    const headingAt = (f) => { const a = at(Math.max(0, f - 0.02)).p; const b = at(Math.min(1, f + 0.04)).p; return bearing(a, b); };

    let bounds = null;
    const PAD = { top: 90, bottom: 300, left: 30, right: 30 };
    function frameMap(f, smooth) {
      const { i, p } = at(f);
      map.getSource('done').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: line.slice(0, i).concat([p]) } });
      map.getSource('dot').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: p } });
      // langsam um die Strecke kreisen und dem Punkt folgen
      smooth.b = (smooth.b0 + 70 * f) % 360;
      map.jumpTo({ center: p, bearing: smooth.b, pitch: 55, zoom: smooth.zoom, padding: PAD });
    }
    function frameSvg(f) {
      if (!svgPath) return;
      svgPath.style.strokeDashoffset = String(svgLen * (1 - f));
    }

    function run() {
      const t0 = performance.now(); const smooth = { b0: hasRoute ? headingAt(0.05) : 0, zoom: 14, z0: 13 };
      if (map && bounds) {
        map.jumpTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
        const cam = map.cameraForBounds(bounds, { padding: PAD });
        smooth.z0 = Math.min(16, cam?.zoom ?? 13);
        smooth.zoom = Math.min(16.5, smooth.z0 + 0.9);
      }
      const tick = (now) => {
        const raw = Math.min(1, (now - t0) / DURATION);
        const f = ease(raw);
        setStats(f);
        if (map) frameMap(f, smooth); else frameSvg(f);
        if (raw < 1) { raf = requestAnimationFrame(tick); return; }
        if (map && bounds) map.easeTo({ center: bounds.getCenter(), zoom: smooth.z0 - 0.3, pitch: 45, bearing: smooth.b || 0, padding: PAD, duration: 1800 });
      };
      raf = requestAnimationFrame(tick);
    }
    const again = ov.querySelector('#rpAgain'); if (again) again.onclick = () => { cancelAnimationFrame(raf); run(); };

    function startSvg() {
      ov.querySelector('#replayMap').classList.add('hidden');
      const svg = ov.querySelector('#replaySvg');
      if (!hasRoute) { run(); return; }
      svg.classList.remove('hidden');
      const k = Math.cos((line[0][1] * Math.PI) / 180);
      const xs = line.map((p) => p[0] * k); const ys = line.map((p) => -p[1]);
      const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys);
      const sc = Math.min(90 / (maxX - minX || 1e-9), 40 / (maxY - minY || 1e-9));
      const ox = (100 - (maxX - minX) * sc) / 2; const oy = 8 + (40 - (maxY - minY) * sc) / 2;
      const d = line.map((_, i) => `${i ? 'L' : 'M'}${(ox + (xs[i] - minX) * sc).toFixed(2)},${(oy + (ys[i] - minY) * sc).toFixed(2)}`).join('');
      svg.innerHTML = `<path d="${d}" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="1"/><path id="rpPath" d="${d}" fill="none" stroke="#ff6b1a" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>`;
      svgPath = svg.querySelector('#rpPath'); svgLen = svgPath.getTotalLength();
      svgPath.style.strokeDasharray = String(svgLen); svgPath.style.strokeDashoffset = String(svgLen);
      run();
    }

    if (!hasRoute) { ov.classList.add('no-route'); startSvg(); return; }
    ensureMapLib().then((maplibregl) => {
      try {
        registerDemProtocol(maplibregl);
        map = new maplibregl.Map({ container: ov.querySelector('#replayMap'), style: MAP_STYLE, center: line[0], zoom: 13, pitch: 60, interactive: false, attributionControl: { compact: true }, maxPitch: 75 });
      } catch { map = null; startSvg(); return; }
      bounds = line.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(line[0], line[0]));
      let started = false;
      const go = () => { if (!started) { started = true; run(); } };
      map.on('error', () => {});
      map.on('load', () => {
        map.addSource('dem', { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 14 });
        map.setTerrain({ source: 'dem', exaggeration: 1.3 });
        try { map.setSky({ 'sky-color': '#7fb2e6', 'horizon-color': '#dfe9f3', 'fog-color': '#dfe9f3', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.6 }); } catch { /* alt */ }
        try { addWorldLayersFor(map, line); } catch { /* ohne Welt */ }
        map.addSource('all', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: line } } });
        map.addLayer({ id: 'all', type: 'line', source: 'all', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': 4 } });
        map.addSource('done', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } } });
        map.addLayer({ id: 'done', type: 'line', source: 'done', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ff6b1a', 'line-width': 6 } });
        map.addSource('dot', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'dot', type: 'circle', source: 'dot', paint: { 'circle-radius': 8, 'circle-color': '#ff6b1a', 'circle-stroke-width': 3, 'circle-stroke-color': '#fff', 'circle-pitch-alignment': 'map' } });
        // kurz auf Kacheln warten, dann los
        map.once('idle', go); setTimeout(go, 2500);
      });
      setTimeout(() => { if (!map.loaded() && !started) { try { map.remove(); } catch { /* egal */ } map = null; startSvg(); started = true; } }, 8000);
    }).catch(() => startSvg());
  });
}
