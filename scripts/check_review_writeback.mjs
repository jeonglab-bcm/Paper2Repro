// Offline audit of a submitted GitHub review against the updated results.json files.
// The browser never needs repository contents:write permission.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DECISIONS_SCHEMA, REASON_KINDS, VERDICTS } from "../review-site/core.js";

export function checkWriteback(review, papers) {
  const url = review.html_url, by = review.user?.login;
  const pr = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)#pullrequestreview-\d+$/.exec(url);
  assert.ok(pr && by && /^[0-9a-f]{40}$/.test(review.commit_id), "Expected a submitted GitHub PR review");
  const blocks = [...review.body.replaceAll("\r\n", "\n").matchAll(
    /^\*\*Review blocks for results\.json\*\* \(by and url: this review\)\n\n(`{3,})json\n([\s\S]*?)\n\1$/gm)];
  assert.equal(blocks.length, 1, "Expected one decision block");
  const payload = JSON.parse(blocks[0][2]);
  assert.equal(payload.schema, DECISIONS_SCHEMA);
  assert.equal(payload.repo.toLowerCase(), pr[1].toLowerCase());
  assert.equal(payload.pull, Number(pr[2]));
  assert.equal(payload.sha, review.commit_id);
  assert.ok(Array.isArray(payload.reviews) && payload.reviews.length, "No changed verdicts");

  const rows = new Map(), attributed = new Set(), seen = new Set();
  for (const paper of papers) {
    const id = paper.paper.id;
    assert.ok(id && !rows.has(id), `Missing or duplicate paper: ${id}`);
    const items = new Map();
    rows.set(id, items);
    for (const item of paper.items) {
      assert.ok(item.id && !items.has(item.id), `Missing or duplicate item in ${id}: ${item.id}`);
      items.set(item.id, item);
      if (item.review?.url === url) attributed.add(item);
    }
  }
  for (const d of payload.reviews) {
    const items = rows.get(d.paper), item = items?.get(d.item), key = `${d.paper}: ${d.item}`;
    assert.ok(item && !seen.has(item), `Missing or duplicate target: ${key}`);
    seen.add(item);
    assert.ok(["agrees", "partly", "differs"].includes(d.verdict) && VERDICTS.includes(d.computed), key);
    assert.ok(REASON_KINDS.includes(d.reason?.kind) && d.reason.text.trim(), `Invalid reason: ${key}`);
    if (d.reason.kind === "follows") {
      assert.ok(items.has(d.reason.item) && d.reason.item !== d.item, `Invalid reference: ${key}`);
    }
    assert.equal(item.verdict, d.verdict, key);
    assert.ok(attributed.delete(item), `Missing review attribution: ${key}`);
    assert.equal(item.review.by, by, key);
    for (const field of ["verdict", "computed", "reason"]) {
      assert.deepEqual(item.review[field], d[field], `${key}: ${field} differs`);
    }
  }
  assert.equal(attributed.size, 0, "Additional items incorrectly attributed to this review");
  return seen.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [review, ...papers] = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, "utf8")));
  console.log(`Verified ${checkWriteback(review, papers)} changed verdicts.`);
}
