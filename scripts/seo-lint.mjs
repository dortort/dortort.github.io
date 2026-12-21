#!/usr/bin/env node
// SEO lint — validates Hugo build output for SEO regressions.
// Skips alias/redirect pages and special layouts.
// Exit codes: 0 = pass (warnings OK), 1 = errors found

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import matter from 'gray-matter';

const PUBLIC = process.argv[2] || 'public';
let errors = 0;
let warnings = 0;

function error(msg) { console.log(`ERROR: ${msg}`); errors++; }
function warn(msg) { console.log(`WARN: ${msg}`); warnings++; }

function findFiles(dir, name) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...findFiles(full, name));
    else if (entry.name === name) results.push(full);
  }
  return results;
}

function isRedirect(html) {
  return /http-equiv=["']?refresh/i.test(html);
}

function isExcluded(filePath, html) {
  if (filePath.includes('/cv-pdf/')) return true;
  if (isRedirect(html)) return true;
  return false;
}

function extractTitle(html) {
  const m = html.match(/<title>([^<]*)<\/title>/);
  return m ? m[1] : null;
}

function extractDescription(html) {
  const m = html.match(/<meta name=(?:")?description(?:")? content="([^"]*?)"/);
  return m ? m[1] : null;
}

// Returns the attributes of every <link> tag. Handles the unquoted attribute
// values that `hugo --minify` produces (e.g. rel=alternate).
function extractLinks(html) {
  return [...html.matchAll(/<link\b([^>]*)>/gi)].map(([, attrString]) => {
    const attrs = {};
    for (const [, name, dq, sq, bare] of attrString.matchAll(/([^\s=\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      attrs[name.toLowerCase()] = dq ?? sq ?? bare ?? '';
    }
    return attrs;
  });
}

function isTagPage(filePath) {
  return filePath.includes('/tags/');
}

// Load all HTML pages
const pages = findFiles(PUBLIC, 'index.html').map(filePath => ({
  filePath,
  rel: relative(PUBLIC, filePath),
  html: readFileSync(filePath, 'utf8'),
}));

// 1. Meta descriptions
console.log('\n--- Checking meta descriptions ---');
for (const { rel, html, filePath } of pages) {
  if (isExcluded(filePath, html)) continue;
  if (!extractDescription(html)) {
    error(`Missing meta description: ${rel}`);
  }
}

// 2. Post frontmatter descriptions
console.log('\n--- Checking post frontmatter descriptions ---');
const postFiles = readdirSync('content/posts')
  .filter(f => f.endsWith('.md') && f !== '_index.md')
  .map(f => join('content/posts', f));
for (const filePath of postFiles) {
  const { data } = matter(readFileSync(filePath, 'utf8'));
  if (!data.description) {
    error(`Post missing frontmatter description: ${relative('.', filePath)}`);
  }
}

// 3. Duplicate titles
console.log('\n--- Checking for duplicate titles ---');
const titleMap = new Map();
for (const { rel, html, filePath } of pages) {
  if (isExcluded(filePath, html)) continue;
  const title = extractTitle(html);
  if (!title) continue;
  if (titleMap.has(title)) {
    error(`Duplicate title "${title}"\n  - ${titleMap.get(title)}\n  - ${rel}`);
  } else {
    titleMap.set(title, rel);
  }
}

// 4. Title length (skip tags)
console.log('\n--- Checking title lengths ---');
for (const { rel, html, filePath } of pages) {
  if (isExcluded(filePath, html) || isTagPage(filePath)) continue;
  const title = extractTitle(html);
  if (title && title.length > 60) {
    warn(`Title too long (${title.length} chars): ${title}\n  ${rel}`);
  }
}

// 5. Missing OG images
console.log('\n--- Checking OG images ---');
for (const filePath of postFiles) {
  const slug = filePath.split('/').pop().replace('.md', '');
  const ogPath = join('static', 'images', 'og', `${slug}.png`);
  if (!existsSync(ogPath)) {
    error(`Missing OG image: ${ogPath} (for ${relative('.', filePath)})`);
  }
}

// 6. Description length (skip tags)
console.log('\n--- Checking description lengths ---');
for (const { rel, html, filePath } of pages) {
  if (isExcluded(filePath, html) || isTagPage(filePath)) continue;
  const desc = extractDescription(html);
  if (desc && desc.length > 160) {
    warn(`Description too long (${desc.length} chars): ${desc.slice(0, 80)}...\n  ${rel}`);
  }
}

// 7. RSS auto-discovery: every page advertises exactly one RSS feed, the
// site-wide feed, and plain-text outputs (llms.txt) are never advertised.
console.log('\n--- Checking RSS auto-discovery links ---');
const siteFeedPath = join(PUBLIC, 'index.xml');
const siteFeedUrl = existsSync(siteFeedPath)
  ? readFileSync(siteFeedPath, 'utf8').match(/<atom:link href="([^"]+)" rel="self"/)?.[1]
  : null;
if (!siteFeedUrl) {
  error(`Site RSS feed or its atom:link self URL not found: ${siteFeedPath}`);
} else {
  const homePath = join(PUBLIC, 'index.html');
  if (!pages.some(({ filePath }) => filePath === homePath)) {
    error(`Home page not found: ${homePath}`);
  }
  for (const { rel, html, filePath } of pages) {
    if (isExcluded(filePath, html)) continue;
    const alternates = extractLinks(html)
      .filter(attrs => (attrs.rel || '').toLowerCase().split(/\s+/).includes('alternate'));
    const rssLinks = alternates.filter(attrs => attrs.type === 'application/rss+xml');
    if (rssLinks.length !== 1) {
      error(`Expected 1 RSS auto-discovery link, found ${rssLinks.length}: ${rel}`);
    } else if (rssLinks[0].href !== siteFeedUrl) {
      error(`RSS auto-discovery link points to ${rssLinks[0].href}, expected ${siteFeedUrl}: ${rel}`);
    }
    for (const attrs of alternates) {
      if (attrs.type === 'text/plain') {
        error(`Unexpected plain-text alternate link to ${attrs.href}: ${rel}`);
      }
    }
  }
}

console.log(`\n=== Results: ${errors} error(s), ${warnings} warning(s) ===`);

if (errors > 0) {
  console.log('FAIL: SEO lint found errors');
  process.exit(1);
}

console.log('PASS: SEO lint passed');
