// Search v1: keyword + tag scoring over an index built at build time.
// Pure functions, no network. v2 (embeddings) can replace `searchIndex` and fall
// back to it on any error; the UI only depends on the SearchHit shape.

export type IndexEntry = {
  slug: string;
  title: string;
  term: string;
  discipline: string[];
  tags: string[];
  tools: string[];
  role: string;
  tier: 1 | 2 | 3;
  foundational: boolean;
  thumb?: string;
  thumbPos?: string;
  body: string; // all written text + searchText
};

export type SearchHit = {
  entry: IndexEntry;
  score: number; // 0..1 after tier weight
  pct: number; // 0..100, shown as the match bar
  why: string;
  matchedTerms: string[];
};

const TIER_WEIGHT = { 1: 1, 2: 0.85, 3: 0.7 } as const;
const FIELD_WEIGHT = { title: 3, tags: 3, tools: 3, discipline: 2, role: 1.5, body: 1 } as const;
type Field = keyof typeof FIELD_WEIGHT;

// Filler common in job postings. Words not in any project are ignored anyway;
// this list only stops very common words from matching body text.
const STOP = new Set(
  `a an and are as at be but by can for from has have i in into is it its of on or our that the their them this to we with you your will work
  working experience team strong ability skills knowledge looking intern internship role junior senior years year plus able using use used
  etc including such other who what how about all any more new well across help ensure must should would also like responsibilities requirements artist artists creative build building write
  show me my find see some not no so if
  preferred qualifications candidate job position company studio within both one two own make made out up get set based level`
    .split(/\s+/)
    .filter(Boolean),
);

// Words that never mean anything on their own. The rest of STOP still counts when a
// search is made only of such words ("team", "artist").
const GRAMMAR = new Set(
  `a an and are as at be but by can for from has have i in into is it its of on or our that the their them this to we with you your will etc
  such other who what how about all any more so if not no me my show find see some`.split(/\s+/),
);

export function normalize(s: string) {
  return ` ${s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9+#\s-]/g, " ").replace(/\s+/g, " ").trim()} `;
}

// "shade", "shaded", "shades" and "shading" all become "shad".
function stem(w: string) {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("e")) return w.slice(0, -1);
  return w;
}

export function tokens(s: string) {
  return normalize(s)
    .split(/[\s-]+/)
    .filter((w) => w && !STOP.has(w) && !/^\d$/.test(w))
    .map(stem);
}

const tokensOfAll = (s: string) => normalize(s).trim().split(/[\s-]+/).map(stem);

// Every synonym mapped to its group's key, longest phrase first.
function buildSynonyms(groups: string[][]) {
  const pairs: [string, string][] = [];
  for (const g of groups) for (const term of g) pairs.push([normalize(term).trim(), g[0]]);
  return new Map(pairs.sort((a, b) => b[0].length - a[0].length));
}

// Expand text into a set of searchable keys. Phrases are taken out as they match,
// so "After Effects" doesn't also count as "effects", or "Hunger Games" as "games".
const keysOf = (text: string, syn: Map<string, string>) => expand(text, syn).keys;

function expand(text: string, syn: Map<string, string>) {
  const keys = new Set<string>();
  let n = normalize(text);
  for (const [term, canon] of syn) {
    const phrase = ` ${term} `;
    if (!n.includes(phrase)) continue;
    keys.add(`=${canon}`);
    while (n.includes(phrase)) n = n.replace(phrase, " ");
    // Parts of a phrase ("hunger" in "Hunger Games") only count when nothing else matches.
    if (term.includes(" ")) for (const t of tokens(term)) keys.add(`~${t}`);
  }
  for (const t of tokens(n)) keys.add(syn.has(t) ? `=${syn.get(t)}` : t);
  return { keys, leftover: n };
}

// Typos: one slip in a short word, two in a long one. Swapped letters count as one.
function typo(a: string, b: string) {
  if (Math.min(a.length, b.length) < 4 || a[0] !== b[0]) return false;
  const max = a.length >= 8 ? 2 : 1;
  if (Math.abs(a.length - b.length) > max) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  const dist = d[a.length][b.length];
  // Four-letter words are too close to each other for anything but a swap ("nuek").
  if (a.length === 4) return dist === 1 && b.length === 4 && [...a].sort().join() === [...b].sort().join();
  return dist > 0 && dist <= max;
}

// Searches this short are someone typing, not a pasted posting, so unknown words get a second try.
const SHORT_QUERY = 6;
const RELATED_WEIGHT = 0.5;

export function searchIndex(
  index: IndexEntry[],
  query: string,
  synonyms: string[][] = [],
  related: Record<string, string> = {},
): SearchHit[] {
  const syn = buildSynonyms(synonyms);
  const cache = new Map<string, Set<string>>();
  const keysFor = (text: string) => {
    let keys = cache.get(text);
    if (!keys) cache.set(text, (keys = keysOf(text, syn)));
    return keys;
  };
  // Each tag or tool is its own phrase, so words never run across two of them.
  const keysOfList = (list: string[]) => new Set(list.flatMap((t) => [...keysFor(t)]));

  // Pre-compute field keys per entry.
  const fields = index.map((e) => {
    const f: Record<Field, Set<string>> = {
      title: keysFor(e.title),
      tags: keysOfList(e.tags),
      tools: keysOfList(e.tools),
      discipline: keysOfList(e.discipline),
      role: keysFor(e.role),
      body: keysFor(e.body),
    };
    return f;
  });

  // Only query keys that exist somewhere in the corpus count; this is what lets a
  // pasted job description work without its filler dragging every score down.
  const vocab = new Set<string>();
  for (const f of fields) for (const set of Object.values(f)) for (const k of set) vocab.add(k);

  // Each key searched, with how much it counts and, if it isn't what was typed, what to call it.
  const wanted = new Map<string, { weight: number; note?: string }>();
  const want = (keys: Iterable<string>, weight = 1, note?: string) => {
    let found = false;
    for (const k of keys) {
      if (k.startsWith("~") || !vocab.has(k)) continue;
      found = true;
      if (!wanted.has(k)) wanted.set(k, { weight, note });
    }
    return found;
  };

  // Related terms come out first, phrases before words, when no title, tag, tool or discipline has the word.
  const strong = new Set<string>();
  for (const f of fields) for (const name of ["title", "tags", "tools", "discipline"] as const) for (const k of f[name]) strong.add(k);
  let rest = normalize(query);
  const nearby: [string, string][] = [];
  for (const [term, to] of Object.entries(related).sort((a, b) => b[0].length - a[0].length)) {
    const phrase = ` ${normalize(term).trim()} `;
    if (!rest.includes(phrase)) continue;
    const own = [...keysOf(term, syn)].filter((k) => !k.startsWith("~"));
    if (!term.includes(" ") && own.some((k) => strong.has(k))) continue;
    if (!term.includes(" ")) want(own); // still worth showing if it's only in the write-up
    rest = rest.replace(phrase, " ");
    nearby.push([term, to]);
  }

  const typedQuery = expand(rest, syn);
  want(typedQuery.keys);
  for (const [term, to] of nearby) want(keysOf(to, syn), RELATED_WEIGHT, `related to ${term}: ${to}`);

  if (normalize(query).trim().split(" ").length <= SHORT_QUERY) {
    // Words worth guessing at: titles, tags, tools, disciplines and every synonym.
    const words = new Set<string>();
    for (const e of index)
      for (const t of [e.title, ...e.tags, ...e.tools, ...e.discipline])
        for (const w of normalize(t).trim().split(/[\s-]+/)) if (w.length > 2 && !STOP.has(w)) words.add(w);
    for (const term of syn.keys()) if (!term.includes(" ")) words.add(term);
    const known = (w: string) => [...keysOf(w, syn)].some((k) => !k.startsWith("~") && vocab.has(k));

    for (const w of typedQuery.leftover.trim().split(/[\s-]+/)) {
      if (w.length < 3 || STOP.has(w) || known(w)) continue;
      const list = [...words].filter(known);
      const part = `~${stem(w)}`;
      if (vocab.has(part)) {
        wanted.set(part, { weight: 1 });
        continue;
      }
      // Two words run together: "toonshader".
      let split = false;
      for (let i = 3; i <= w.length - 3 && !split; i++) {
        const [a, b] = [w.slice(0, i), w.slice(i)];
        if (words.has(a) && words.has(b) && known(a) && known(b)) split = want([...keysOf(a, syn), ...keysOf(b, syn)]);
      }
      if (split) continue;
      // The start of a word ("anim"), or else a misspelling ("shadr").
      const starts = list.filter((x) => x.startsWith(w));
      for (const x of starts.length ? starts : list.filter((x) => typo(w, x))) want(keysOf(x, syn));
    }

    // Nothing but everyday words ("team", "artist"): look for those after all.
    if (!wanted.size) {
      const soft = new Set(normalize(query).trim().split(/[\s-]+/).filter((w) => w.length > 2 && !GRAMMAR.has(w)).map(stem));
      for (const k of soft) {
        let any = false;
        index.forEach((e, i) => {
          for (const field of Object.keys(FIELD_WEIGHT) as Field[]) {
            const v = e[field];
            if (!(Array.isArray(v) ? v.join(" ") : v)) continue;
            const has = normalize(Array.isArray(v) ? v.join(" ") : v).trim().split(/[\s-]+/).some((x) => stem(x) === k);
            if (has) (fields[i][field] = new Set(fields[i][field])).add(k), (any = true);
          }
        });
        if (any) wanted.set(k, { weight: 1 });
      }
    }
  }
  const effective = [...wanted.keys()];
  // Stems read badly in "why it matched", so remember the words as typed.
  const asTyped = new Map<string, string>();
  for (const w of normalize(query).split(/[\s-]+/)) if (w) asTyped.set(stem(w), w);
  if (!effective.length) return [];

  // Five strong matches count as a perfect fit, so a long pasted posting can still score high.
  const maxPossible = Math.min(effective.length, 5) * FIELD_WEIGHT.title;

  // A word found in few projects says more than one found everywhere. Used to break ties.
  const rarity = new Map(effective.map((k) => [k, 1 / (fields.filter((f) => Object.values(f).some((s) => s.has(k))).length || 1)]));

  // Display labels for "why it matched": tags/tools/discipline whose keys hit.
  const labelFor = (e: IndexEntry, k: string) =>
    [...e.tags, ...e.tools, ...e.discipline].find((t) => keysFor(t).has(k) || tokensOfAll(t).includes(k));

  const hits: (SearchHit & { rare: number })[] = [];
  index.forEach((entry, i) => {
    let raw = 0;
    let rare = 0;
    const notes = new Set<string>();
    const labels = new Set<string>();
    const bodyWords: string[] = [];
    const titleWords: string[] = [];
    for (const k of effective) {
      let best = 0;
      let bestField: Field | null = null;
      for (const field of Object.keys(FIELD_WEIGHT) as Field[]) {
        if (fields[i][field].has(k) && FIELD_WEIGHT[field] > best) {
          best = FIELD_WEIGHT[field];
          bestField = field;
        }
      }
      if (!bestField) continue;
      const { weight, note } = wanted.get(k)!;
      raw += best * weight;
      rare += best * weight * rarity.get(k)!;
      if (note) {
        notes.add(note);
        continue;
      }
      const label = labelFor(entry, k);
      if (label) labels.add(label);
      else if (bestField === "title") titleWords.push(k);
      else if (bestField === "body" || bestField === "role") bodyWords.push(k);
    }
    if (raw === 0) return;
    const score = Math.min(1, raw / maxPossible) * TIER_WEIGHT[entry.tier];
    // Only names what actually matched: tags, tools and disciplines, then title words, then words in the text.
    const typed = (k: string) => asTyped.get(k.replace(/^[=~]/, "")) ?? k.replace(/^[=~]/, "");
    const words = bodyWords.map(typed);
    const parts = [...[...labels].slice(0, 5), ...titleWords.map(typed)];
    if (words.length) parts.push(`in the write-up: ${words.slice(0, 4).join(", ")}`);
    parts.push(...[...notes].slice(0, 3));
    hits.push({
      rare,
      entry,
      score,
      pct: Math.max(1, Math.round(score * 100)),
      why: parts.join(", "),
      matchedTerms: [...labels],
    });
  });

  return hits.sort((a, b) => b.score - a.score || b.rare - a.rare || a.entry.title.localeCompare(b.entry.title));
}

// Foundational matches: hidden unless they clear the threshold, capped by default.
export const FOUNDATIONAL_THRESHOLD = 0.25;
export const FOUNDATIONAL_CAP = 3;
