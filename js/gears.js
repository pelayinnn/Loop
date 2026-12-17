// Schaltung: realistisch 2×12 (Kettenblätter + Kassette, Synchro-Schaltung) oder 24 virtuelle Gänge.

export const CHAINRINGS = {
  '50/34': [50, 34], '52/36': [52, 36], '53/39': [53, 39], '54/40': [54, 40],
  '48/35': [48, 35], '46/33': [46, 33], '50/37': [50, 37],
};
export const CASSETTES = {
  '11-30': [11, 12, 13, 14, 15, 16, 17, 19, 21, 24, 27, 30],
  '11-32': [11, 12, 13, 14, 15, 16, 17, 19, 21, 24, 28, 32],
  '11-34': [11, 12, 13, 14, 15, 17, 19, 21, 24, 27, 30, 34],
  '10-28': [10, 11, 12, 13, 14, 15, 16, 17, 19, 21, 24, 28],
  '10-33': [10, 11, 12, 13, 14, 15, 17, 19, 21, 24, 28, 33],
  '10-36': [10, 11, 12, 13, 15, 17, 19, 21, 24, 28, 32, 36],
};

/**
 * Synchro-Schaltung wie bei Shimano/SRAM: „+“/„−“ schaltet hinten, an der passenden Stelle
 * wechselt vorne automatisch das Blatt (mit Ausgleich hinten). So reicht der Click.
 * Kleines Blatt: vom größten Ritzel bis zur Mitte, dann großes Blatt ab dem ersten schwereren Gang.
 */
export function realGears(ringsKey, cassetteKey) {
  const [big, small] = CHAINRINGS[ringsKey] || CHAINRINGS['50/34'];
  const cogs = [...(CASSETTES[cassetteKey] || CASSETTES['11-30'])].sort((a, b) => b - a); // groß → klein
  const list = [];
  // kleines Blatt: größte 7 Ritzel (keine starke Schräglauf-Kombination)
  for (const c of cogs.slice(0, 7)) list.push({ ratio: small / c, label: `${small}×${c}` });
  const top = list[list.length - 1].ratio;
  for (const c of cogs) if (big / c > top * 1.02) list.push({ ratio: big / c, label: `${big}×${c}` });
  return list;
}

/** 24 virtuelle Gänge mit gleichmäßigen Sprüngen (~9,5 % je Gang), leichtester 0,80, schwerster 6,40 */
export function zwiftGears() {
  const lo = 0.8; const hi = 6.4; const n = 24;
  return Array.from({ length: n }, (_, i) => {
    const ratio = lo * (hi / lo) ** (i / (n - 1));
    return { ratio, label: '' };
  });
}

export function buildGears(s) {
  return s.shiftMode === 'zwift' ? zwiftGears() : realGears(s.rings, s.cassette);
}
