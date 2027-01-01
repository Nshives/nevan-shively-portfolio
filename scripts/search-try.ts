// Prints the top results for any searches, e.g. npm run search:try -- "shader" "maya props"
import { loadProjects, toIndexEntry } from "../src/lib/projects";
import { searchIndex } from "../src/lib/search";
import { relatedTerms, searchSynonyms } from "../src/config/site";

const index = loadProjects().map(toIndexEntry);
const find = (q: string) => searchIndex(index, q, searchSynonyms, relatedTerms);

// With no searches given: every title, tag, tool and discipline must find its own project,
// and every synonym and related term must find something.
if (process.argv.length < 3) {
  const bad: string[] = [];
  for (const e of index)
    for (const t of [e.title, ...e.tags, ...e.tools, ...e.discipline])
      if (!find(t).some((h) => h.entry.slug === e.slug)) bad.push(`"${t}" misses ${e.slug}`);
  for (const t of [...searchSynonyms.flat(), ...Object.keys(relatedTerms)]) if (!find(t).length) bad.push(`"${t}" finds nothing`);
  // Ways people type it, typos included.
  for (const t of ["shader", "shaders", "Shader.", "shade", "shading", "toonshader", "shadr", "cel shaded"])
    if (find(t)[0]?.entry.slug !== "toon-shader") bad.push(`"${t}" doesn't put toon-shader first`);
  console.log(bad.length ? bad.join("\n") : "every search term works");
  process.exit(bad.length ? 1 : 0);
}

for (const q of process.argv.slice(2)) {
  const hits = find(q);
  console.log(`${hits.length ? "  " : "!!"} ${q} [${hits.length}] ${hits.slice(0, 5).map((h) => `${h.entry.slug} ${h.pct}`).join(", ")}${hits[0] ? `  <${hits[0].why}>` : ""}`);
}
