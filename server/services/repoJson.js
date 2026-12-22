// Generic loader for bot-committed JSON (paper trades, etc.).
// Disk first (fast), GitHub raw fallback + 5-min revalidation so new
// workflow results appear without a redeploy. Never throws — returns null.

import { readFileSync, statSync, writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const GH_REPO = process.env.GH_REPO || 'bhalekarabhijit/alphabets';
const REVALIDATE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;

const fileCache = new Map(); // abs path -> { mtime, data }
const mem = new Map();       // relPath -> { doc, fetchedAt, etag }

function absPath(relPath) {
  return join(__dirname, '..', '..', relPath);
}

function loadDisk(abs) {
  try {
    const mtime = statSync(abs).mtimeMs;
    const hit = fileCache.get(abs);
    if (hit && hit.mtime === mtime) return hit.data;
    const data = JSON.parse(readFileSync(abs, 'utf-8'));
    fileCache.set(abs, { mtime, data });
    return data;
  } catch {
    return null;
  }
}

async function fetchRemote(relPath, etag = null) {
  try {
    const headers = { 'User-Agent': 'Alphabets/1.0' };
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetch(`https://raw.githubusercontent.com/${GH_REPO}/main/${relPath}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers,
    });
    if (res.status === 304) return { notModified: true, etag: res.headers.get('etag') || etag };
    if (!res.ok) return null;
    const data = await res.json();
    return { data, etag: res.headers.get('etag') || null };
  } catch {
    return null;
  }
}

function isRevalidateDisabled() {
  return process.env.GITHUB_ACTIONS === 'true' || process.env.DISABLE_REPO_REVALIDATE === '1';
}

async function revalidateRepoJson(relPath, abs, currentDoc) {
  const prevEtag = mem.get(relPath)?.etag || null;
  const res = await fetchRemote(relPath, prevEtag);
  if (!res) return currentDoc;
  if (res.notModified) {
    mem.set(relPath, { doc: currentDoc, fetchedAt: Date.now(), etag: res.etag });
    return currentDoc;
  }
  const remote = res.data;
  if (!remote) return currentDoc;

  const unchanged = currentDoc != null && JSON.stringify(remote) === JSON.stringify(currentDoc);
  mem.set(relPath, { doc: unchanged ? currentDoc : remote, fetchedAt: Date.now(), etag: res.etag });
  if (unchanged) return currentDoc;

  if (!isRevalidateDisabled()) {
    try {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, JSON.stringify(remote, null, 2));
      fileCache.delete(abs);
    } catch { /* ephemeral/read-only FS: ignore */ }
  }
  return remote;
}

export async function loadRepoJson(relPath) {
  const now = Date.now();
  const entry = mem.get(relPath);
  if (entry && now - entry.fetchedAt < REVALIDATE_MS) return entry.doc;

  const abs = absPath(relPath);
  let doc = loadDisk(abs) || entry?.doc || null;

  if (doc) {
    mem.set(relPath, { doc, fetchedAt: now, etag: entry?.etag || null });
    // In GitHub Actions / batch jobs, the checked-out repo IS origin/main;
    // revalidating from raw.githubusercontent.com would dirty tracked JSON files.
    if (!isRevalidateDisabled()) {
      revalidateRepoJson(relPath, abs, doc).catch(() => {});
    }
    return doc;
  }

  doc = await revalidateRepoJson(relPath, abs, null);
  mem.set(relPath, { doc, fetchedAt: now, etag: mem.get(relPath)?.etag || null });
  return doc;
}
