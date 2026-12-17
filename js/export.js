// Fahrt als TCX-Datei (Strava, Garmin Connect, intervals.icu …)

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

/** samples: [{t, lat?, lon?, ele?, dist, power, cad, hr, speed}] (t in ms) */
export function buildTcx(samples, name = 'Indoor-Fahrt') {
  if (!samples.length) throw new Error('Noch keine Daten aufgezeichnet');
  const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const first = samples[0]; const last = samples[samples.length - 1];
  const secs = Math.round((last.t - first.t) / 1000);
  const maxSpeed = Math.max(...samples.map((s) => s.speed || 0));
  const hrs = samples.filter((s) => s.hr > 0);
  const avgHr = hrs.length ? Math.round(hrs.reduce((a, s) => a + s.hr, 0) / hrs.length) : 0;
  const maxHr = hrs.length ? Math.max(...hrs.map((s) => s.hr)) : 0;
  const cads = samples.filter((s) => s.cad > 0);
  const avgCad = cads.length ? Math.round(cads.reduce((a, s) => a + s.cad, 0) / cads.length) : 0;
  const kcal = Math.round(samples.reduce((a, s, i) => a + (i ? s.power * (s.t - samples[i - 1].t) / 1000 : 0), 0) / 1000);

  const pts = samples.map((s) => {
    const parts = [`<Time>${iso(s.t)}</Time>`];
    if (s.lat != null) parts.push(`<Position><LatitudeDegrees>${s.lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${s.lon.toFixed(7)}</LongitudeDegrees></Position>`);
    if (s.ele != null) parts.push(`<AltitudeMeters>${s.ele.toFixed(1)}</AltitudeMeters>`);
    parts.push(`<DistanceMeters>${s.dist.toFixed(1)}</DistanceMeters>`);
    if (s.hr > 0) parts.push(`<HeartRateBpm><Value>${Math.round(s.hr)}</Value></HeartRateBpm>`);
    parts.push(`<Cadence>${Math.round(s.cad || 0)}</Cadence>`);
    parts.push(`<Extensions><ns3:TPX><ns3:Speed>${(s.speed || 0).toFixed(2)}</ns3:Speed><ns3:Watts>${Math.round(s.power || 0)}</ns3:Watts></ns3:TPX></Extensions>`);
    return `<Trackpoint>${parts.join('')}</Trackpoint>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<Activities><Activity Sport="Biking">
<Id>${iso(first.t)}</Id>
<Lap StartTime="${iso(first.t)}">
<TotalTimeSeconds>${secs}</TotalTimeSeconds>
<DistanceMeters>${last.dist.toFixed(1)}</DistanceMeters>
<MaximumSpeed>${maxSpeed.toFixed(2)}</MaximumSpeed>
<Calories>${kcal}</Calories>
${avgHr ? `<AverageHeartRateBpm><Value>${avgHr}</Value></AverageHeartRateBpm><MaximumHeartRateBpm><Value>${maxHr}</Value></MaximumHeartRateBpm>` : ''}
<Intensity>Active</Intensity>
${avgCad ? `<Cadence>${avgCad}</Cadence>` : ''}
<TriggerMethod>Manual</TriggerMethod>
<Track>
${pts}
</Track>
</Lap>
<Notes>${esc(name)}</Notes>
<Creator xsi:type="Device_t"><Name>Loop Trainer</Name><UnitId>0</UnitId><ProductID>0</ProductID></Creator>
</Activity></Activities>
</TrainingCenterDatabase>
`;
}

/** Datei teilen (iPad: „In Dateien sichern“/Strava-App) oder herunterladen */
export async function saveFile(text, filename, type = 'application/vnd.garmin.tcx+xml') {
  const file = new File([text], filename, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'aborted'; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}
