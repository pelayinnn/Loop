// Minimaler Mapbox-Vector-Tile-Decoder (nur was für Straßenlinien gebraucht wird).

class Reader {
  constructor(buf) { this.b = buf; this.i = 0; }
  varint() {
    let r = 0; let s = 0; let b;
    do { b = this.b[this.i++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80);
    return r;
  }
  bytes() { const n = this.varint(); const v = this.b.subarray(this.i, this.i + n); this.i += n; return v; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.i += 8;
    else if (wire === 2) this.i += this.varint();
    else if (wire === 5) this.i += 4;
    else throw new Error('wire ' + wire);
  }
  *fields() {
    while (this.i < this.b.length) {
      const k = this.varint();
      yield [Math.floor(k / 8), k & 7];
    }
  }
}
const td = new TextDecoder();
const packed = (bytes) => { const r = new Reader(bytes); const out = []; while (r.i < bytes.length) out.push(r.varint()); return out; };

function readValue(bytes) {
  const r = new Reader(bytes);
  for (const [f, w] of r.fields()) {
    if (f === 1) return td.decode(r.bytes());
    if (f === 2) { const v = new DataView(bytes.buffer, bytes.byteOffset + r.i, 4).getFloat32(0, true); r.i += 4; return v; }
    if (f === 3) { const v = new DataView(bytes.buffer, bytes.byteOffset + r.i, 8).getFloat64(0, true); r.i += 8; return v; }
    if (f === 4 || f === 5) return r.varint();
    if (f === 6) { const n = r.varint(); return n % 2 ? -(n + 1) / 2 : n / 2; }
    if (f === 7) return !!r.varint();
    r.skip(w);
  }
  return null;
}

/** Gibt { extent, features: [{ type, props, lines: [[[x,y],...]] }] } für eine Ebene zurück */
export function decodeLayer(buf, layerName) {
  const top = new Reader(buf);
  for (const [f, w] of top.fields()) {
    if (f !== 3) { top.skip(w); continue; }
    const lb = top.bytes();
    const lr = new Reader(lb);
    let name = ''; let extent = 4096; const keys = []; const values = []; const feats = [];
    for (const [lf, lw] of lr.fields()) {
      if (lf === 1) name = td.decode(lr.bytes());
      else if (lf === 2) feats.push(lr.bytes());
      else if (lf === 3) keys.push(td.decode(lr.bytes()));
      else if (lf === 4) values.push(readValue(lr.bytes()));
      else if (lf === 5) extent = lr.varint();
      else lr.skip(lw);
    }
    if (name !== layerName) continue;
    const features = feats.map((fb) => {
      const fr = new Reader(fb);
      let type = 0; let tags = []; let geom = [];
      for (const [ff, fw] of fr.fields()) {
        if (ff === 2) tags = packed(fr.bytes());
        else if (ff === 3) type = fr.varint();
        else if (ff === 4) geom = packed(fr.bytes());
        else fr.skip(fw);
      }
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
      const lines = []; let cur = null; let x = 0; let y = 0;
      for (let i = 0; i < geom.length;) {
        const c = geom[i++]; const id = c & 7; const n = c >> 3;
        if (id === 7) continue;
        for (let k = 0; k < n; k++) {
          const dx = geom[i++]; const dy = geom[i++];
          x += (dx >>> 1) ^ -(dx & 1); y += (dy >>> 1) ^ -(dy & 1);
          if (id === 1) { cur = [[x, y]]; lines.push(cur); } else cur.push([x, y]);
        }
      }
      return { type, props, lines };
    });
    return { extent, features };
  }
  return { extent: 4096, features: [] };
}
