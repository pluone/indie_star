// Hand-curated corrections layered on top of what the upstream READMEs say.
//
// The site is a mirror: every sync (scripts/sync-content.mjs) rebuilds site-data.json from
// upstream. Upstream is a community list and is occasionally wrong — a project URL that has since
// turned into a copycat site or expired, say. Fixing the `data` branch (or the generated file)
// would be undone by the next sync within minutes, so the corrections live here, on `main`, and
// are re-applied on every sync and every build.
//
// Keyed by `slug` rather than by name or URL: the slug is sha1(author + name + board) and does NOT
// include the URL, so correcting a URL keeps the project's page path — and with it the giscus
// discussion thread (mapped by pathname) plus its likes and comments.
//
// Schema, in scripts/curation/overrides.json:
//   {
//     "overrides": [
//       { "slug": "04f805612039", "url": "https://…", "reason": "…", "reportedAt": "YYYY-MM-DD" }
//     ],
//     "hidden": [
//       { "slug": "…", "reason": "…", "reportedAt": "YYYY-MM-DD" }
//     ]
//   }
//
// `reason` is required — this file is the only audit trail for why a mirror deviates from upstream.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_CURATION_PATH = path.resolve(__dirname, "..", "curation", "overrides.json");

const BOARDS = ["main", "game", "programmer"];
const SLUG_RE = /^[0-9a-f]{12}$/;

function fail(filePath, message) {
  throw new Error(`[curation] ${filePath}: ${message}`);
}

function collectEntries(filePath, doc, key) {
  const list = doc[key] ?? [];
  if (!Array.isArray(list)) fail(filePath, `"${key}" must be an array.`);

  const map = new Map();
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      fail(filePath, `every "${key}" entry must be an object.`);
    }
    const { slug, reason } = entry;
    if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
      fail(filePath, `invalid slug ${JSON.stringify(slug)} in "${key}" — expected 12 lowercase hex chars.`);
    }
    if (typeof reason !== "string" || reason.trim() === "") {
      fail(filePath, `"${key}" entry ${slug} needs a non-empty "reason" (it is the only audit trail).`);
    }
    if (map.has(slug)) fail(filePath, `duplicate "${key}" entry for slug ${slug}.`);
    map.set(slug, entry);
  }
  return map;
}

function loadCuration(filePath, log) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf-8");
  } catch (err) {
    // A checkout that predates this file (or a throwaway fixture) simply has no curation.
    if (err.code === "ENOENT") {
      log.warn(`[curation] ${filePath} not found — running without curation.`);
      return { overrides: new Map(), hidden: new Map() };
    }
    throw err;
  }

  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    fail(filePath, `not valid JSON (${err.message}).`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    fail(filePath, "top level must be an object with \"overrides\" and/or \"hidden\" arrays.");
  }

  const overrides = collectEntries(filePath, doc, "overrides");
  const hidden = collectEntries(filePath, doc, "hidden");

  for (const [slug, entry] of overrides) {
    if (hidden.has(slug)) fail(filePath, `slug ${slug} appears in both "overrides" and "hidden" — pick one.`);
    if (typeof entry.url !== "string" || entry.url.trim() === "") {
      fail(filePath, `override ${slug} needs a non-empty "url".`);
    }
    let parsed;
    try {
      parsed = new URL(entry.url);
    } catch {
      fail(filePath, `override ${slug} has an invalid url ${JSON.stringify(entry.url)}.`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      fail(filePath, `override ${slug} must use http(s), got ${parsed.protocol}.`);
    }
  }

  return { overrides, hidden };
}

/**
 * Applies scripts/curation/overrides.json to a `{ main, game, programmer }` object of projects.
 * Returns a new object; the input is left untouched.
 *
 * Options:
 *   filePath   — curation file to read (defaults to scripts/curation/overrides.json)
 *   log        — console-like object; default console
 *   warnStale  — warn about entries that matched no project. Keep it on when applying to a fresh
 *                upstream parse (sync-content.mjs); turn it off when applying to data that has
 *                already been curated (fetch-data.mjs), where a hidden entry is *supposed* to be
 *                absent and a miss therefore says nothing.
 */
export function applyCuration(boards, { filePath = DEFAULT_CURATION_PATH, log = console, warnStale = true } = {}) {
  const { overrides, hidden } = loadCuration(filePath, log);

  const matched = new Set();
  const next = {};
  let changed = false;

  for (const board of BOARDS) {
    const list = boards[board] ?? [];
    const kept = [];

    for (const project of list) {
      const override = overrides.get(project.slug);
      if (override) {
        matched.add(project.slug);
        if (project.url === override.url) {
          // Already corrected (e.g. the `data` branch was refreshed after this override landed).
          kept.push(project);
        } else {
          changed = true;
          log.log(`[curation] ${board}/${project.slug} "${project.name}": url ${project.url} -> ${override.url}`);
          kept.push({ ...project, url: override.url });
        }
        continue;
      }

      if (hidden.has(project.slug)) {
        matched.add(project.slug);
        changed = true;
        log.log(`[curation] ${board}/${project.slug} "${project.name}": hidden`);
        continue;
      }

      kept.push(project);
    }

    next[board] = kept;
  }

  const stale = [...overrides.keys(), ...hidden.keys()].filter((slug) => !matched.has(slug));
  if (warnStale) {
    for (const slug of stale) {
      const what = overrides.has(slug) ? `url -> ${overrides.get(slug).url}` : "hidden";
      log.warn(
        `[curation] stale entry ${slug} (${what}) matches no project — upstream may have renamed or removed it, or it was fixed upstream; review ${filePath}.`,
      );
    }
  }

  return { boards: next, changed, stale };
}
