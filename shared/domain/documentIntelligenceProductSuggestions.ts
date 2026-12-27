/**
 * Precise description-based product suggestions.
 * Suggestions never select a product automatically.
 */
import type { DocCatalogueCandidate } from './documentIntelligenceMatchingSsot.js';

const ALIASES: Record<string, string> = {
  tab: 'tablet', tabs: 'tablet', tablets: 'tablet', tablet: 'tablet',
  cap: 'capsule', caps: 'capsule', capsules: 'capsule', capsule: 'capsule',
  syp: 'syrup', syrp: 'syrup', syrup: 'syrup', syrups: 'syrup',
  susp: 'suspension', sus: 'suspension', suspension: 'suspension', suspensions: 'suspension',
  inj: 'injection', injection: 'injection', injections: 'injection', injectable: 'injection',
  oint: 'ointment', ointment: 'ointment', ointments: 'ointment',
  cream: 'cream', creams: 'cream', gel: 'gel', gels: 'gel',
  supp: 'suppository', suppo: 'suppository', supps: 'suppository', suppositories: 'suppository', suppository: 'suppository',
  drop: 'drop', drops: 'drop',
  pess: 'pessary', pessaries: 'pessary', pessary: 'pessary',
  powder: 'powder', pwd: 'powder',
  soln: 'solution', solution: 'solution',
  lotion: 'lotion', spray: 'spray', sprays: 'spray',
  inhaler: 'inhaler', inh: 'inhaler',
  nebule: 'nebule', nebules: 'nebule', nebuliser: 'nebule',
  gargle: 'gargle', mouthwash: 'mouthwash', tincture: 'tincture',
  condom: 'condom', condoms: 'condom',
  syringe: 'syringe', syringes: 'syringe',
  bandage: 'bandage', bandages: 'bandage',
  pen: 'pen', pens: 'pen',
  paediatric: 'pediatric', pead: 'pediatric', pediatric: 'pediatric',
  infants: 'infant',
};

const FORMS = new Set([
  'tablet', 'capsule', 'syrup', 'suspension', 'injection', 'ointment', 'cream', 'gel',
  'suppository', 'drop', 'pessary', 'powder', 'solution', 'lotion', 'spray',
  'inhaler', 'nebule', 'gargle', 'mouthwash', 'tincture',
]);

const STOP = new Set(['and', 'of', 'the', 'with', 'for', 'x', 'per']);

type Attribute = 'strength' | 'weight' | 'volume' | 'percent' | 'length' | 'pack' | 'range' | 'number';

export interface ParsedProductDescription {
  original: string;
  normalized: string;
  words: Set<string>;
  optionalWords: Set<string>;
  forms: Set<string>;
  variants: Set<string>;
  attrs: Record<Attribute, Set<string>>;
}

const num = (v: string) => String(Number(v));

function basic(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[×✕]/g, 'x')
    .replace(/[’‘`]/g, "'")
    .replace(/\b(?:[a-z]\.){2,}[a-z]?\.?/g, (m) => m.replace(/\./g, '') + ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function emptyAttrs(): Record<Attribute, Set<string>> {
  return {
    strength: new Set(), weight: new Set(), volume: new Set(), percent: new Set(),
    length: new Set(), pack: new Set(), range: new Set(), number: new Set(),
  };
}

const cache = new Map<string, ParsedProductDescription>();

export function parseProductDescription(value: string | null | undefined): ParsedProductDescription {
  const key = String(value ?? '');
  const hit = cache.get(key);
  if (hit) return hit;

  let s = basic(key);
  const attrs = emptyAttrs();
  const words = new Set<string>();
  const optionalWords = new Set<string>();
  const forms = new Set<string>();
  const variants = new Set<string>();

  // Parenthetical ingredient names may be omitted by the catalogue.
  // Numeric details inside parentheses remain part of the product identity.
  s = s.replace(/\(([^()]*)\)/g, (_all, inner: string) => {
    const t = inner.trim();
    if (/^[a-z][a-z\s/&+.-]*$/.test(t)) {
      const parts = t.split(/[^a-z]+/).filter(Boolean).map((w) => ALIASES[w] ?? w);
      const distinguishing = new Set([
        'forte', 'plus', 'extra', 'black', 'white', 'adult', 'pediatric', 'infant',
        'sr', 'mr', 'cr', 'xr', 'ds', 'h', 'd', 'am', 'iv', 'sugar', 'free',
      ]);
      if (parts.some((w) => FORMS.has(w) || distinguishing.has(w))) return ` ${t} `;
      for (const w of parts) if (!STOP.has(w)) optionalWords.add(w);
      return ' ';
    }
    return ` ${t} `;
  });

  // OCR commonly reads the zero in a pack such as 10X1O as the letter O.
  s = s.replace(/\b(\d+)\s*x\s*(\d*)o\b/g, '$1x$20');

  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    s = s.replace(re, (...args) => {
      fn(args as unknown as RegExpExecArray);
      return ' ';
    });
  };

  // Separate dosage-form abbreviations attached to a strength, e.g. Tab10mg.
  s = s.replace(/\b(tablets?|tabs?|capsules?|caps?)(?=\d)/g, '$1 ');
  // Separate a product name attached directly to a strength, e.g. Flucona150mg.
  s = s.replace(/([a-z]{4,})(?=\d+(?:\.\d+)?\s*(?:mg|mcg|ml|gm|g)\b)/g, '$1 ');

  // Multiplicative packs: 10x10, 1 x 16, 3x10s.
  take(/(?<![a-z0-9.])(\d+)\s*x\s*(\d+)(?:\s*(?:'s|s|pcs|pieces))?(?![a-z0-9]|\.\d)/g, (m) => {
    attrs.pack.add(String(Number(m[1]) * Number(m[2])));
  });

  // Concentration, e.g. 100 mg/5 ml.
  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(mg|mcg|µg|g|gm|iu)\s*\/\s*(\d+(?:\.\d+)?)?\s*(ml|g|gm)(?![a-z])/g, (m) => {
    attrs.strength.add(`${mass(m[1]!, m[2]!)}/${num(m[3] ?? '1')}${m[4] === 'ml' ? 'ml' : 'g'}`);
  });

  // Combination strengths: 500/62.5 mg, 20+10+1000 mg.
  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?(?:\s*(?:mg)?\s*[/+]\s*\d+(?:\.\d+)?)+)\s*(mg|mcg|g|gm|iu)(?![a-z])/g, (m) => {
    const parts = m[1]!.split(/[/+]/).map((p) => mass(p.replace(/mg/g, '').trim(), m[2]!));
    attrs.strength.add(parts.join('+'));
  });

  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(mg|mgs|mcg|µg|ug|iu)(?![a-z])/g, (m) => {
    attrs.strength.add(mass(m[1]!, m[2]!));
  });

  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|kg)(?![a-z])/g, (m) => {
    attrs.weight.add(num(String(Number(m[1]) * (m[2] === 'kg' ? 1000 : 1))));
  });

  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(ml|mls|l|lt|ltr|litre|litres|liter|liters)(?![a-z])/g, (m) => {
    const unit = m[2]!;
    attrs.volume.add(num(String(Number(m[1]) * (unit === 'ml' || unit === 'mls' ? 1 : 1000))));
  });

  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*%/g, (m) => {
    attrs.percent.add(num(m[1]!));
  });

  take(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(cm|mm|inch|inches)(?![a-z])/g, (m) => {
    attrs.length.add(`${num(m[1]!)}${m[2]}`);
  });

  take(/(?<![a-z0-9.])(\d+)\s*-\s*(\d+)(?![a-z0-9.])/g, (m) => {
    attrs.range.add(`${num(m[1]!)}-${num(m[2]!)}`);
  });

  take(/(?<![a-z0-9.])(\d+)\s*(?:'s|s|pcs|pc|pieces|piece)(?![a-z0-9])/g, (m) => {
    attrs.pack.add(num(m[1]!));
  });

  // Incomplete trailing pack notation from OCR, e.g. "Heligo Kit 1x/".
  s = s.replace(/(?<![a-z0-9])\d+\s*x\s*\/?(?=\s*$)/g, ' ');

  for (let token of s.split(/[^a-z0-9.]+/)) {
    token = token.replace(/^\.+|\.+$/g, '');
    if (!token || STOP.has(token)) continue;
    token = ALIASES[token] ?? token;
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      attrs.number.add(num(token));
    } else if (FORMS.has(token)) {
      forms.add(token);
    } else if (/\d/.test(token) || token.length <= 2) {
      variants.add(token);
    } else {
      words.add(token);
    }
  }

  const parsed: ParsedProductDescription = {
    original: key,
    normalized: basic(key).replace(/[^a-z0-9.%]+/g, ' ').trim(),
    words,
    optionalWords,
    forms,
    variants,
    attrs,
  };
  if (cache.size > 12000) cache.clear();
  cache.set(key, parsed);
  return parsed;
}

function mass(value: string, unit: string): string {
  const n = Number(value);
  if (unit === 'g' || unit === 'gm') return `${Number((n * 1000).toFixed(6))}mg`;
  if (unit === 'mcg' || unit === 'µg' || unit === 'ug') return `${Number((n / 1000).toFixed(6))}mg`;
  if (unit === 'iu') return `${n}iu`;
  return `${n}mg`;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((v) => b.has(v));
}

function intersects(a: Set<string>, b: Set<string>): boolean {
  return [...a].some((v) => b.has(v));
}

/** Explicit differences that identify different products or variants. */
/** Tally invoices print a batch number where other suppliers print a product code. */
export function docIntCodeIsBatchNumber(line: {
  supplierProductCode?: string | null;
  proposedLots?: ReadonlyArray<{ batchNumber?: string | null }> | null;
} | null | undefined): boolean {
  const code = line?.supplierProductCode?.trim().toLowerCase();
  if (!code) return false;
  return (line?.proposedLots ?? []).some((lot) => lot.batchNumber?.trim().toLowerCase() === code);
}

export function productDescriptionConflicts(query: string | null | undefined, candidate: string | null | undefined): string[] {
  return conflicts(parseProductDescription(query), parseProductDescription(candidate));
}

function conflicts(a: ParsedProductDescription, b: ParsedProductDescription): string[] {
  if (!a.normalized || !b.normalized || a.normalized === b.normalized) return [];
  const out: string[] = [];
  const labels: Record<Attribute, string> = {
    strength: 'strength', weight: 'weight', volume: 'volume', percent: 'concentration',
    length: 'size', pack: 'pack size', range: 'size', number: 'variant',
  };

  for (const k of ['strength', 'weight', 'volume', 'percent', 'length', 'pack', 'range'] as Attribute[]) {
    const x = a.attrs[k], y = b.attrs[k];
    if (x.size && y.size && !sameSet(x, y)) out.push(labels[k]);
  }

  // A catalogue may print "Zycel 200" for "Zycel 200mg".
  // Pack counts must not satisfy a strength comparison.
  const numericValues = (p: ParsedProductDescription) => {
    const values = new Set<string>();
    for (const v of p.attrs.strength) {
      for (const n of v.split('/')[0]!.match(/\d+(?:\.\d+)?/g) ?? []) values.add(num(n));
    }
    for (const k of ['weight', 'volume', 'percent', 'number'] as Attribute[]) {
      for (const v of p.attrs[k]) values.add(v);
    }
    if (!values.size) for (const v of p.attrs.pack) values.add(v);
    return values;
  };
  const checkBare = (p: ParsedProductDescription, q: ParsedProductDescription) => {
    const qn = numericValues(q);
    for (const n of p.attrs.number) {
      if (qn.size && !qn.has(n)) return true;
    }
    return false;
  };
  if (checkBare(a, b) || checkBare(b, a)) out.push('variant');

  if (a.forms.size && b.forms.size && !intersects(a.forms, b.forms)) out.push('dosage form');

  // Shades and coded variants, e.g. Ruby Flow A2 / A3, Osteocure K2.
  const codedA = new Set([...a.variants].filter((v) => /\d/.test(v)));
  const codedB = new Set([...b.variants].filter((v) => /\d/.test(v)));
  if (codedA.size && codedB.size && !sameSet(codedA, codedB)) out.push('variant');

  const mutuallyExclusive = [
    ['adult', 'pediatric', 'infant'],
    ['black', 'white', 'blue', 'red', 'green', 'yellow', 'pink'],
    ['sr', 'mr', 'cr', 'xr', 'er'],
    ['iv', 'oral'],
  ];
  const allA = new Set([...a.words, ...a.variants]);
  const allB = new Set([...b.words, ...b.variants]);
  for (const group of mutuallyExclusive) {
    const x = new Set(group.filter((v) => allA.has(v)));
    const y = new Set(group.filter((v) => allB.has(v)));
    if (x.size && y.size && !sameSet(x, y)) out.push('variant');
  }
  return [...new Set(out)];
}

function wordMatch(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length > 4 && b.length > 4 && (a === b + 's' || b === a + 's')) return 1;
  return 0;
}

function findWord(word: string, set: Set<string>): number {
  if (set.has(word)) return 1;
  for (const other of set) {
    const m = wordMatch(word, other);
    if (m) return m;
  }
  return 0;
}

export function productSuggestionScore(query: string | null | undefined, candidate: string | null | undefined): number {
  return scoreParsed(parseProductDescription(query), parseProductDescription(candidate));
}

function scoreParsed(a: ParsedProductDescription, b: ParsedProductDescription): number {
  if (!a.normalized || !b.normalized) return 0;
  if (a.normalized === b.normalized) return 1;
  if (conflicts(a, b).length) return 0;

  // Two explicit parenthetical descriptions must agree.
  if (a.optionalWords.size && b.optionalWords.size && !sameSet(a.optionalWords, b.optionalWords)) return 0;

  // Optional parenthetical ingredients count when the other description contains them.
  const aw = new Set(a.words);
  const bw = new Set(b.words);
  for (const w of a.optionalWords) if (findWord(w, b.words) || findWord(w, b.optionalWords)) aw.add(w);
  for (const w of b.optionalWords) if (findWord(w, a.words) || findWord(w, a.optionalWords)) bw.add(w);

  if (!aw.size || !bw.size) return 0;

  const matchWords = (x: Set<string>, y: Set<string>) => {
    let matched = 0;
    const missing: string[] = [];
    for (const w of x) {
      const m = findWord(w, y);
      matched += m;
      if (!m) missing.push(w);
    }
    return { matched, missing };
  };
  const forward = matchWords(aw, bw);
  const reverse = matchWords(bw, aw);
  if (!forward.matched) return 0;

  // Every distinguishing short code must agree on both sides.
  if (!sameSet(a.variants, b.variants)) return 0;

  // The product name must agree in full. Reordered words and standard
  // abbreviations are equivalent; additional brands or variants are different products.
  if (forward.missing.length || reverse.missing.length) return 0;

  let penalty = 0;
  if (!sameSet(a.optionalWords, b.optionalWords)) {
    const unmatchedParenthetical =
      [...a.optionalWords].some((w) => !findWord(w, bw) && !findWord(w, b.optionalWords)) ||
      [...b.optionalWords].some((w) => !findWord(w, aw) && !findWord(w, a.optionalWords));
    if (unmatchedParenthetical) penalty += 0.02;
  }

  if (!sameSet(a.forms, b.forms)) {
    if (a.forms.size && b.forms.size) penalty += 0.12;
    else penalty += 0.035;
  }

  for (const k of ['strength', 'weight', 'volume', 'percent', 'length', 'pack', 'range', 'number'] as Attribute[]) {
    const x = a.attrs[k], y = b.attrs[k];
    if (sameSet(x, y)) continue;
    if (k === 'number') {
      // Bare strength already checked against the other side.
      penalty += 0.01;
      continue;
    }
    if (k === 'pack') {
      penalty += 0.025;
      continue;
    }
    // A bare numeric strength on the other side represents the same strength.
    const other = x.size ? b : a;
    const present = x.size ? x : y;
    if (k === 'strength' && other.attrs.number.size &&
        [...present].every((v) => other.attrs.number.has(v.replace(/mg$/, '')))) {
      penalty += 0.01;
      continue;
    }
    penalty += k === 'range' ? 0.3 : 0.12;
  }

  const result = Math.max(0, 1 - penalty);
  return Math.round(result * 1000) / 1000;
}

export const MIN_PRODUCT_SUGGESTION_SCORE = 0.8;

function differsOnUnspecifiedDetail(
  source: ParsedProductDescription,
  candidate: ParsedProductDescription,
  other: ParsedProductDescription,
): boolean {
  if (!source.forms.size && candidate.forms.size && other.forms.size && !intersects(candidate.forms, other.forms)) {
    return true;
  }
  for (const k of ['strength', 'weight', 'volume', 'percent', 'length', 'range'] as Attribute[]) {
    if (!source.attrs[k].size && candidate.attrs[k].size && other.attrs[k].size &&
        !sameSet(candidate.attrs[k], other.attrs[k])) {
      if (k === 'strength' && source.attrs.number.size) continue;
      return true;
    }
  }
  return false;
}

/** True when the invoice omits a detail that distinguishes this product from other catalogue products. */
export function hasUnspecifiedProductVariant(
  description: string | null | undefined,
  candidate: DocCatalogueCandidate,
  catalogue: DocCatalogueCandidate[],
): boolean {
  const a = parseProductDescription(description);
  const b = parseProductDescription(candidate.name);
  if (a.normalized === b.normalized || !a.words.size) return false;
  for (const c of catalogue) {
    if (!c.isActive || c.productId === candidate.productId) continue;
    const o = parseProductDescription(c.name);
    if (![...a.words].every((w) => findWord(w, o.words))) continue;
    // A different coded variant (for example H instead of AM) is a separate product family.
    if (![...a.variants].every((v) => o.variants.has(v))) continue;
    if (!differsOnUnspecifiedDetail(a, b, o)) continue;
    if (conflicts(a, o).length) continue;
    return true;
  }
  return false;
}

interface CatalogueIndex<T> {
  words: Map<string, T[]>;
  exact: Map<string, T[]>;
}
const catalogueIndexes = new WeakMap<object, CatalogueIndex<DocCatalogueCandidate>>();

function indexKey(word: string): string {
  return word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word;
}

function relevantCatalogue<T extends DocCatalogueCandidate>(
  a: ParsedProductDescription,
  catalogue: T[],
): T[] {
  let index = catalogueIndexes.get(catalogue) as CatalogueIndex<T> | undefined;
  if (!index) {
    index = { words: new Map(), exact: new Map() };
    const add = (map: Map<string, T[]>, key: string, c: T) => {
      const list = map.get(key);
      if (list) list.push(c);
      else map.set(key, [c]);
    };
    for (const c of catalogue) {
      if (!c.isActive) continue;
      const p = parseProductDescription(c.name);
      add(index.exact, p.normalized, c);
      for (const w of new Set([...p.words, ...p.optionalWords].map(indexKey))) {
        add(index.words, w, c);
      }
    }
    catalogueIndexes.set(catalogue, index);
  }
  const result = new Set<T>(index.exact.get(a.normalized) ?? []);
  for (const w of [...a.words, ...a.optionalWords]) {
    for (const c of index.words.get(indexKey(w)) ?? []) result.add(c);
  }
  return [...result];
}

export function rankProductSuggestions<T extends DocCatalogueCandidate>(
  description: string | null | undefined,
  catalogue: T[],
  limit = 8,
): Array<T & { score: number }> {
  const a = parseProductDescription(description);
  if (!a.normalized) return [];
  const relevant = relevantCatalogue(a, catalogue);
  const seen = new Set<string>();
  const ranked: Array<T & { score: number }> = [];
  for (const c of relevant) {
    if (!c.isActive || seen.has(c.productId)) continue;
    seen.add(c.productId);
    const score = scoreParsed(a, parseProductDescription(c.name));
    if (score >= MIN_PRODUCT_SUGGESTION_SCORE) ranked.push({ ...c, score });
  }
  const precise = ranked.filter((c) => !hasUnspecifiedProductVariant(description, c, relevant));
  precise.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name) || x.productId.localeCompare(y.productId));
  if (!precise.length) return [];
  // An exact catalogue name takes precedence over less specific alternatives.
  if (precise[0]!.score === 1) return precise.filter((c) => c.score === 1).slice(0, limit);
  return precise.slice(0, limit);
}

export interface ReviewSuggestionCandidate {
  productId?: string;
  name?: string;
  matchedOn?: string;
  score?: number;
  isActive?: boolean;
}

/** Shared presentation rule for the review table and its expanded matching controls. */
export function reviewProductSuggestions<T extends ReviewSuggestionCandidate>(
  description: string | null | undefined,
  line: {
    localProductId?: string | null;
    status: string;
    candidates?: T[];
    suggestions?: T[];
  },
): { suggestion: T | undefined; candidates: T[]; ambiguous: boolean } {
  if (line.localProductId || line.status === 'SKIPPED') {
    return { suggestion: undefined, candidates: [], ambiguous: false };
  }
  const source = line.suggestions ?? line.candidates ?? [];
  const valid = source.filter((c) => c.productId && c.name && c.isActive !== false);
  const identifiers = (line.candidates ?? []).filter((c) =>
    c.productId && c.name && c.isActive !== false &&
    c.matchedOn && c.matchedOn !== 'DESCRIPTION' &&
    !productDescriptionConflicts(description, c.name).length &&
    productSuggestionScore(description, c.name) >= MIN_PRODUCT_SUGGESTION_SCORE,
  );
  const scored = valid
    .filter((c) => productSuggestionScore(description, c.name) >= MIN_PRODUCT_SUGGESTION_SCORE)
    .map((c) => ({ c, score: productSuggestionScore(description, c.name) }));
  for (const c of identifiers) {
    if (!scored.some((x) => x.c.productId === c.productId)) {
      scored.push({ c, score: productSuggestionScore(description, c.name) });
    }
  }
  scored.sort((x, y) => y.score - x.score);
  const exact = scored.filter((x) => x.score === 1);
  const kept = exact.length ? exact : scored;
  if (!kept.length) return { suggestion: undefined, candidates: [], ambiguous: false };
  const ambiguous = kept.length > 1 && kept[0]!.score - kept[1]!.score < 0.08;
  return {
    suggestion: ambiguous ? undefined : kept[0]!.c,
    candidates: kept.map((x) => x.c),
    ambiguous,
  };
}
