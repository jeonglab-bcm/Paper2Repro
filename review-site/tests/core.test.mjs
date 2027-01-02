// The rules of the review page, without a browser:  node --test review-site/tests/core.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import * as core from "../core.js";
import { checkWriteback } from "../../scripts/check_review_writeback.mjs";

const { RESULTS } = createRequire(import.meta.url)("./fixture.cjs");

test("an exported review reaches the named paper and item, not just another row with the same verdict", () => {
  const sha = "a".repeat(40), by = "reviewer", url = "https://github.com/o/r/pull/7#pullrequestreview-501";
  const reason = { kind: "judgment", text: "Check the missing control and the axis labels." };
  const decision = { paper: "PMC1", item: "table1", computed: "differs", verdict: "partly", reason };
  const body = core.reviewBlocksText([decision], { repo: "o/r", pull: 7, sha });
  const review = { body, commit_id: sha, user: { login: by }, html_url: url };
  const item = { id: "table1", verdict: "partly", review: { computed: "differs", verdict: "partly", reason, by, url } };
  const results = { paper: { id: "PMC1" }, items: [item, { id: "table2" }] };
  assert.equal(checkWriteback(review, [results]), 1);
  for (const mutate of [
    (r) => { r.paper.id = "PMC2"; },
    (r) => { r.items[0].id = "table3"; },
    (r) => { r.items[1].review = r.items[0].review; },
    (r) => { r.items[0].review.reason.text = "A different reason"; },
    (r) => { r.items[0].verdict = "agrees"; },
    (r) => { r.items[0].review.computed = "agrees"; },
    (r) => { r.items[0].review.by = "another"; },
    (r) => { r.items.push(r.items[0]); },
  ]) {
    const changed = structuredClone(results);
    mutate(changed);
    assert.throws(() => checkWriteback(review, [changed]));
  }
  assert.throws(() => checkWriteback({ ...review, commit_id: "b".repeat(40) }, [results]));
  assert.throws(() => checkWriteback({ ...review, body: `${body}\n${body}` }, [results]));
});

test("a pasted link is read as a pull request, a branch or a repository", () => {
  const pull = { owner: "o", repo: "r", kind: "pull", number: 40 };
  for (const text of ["https://github.com/o/r/pull/40", "github.com/o/r/pull/40/files#diff-1", " https://github.com/o/r/pull/40/commits/abc ", "o/r#40"]) {
    assert.deepEqual(core.parseLink(text), pull, text);
  }
  assert.deepEqual(core.parseLink("#40", "o/r"), pull);
  assert.deepEqual(core.parseLink("https://github.com/o/r/tree/claude/some-branch"), { owner: "o", repo: "r", kind: "branch", branch: "claude/some-branch" });
  assert.deepEqual(core.parseLink("https://github.com/o/r/compare/main...feature"), { owner: "o", repo: "r", kind: "branch", branch: "feature", base: "main" });
  assert.deepEqual(core.parseLink("https://github.com/o/r"), { owner: "o", repo: "r", kind: "repo" });
  assert.deepEqual(core.parseLink("o/r@my-branch"), { owner: "o", repo: "r", kind: "branch", branch: "my-branch" });
  assert.equal(core.parseLink("https://example.org/o/r/pull/40"), null);
  assert.equal(core.parseLink(""), null);
});

test("a review has an address that leaves in-page anchors free", () => {
  const branch = { owner: "o", repo: "r", kind: "branch", branch: "claude/a b" };
  assert.equal(core.routeOf({ owner: "o", repo: "r", kind: "pull", number: 40 }), "?r=o/r/pull/40");
  assert.equal(core.routeOf(branch), "?r=o/r/tree/claude/a%20b");
  assert.deepEqual(core.parseRoute(core.routeOf(branch)), branch);
  assert.deepEqual(core.parseRoute("?url=https://github.com/o/r/pull/40"), { owner: "o", repo: "r", kind: "pull", number: 40 });
  assert.equal(core.parseRoute(""), null);
});

test("printed tolerance is half a unit of the last printed digit", () => {
  const tol = { printed: true };
  assert.equal(core.fieldMatches({ expected: "81.91", observed: 81.912 }, tol), true);
  assert.equal(core.fieldMatches({ expected: "79.96", observed: 78.88 }, tol), false);
  assert.equal(core.fieldMatches({ expected: 0.5, observed: 0.503 }, { abs: 0.005 }), true);
  assert.equal(core.fmtObs(78.8765, "79.96"), "78.88");
  assert.equal(core.fmtObs(525, "525"), "525");
  assert.equal(core.fmtExp(0.773), "0.773");
});

test("results.json with NaN, as Python writes it, is read", () => {
  assert.equal(core.parseResults('{"items": [{"id": "a", "x": NaN, "y": [1, -Infinity]}]}').items[0].x, null);
  assert.equal(core.parseResults('{"items": [{"label": "NaN, as text"}]}').items[0].label, "NaN, as text");
  assert.equal(core.parseResults("not json"), null);
  assert.equal(core.parseResults('{"no": "items"}'), null);
});

test("fields are laid out as the paper's table, or as a list", () => {
  const [kind, { rows, cols, cells }] = core.shapeFields(core.fieldsOf(RESULTS.items[1]));
  assert.deepEqual([kind, rows, cols], ["matrix", ["A", "B"], ["ACC", "SN"]]);
  assert.ok(cells.get("A\x1fACC").error);
  assert.equal(cells.get("A\x1fSN").match, true);
  assert.equal(core.measureOf(RESULTS.items[1]), "2 of 3 as printed, 1 paper error");
  // values along an axis are a list too: the page draws no charts of its own
  const along = Array.from({ length: 6 }, (_, i) => ({ name: `ACC at LG ${i + 1}`, a: 0.7 + i / 100, b: 0.71, match: false, error: null }));
  assert.equal(core.shapeFields(along)[0], "list");
  assert.equal(core.shapeFields([{ name: "one", a: 1, b: 1 }])[0], "list");
});

test("files are sorted by what a reviewer reads", () => {
  const cases = {
    "PMC1/package/src/m/core.py": "method",
    "PMC1/figure-reproduction/pipeline/experiments.py": "analysis",
    "PMC1/figure-reproduction/main.nf": "analysis",
    "PMC1/figure-reproduction/pipeline/check_results.py": "plumbing",
    "PMC1/package/tests/test_m.py": "tests",
    "PMC1/package/src/m/data/x.pssm": "generated",
    "PMC1/figure-reproduction/output/run/a.json": "generated",
    "PMC1/results.json": "generated",
    "PMC1/session/conversation.md": "generated",
    "site/PMC1/index.html": "generated",
    "PMC1/README.md": "docs",
    "README.md": "shared",
    "site/index.html": "shared",
    "tools/x.py": "shared",
  };
  for (const [path, want] of Object.entries(cases)) assert.equal(core.classify(path, ["PMC1"])[0], want, path);
  const files = Object.keys(cases).concat(".github/workflows/x.yml").map((path) => ({ path }));
  assert.deepEqual(core.paperCandidates(files), ["PMC1", "tools"]);
});

test("the first sentence keeps abbreviations whole", () => {
  assert.equal(core.firstSentence("As Lou et al. 2014 define them. The rest.")[0], "As Lou et al. 2014 define them.");
  assert.equal(core.firstSentence("See Fig. 3 for it. More.")[0], "See Fig. 3 for it.");
});

test("a figure or a table asks for one decision, by what the pull request says about it", () => {
  const [curve, table, exact, drawing] = RESULTS.items;
  const one = core.unitOf("PMC1", "table1", "Table 1", [table]);
  assert.deepEqual([one.ask, one.given, one.givenText, one.title], ["verdict", "differs", "Differs", "Table 1"]);
  // exact is as good as agrees: the reviewer's Agrees is no change
  assert.deepEqual([core.unitOf("PMC1", "t", "Text", [exact]).given, core.unitOf("PMC1", "t", "Text", [exact]).givenText], ["agrees", "Exact"]);
  // a figure with curves of several verdicts gets one decision
  const mixed = core.unitOf("PMC1", "fig-1", "Fig. 1", [curve, { ...curve, id: "fig1.b", verdict: "differs" }, { ...curve, id: "fig1.c", verdict: "differs" }, drawing]);
  assert.deepEqual([mixed.ask, mixed.given, mixed.givenText], ["verdict", "mixed", "1 partly, 2 differs, 1 not attempted"]);
  // nothing to judge: a figure that was not attempted, a check
  assert.deepEqual([core.unitOf("PMC1", "fig-2", "Fig. 2", [drawing]).ask, core.unitOf("PMC1", "fig-2", "Fig. 2", [drawing]).given], ["ok", ""]);
  assert.equal(core.unitOf("PMC1", "package", "Package", [{ id: "package", kind: "code_check", method: "check", verdict: "agrees" }]).ask, "ok");
  // a decision is kept until what it is about changes
  assert.equal(one.key, core.unitOf("PMC1", "table1", "Table 1", [structuredClone(table)]).key);
  assert.notEqual(one.key, core.unitOf("PMC1", "table1", "Table 1", [{ ...table, verdict: "partly" }]).key);
  assert.notEqual(one.key, core.unitOf("PMC1", "table1", "Table 1", [{ ...table, cause: { ...table.cause, summary: "Another reason." } }]).key);
});

test("highlighted code is cut into lines that each close their spans", () => {
  const lines = core.splitHighlighted('<span class="k">def</span> f():\n    <span class="s">"""Two\n    lines."""</span>\n    x &lt; 1');
  assert.deepEqual(lines, [
    '<span class="k">def</span> f():',
    '    <span class="s">"""Two</span>',
    '<span class="s">    lines."""</span>',
    "    x &lt; 1",
  ]);
  assert.equal(core.languageOf("a/b/main.nf"), "groovy");
  assert.equal(core.languageOf("x.unknown"), null);
});

test("a patch is drawn with the line numbers of each side", () => {
  const html = core.diffHtml("@@ -2,3 +2,3 @@ # repo\n \n-line\n+line <b>\n\\ No newline at end of file");
  assert.match(html, /<span class="l del" data-n="3">line<\/span>/);
  assert.match(html, /<span class="l add" data-n="3">line &lt;b&gt;<\/span>/);
  assert.doesNotMatch(html, /No newline/);
});

function review() {
  const results = structuredClone(RESULTS);
  const files = core.normalizeFiles([
    { filename: "PMC1/results.json", status: "added", additions: 90, deletions: 0 },
    { filename: "PMC1/figure-reproduction/published/figure-1.png", status: "added", additions: 0, deletions: 0 },
    { filename: "PMC1/figure-reproduction/output/fig1_ours.png", status: "added", additions: 0, deletions: 0 },
    { filename: "PMC1/package/src/m/core.py", status: "added", additions: 4, deletions: 0, patch: "@@ -0,0 +1,4 @@\n+def dt(x):" },
    { filename: "PMC1/figure-reproduction/pipeline/check_results.py", status: "added", additions: 1, deletions: 0 },
    { filename: "README.md", status: "modified", additions: 1, deletions: 1, patch: "@@ -1,3 +1,3 @@\n # repo\n \n-line\n+line about PMC1" },
  ]);
  return {
    repo: "o/r", label: "#7", title: "Reproduce PMC1", url: "https://github.com/o/r/pull/7", number: 7, branch: "paper", author: "some<one>",
    updated: "2026-11-09T00:00:00Z", sha: "a".repeat(40), notes: ["Conflicts with main. It needs an update before it can merge."], files,
    papers: [{ folder: "PMC1", path: "PMC1/results.json", results, baseResults: null, tree: files.map((f) => f.path) }],
  };
}
const ctx = { img: (p) => `https://raw.example/${p}`, blob: (p) => `https://github.com/o/r/blob/sha/${p}` };

test("the page is laid out by the paper, and text from the repository is escaped", () => {
  const { html, summary } = core.reviewHtml(review(), ctx);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("A paper &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("some&lt;one&gt;"));
  assert.ok(html.includes('<th scope="row">A</th>'));
  assert.ok(html.includes("paper error"));
  // figures, then tables, then what is not asked, then the code; no section of decisions
  const at = ['id="figures-0"', 'id="tables-0"', 'id="aside-0"', 'id="code"'].map((x) => html.indexOf(x));
  assert.ok(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), String(at));
  assert.ok(!html.includes("Decisions") && !html.includes('id="decisions') && !html.includes('class="card'));
  assert.deepEqual(summary.papers[0].counts, { exact: 2, agrees: 0, partly: 1, inconclusive: 0, differs: 1, not_attempted: 1 }); // all the pull request lists
});

test("each figure and each table has its decision right below it", () => {
  const { html, summary } = core.reviewHtml(review(), ctx);
  assert.equal((html.match(/<div class="dbox"/g) || []).length, 5); // Fig. 1, Fig. 2, Table 1, Table 2, the files outside
  assert.equal(summary.keys.length, 5);
  const part = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
  // Fig. 1: the pictures, then the question; what was measured and why is closed, after the question
  const fig1 = part('id="fig-1"', 'id="fig-2"');
  assert.equal((fig1.match(/<div class="dbox"/g) || []).length, 1);
  assert.ok(fig1.includes('data-title="Fig. 1" data-ask="verdict" data-given="partly" data-given-text="Partly"'));
  // one click accepts; Revise opens the reviewer's own verdict (not the pull request's again) and the reason
  // the question says what was measured and, in one sentence, why it is not a plain match; then the two buttons
  assert.ok(fig1.includes('<span class="ask">The pull request says <b>Partly</b> <span class="meas">(60% within 2 px, pass 75%)</span>.</span><ul class="because"><li>Our curve is lower.</li></ul>' +
    '<span class="opts"><button type="button" data-v="same">Accept</button><button type="button" class="differ">Revise</button></span>'));
  assert.ok(!fig1.slice(fig1.indexOf('class="because"'), fig1.indexOf('data-v="same"')).includes("Fig. 3 shows it too")); // the rest of it is in the details
  assert.ok(fig1.includes('<div class="mine" hidden><span class="ask">Your verdict:</span><span class="opts"><button type="button" data-v="agrees">Agrees</button><button type="button" data-v="differs">Differs</button></span></div>'));
  assert.ok(fig1.includes('aria-label="Comment for the author" hidden></textarea>') && fig1.includes('<button type="button" class="linkish addnote" hidden>Add a comment</button>'));
  assert.ok(fig1.indexOf('class="mine"') < fig1.indexOf("<textarea") && fig1.indexOf("<textarea") < fig1.indexOf('<details class="info">'));
  const order = ['class="viewer"', 'class="dbox"', 'class="decide"', "Our curve is lower.", 'data-v="same"', '<details class="info">', 'class="irow"', "2 of 2 tested causes ruled out"].map((x) => fig1.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), String(order));
  assert.ok(!html.includes("<svg") && !html.includes('class="chart"')); // no charts drawn by the page
  // a figure of several results gives the reason of each, by its name
  const several = review();
  several.papers[0].results.items.push({ ...several.papers[0].results.items[0], id: "fig1.b", label: "Fig. 1, the other curve", cause: { category: "unknown", status: "open", summary: "The other curve is higher. More." } });
  assert.ok(core.reviewHtml(several, ctx).html.includes('<ul class="because"><li><b>The curve:</b> Our curve is lower.</li><li><b>The other curve:</b> The other curve is higher.</li></ul>'));
  // Fig. 2 was not attempted: there is no verdict to give, and with no picture its details start open
  const fig2 = part('id="fig-2"', 'id="tables-0"');
  assert.ok(fig2.includes("A drawing.") && fig2.includes("Is this OK?") && !fig2.includes("Your verdict") && !fig2.includes("Revise"));
  assert.ok(fig2.includes('<button type="button" data-v="ok">OK</button><button type="button" data-v="no">Not OK</button>'));
  assert.ok(fig2.includes('<details class="info" open>') && !fig2.includes('class="viewer"'));
  // Table 1: its numbers, the question, then why (closed) with the choice it rests on and the paper's own error
  const table = part('id="i-table1"', 'id="i-table2"');
  assert.ok(table.includes('The pull request says <b>Differs</b>.</span><ul class="because"><li>Within 2 points.</li></ul>')); // its numbers are above it: no measure here
  assert.ok(table.includes("The pull request says <b>Differs</b>.</span>") && table.includes('data-v="agrees">Agrees</button><button type="button" data-v="partly">Partly</button></span></div>'));
  assert.ok(table.indexOf('class="matrix"') < table.indexOf('class="decide"') && table.indexOf('class="decide"') < table.indexOf("<summary>Details: why</summary>"));
  assert.ok(table.includes("Within 2 points."));
  assert.ok(table.includes("1 choice the paper does not give") && table.includes("UniRef100 for nr"));
  assert.ok(table.includes("1 value the paper prints that does not follow from its own numbers") && table.includes("79.91, not 79.96"));
  assert.equal((html.match(/<button type="button" data-v="same">Accept<\/button>/g) || []).length, 3); // Fig. 1, Table 1, Table 2
  assert.equal((html.match(/<button type="button" data-v="agrees">Agrees<\/button>/g) || []).length, 2); // not where the pull request says Exact
  // a figure of several verdicts: Accept is as the pull request says, and Revise offers all three
  const r = review();
  r.papers[0].results.items.push({ ...r.papers[0].results.items[0], id: "fig1.b", verdict: "differs" });
  const mixed = core.reviewHtml(r, ctx).html;
  assert.ok(mixed.includes("The pull request says <b>1 partly, 1 differs</b> for Fig. 1.</span>"));
  assert.ok(mixed.includes('data-v="agrees">Agrees</button><button type="button" data-v="partly">Partly</button><button type="button" data-v="differs">Differs</button>'));
  // what changed outside the paper folder is decided where its diff is
  const code = html.slice(html.indexOf('id="code"'));
  assert.ok(code.includes('data-title="Changes outside the paper folder" data-ask="ok"'));
  assert.ok(code.includes("Conflicts with main"));
  assert.ok(code.indexOf('data-path="README.md"') < code.indexOf('class="dbox"'));
  assert.ok(!html.includes("Needs work") && !html.includes(">Agree<") && !html.includes("Disagree") && !html.includes("Reject")); // "Agree" would read as the verdict Agrees, "Reject" is too strong
});

test("the review asks about the main figures and tables; the rest is listed, closed, with no decision", () => {
  const it = (id, label, kind = "figure") => ({ id, label, kind });
  // of the supplement, by the id or by how the label starts
  for (const x of [it("figS1", "Fig. S1"), it("fig_s2.a", "x"), it("tableS3", "x", "table"), it("supp.fig1", "x"), it("supplementary_table_2", "x", "table"), it("sfig4", "x"),
    it("additional_file_4", "x", "table"), it("ed_fig1", "x"), it("f", "Supplementary Fig. 1"), it("f", "Supp. Table 2", "table"), it("f", "Table S1, all methods", "table"),
    it("f", "Additional file 3"), it("f", "Extended Data Fig. 2"), it("f", "S1 Fig"), it("f", "Figure 3\u2014figure supplement 1"), it("f", "Appendix Table 1", "table")]) {
    assert.equal(core.isSupplementary(x), true, `${x.id} ${x.label}`);
    assert.equal(core.inReview(x), false);
  }
  // main: a figure that draws data of the supplement is still a main figure
  for (const x of [it("fig1", "Fig. 1"), it("fig9.b", "Fig. 9b, PDR histogram of Additional File 4"), it("fig3.b", "Fig. 3b, the support of each split"), it("table1", "Table 1, LIMPIC rows", "table"),
    it("table2.row3", "Table 2, summary of S1", "table"), it("fig5.s-curve", "Fig. 5, the S curve")]) {
    assert.equal(core.isSupplementary(x), false, `${x.id} ${x.label}`);
    assert.equal(core.inReview(x), true);
  }
  // numbers in the text and checks are not asked either
  assert.equal(core.inReview(it("text.pac_above_gene", "PAC significantly better than Gene across datasets (Fig. 3B)", "value")), false);
  assert.equal(core.inReview(it("package", "Package", "code_check")), false);
  const r = review();
  r.papers[0].results.items.push(
    { id: "figS1", label: "Fig. S1, all curves", kind: "figure", method: "none", verdict: "not_attempted", cause: { category: "data_unavailable", status: "explained", summary: "No data. More." } },
    { id: "text.better", label: "A better than B (Fig. 1)", kind: "value", method: "values", verdict: "partly", values: { tolerance: { printed: true }, fields: [{ name: "set one", expected: "yes", observed: "no" }, { name: "set two", expected: "yes", observed: "yes" }] },
      cause: { category: "data_differs", status: "explained", summary: "Our data differ.", evidence: ["run/a.json"] } },
    { id: "package", label: "Package", kind: "code_check", method: "check", verdict: "agrees", check: { passed: true, detail: "12 tests pass" } },
  );
  const { html, summary } = core.reviewHtml(r, ctx);
  assert.deepEqual(summary.units.map((u) => u.title), ["Fig. 1", "Fig. 2", "Table 1", "Table 2", "Changes outside the paper folder"]); // as without them
  assert.deepEqual(summary.units.map((u) => u.key), core.reviewHtml(review(), ctx).summary.units.map((u) => u.key)); // decisions made before are kept
  assert.deepEqual(core.paperUnits("PMC1", r.papers[0].results).map((u) => u.title), ["Fig. 1", "Fig. 2", "Table 1", "Table 2"]);
  assert.equal(summary.papers[0].counts.partly, 2); // the bar of verdicts is of all the pull request lists
  const aside = html.slice(html.indexOf('<details class="aside" id="aside-0">'), html.indexOf('id="code"'));
  assert.ok(aside.startsWith('<details class="aside" id="aside-0"><summary>Not asked: 1 supplementary result, 2 numbers in the text and 1 check</summary>'));
  assert.ok(html.indexOf('id="i-table2"') < html.indexOf('id="aside-0"'));
  for (const id of ["figS1", "text.n", "text.better", "package"]) assert.ok(aside.includes(`id="i-${id}"`), id);
  assert.ok(!aside.includes('class="dbox"') && !aside.includes("Accept") && !aside.includes("<details class=\"ibody\" open>")); // nothing to decide, numbers closed
  assert.ok(aside.includes("Our data differ.") && aside.includes("12 tests pass") && aside.includes('<span class="stamp v-partly">Partly</span>'));
  assert.ok(aside.includes('<span class="ilabel">Fig. S1, all curves</span>')); // with where it is in the paper: there is no heading above it
  assert.ok(!html.includes('id="fig-s1"')); // no station for a supplementary figure
  // nothing set aside: no such list
  const main = review();
  main.papers[0].results.items = main.papers[0].results.items.filter((x) => x.kind !== "value");
  assert.ok(!core.reviewHtml(main, ctx).html.includes('class="aside"'));
  // a paper with no main table says so
  main.papers[0].results.items = main.papers[0].results.items.filter((x) => x.kind !== "table");
  assert.ok(core.reviewHtml(main, ctx).html.includes("No main table in results.json."));
});

test("a figure shows the original, ours and the overlap at once, each named", () => {
  const { html } = core.reviewHtml(review(), ctx);
  const fig1 = html.slice(html.indexOf('id="fig-1"'), html.indexOf('id="fig-2"'));
  assert.ok(fig1.includes('<div class="viewer" data-mode="side" data-n="3">'));
  assert.ok(fig1.includes('<figure class="pub"><figcaption>Original</figcaption><img src="https://raw.example/PMC1/figure-reproduction/published/figure-1.png"'));
  assert.ok(fig1.includes('<figure class="ours"><figcaption>Ours</figcaption><img src="https://raw.example/PMC1/figure-reproduction/output/fig1_ours.png"'));
  assert.ok(fig1.includes('<figure class="ovl"><figcaption>Overlap</figcaption><img src="https://raw.example/PMC1/figure-reproduction/output/fig1_overlay.png"'));
  const order = ["<figcaption>Original</figcaption>", "<figcaption>Ours</figcaption>", "<figcaption>Overlap</figcaption>"].map((x) => fig1.indexOf(x));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], String(order));
  const names = (cls) => [...fig1.slice(fig1.indexOf(`<div class="${cls}"`)).split("</div>")[0].matchAll(/data-m="\w+"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(names("modes"), ["Side by side", "Original", "Ours", "Overlap", "Swipe", "Blink"]); // each picture can be seen large
  assert.deepEqual(names("pick"), ["Original", "Ours", "Overlap"]); // for the cards of a phone: one picture at a time
  assert.ok(!html.includes("Published") && !html.includes("Overlay") && !html.includes(".svg"));
  // a reproduction that made no overlap picture: the original and ours, and no view of the overlap
  const r = review();
  r.papers[0].results.items[0].outputs = ["figure-reproduction/output/fig1_ours.png"];
  const two = core.reviewHtml(r, ctx).html;
  assert.ok(two.includes('data-mode="side" data-n="2"') && !two.includes('class="ovl"') && !two.includes("Overlap"));
  // the page carries what the card view of a phone needs: its bar, a Next in each decision, a last card
  assert.ok(html.includes('<div class="deckbar">') && html.includes('<div class="deckend" hidden>'));
  assert.equal((html.match(/<button type="button" class="dgo">Next<\/button>/g) || []).length, 5);
  assert.ok(html.includes('<div class="outside">') && html.includes('<div class="ofiles">'));
});

test("the paper's own figure is found by the ways papers name it", () => {
  const key = (name) => core.figureKeyOf(`PMC1/figure-reproduction/published/${name}`);
  assert.deepEqual(["figure-1.png", "fig2a.jpg", "Figure_03.png", "figure-S1.png", "fig1_published.png", "figS2_published.png"].map(key), ["1", "2a", "3", "s1", "1", "s2"]);
  // as the journal names them
  assert.deepEqual(["pcbi.1000660.g001.png", "pcbi.1000660.g010.png", "elife-12345-fig2-v1.jpg", "41586_2020_1234_Fig3_HTML.png"].map(key), ["1", "10", "2", "3"]);
  // a table, a supplement file, a file of values: not a figure
  assert.deepEqual(["table-1.png", "pcbi.1000660.t001.png", "pcbi.1000660.s001.png", "crops.png"].map(key), [null, null, null, null]);

  const item = (id, stem) => ({ id, label: id, kind: "figure", method: "pixels", verdict: "agrees", outputs: [`figure-reproduction/output/figures/${stem}_ours.png`, `figure-reproduction/output/figures/${stem}_overlay.png`] });
  const originals = (items, tree) => core.figureStations("PMC1", items, tree).map((st) => st.renders.map((r) => r.published));
  const out = "PMC1/figure-reproduction/output/figures", pub = "PMC1/figure-reproduction/published";
  // next to ours, as fig1_published.png (fossil PMC2949886); ours and the overlap are never taken for the original
  assert.deepEqual(originals([item("fig1.null", "fig1"), item("figS2", "figS2")], [`${out}/fig1_ours.png`, `${out}/fig1_overlay.png`, `${out}/fig1_published.png`, `${out}/figS2_published.png`]),
    [[`${out}/fig1_published.png`], [`${out}/figS2_published.png`]]);
  // in published/ under the journal's name (fossil PMC2813257); a panel of ours stands next to its whole figure
  assert.deepEqual(originals([item("fig2.a", "fig2a"), item("fig3", "fig3")], [`${pub}/pcbi.1000660.g002.png`, `${pub}/pcbi.1000660.g003.png`]),
    [[`${pub}/pcbi.1000660.g002.png`], [`${pub}/pcbi.1000660.g003.png`]]);
  // the published/ folder comes first, and a figure of ours drawn from published values is not the paper's figure
  assert.deepEqual(originals([item("fig1", "fig1")], [`${out}/fig1_published.png`, `${pub}/figure-1.jpg`, `${out}/published-values-figure-1.png`]), [[`${pub}/figure-1.jpg`]]);
  assert.deepEqual(originals([item("fig1", "fig1")], [`${out}/published-values-figure-1.png`, "PMC1/figure-reproduction/output/compare/figure-1-published-values/overlay.png"]), [[null]]);

  // what has no original yet, so the page knows to read the folders of a paper that is already in the repository
  const results = { items: [item("fig1", "fig1"), { id: "fig2", kind: "figure", method: "none", verdict: "not_attempted" }] };
  assert.deepEqual(core.withoutOriginal("PMC1", results, []), { any: true, ours: [`${out}/fig1_ours.png`], undrawn: false });
  assert.deepEqual(core.withoutOriginal("PMC1", results, [`${pub}/figure-1.png`]), { any: true, ours: [], undrawn: false }); // Fig. 2 has no picture at all
  assert.deepEqual(core.withoutOriginal("PMC1", results, [`${pub}/figure-1.png`, `${pub}/figure-2.png`]), { any: false, ours: [], undrawn: false });
});

test("pictures of ours that results.json does not list are found by their names", () => {
  // fossil PMC2563693: the figures are scored by their values, and no item lists a picture
  const item = (id, verdict = "partly") => ({ id, label: id, kind: "figure", method: verdict === "not_attempted" ? "none" : "values", verdict });
  const out = "PMC1/figure-reproduction/output/figures", pub = "PMC1/figure-reproduction/published";
  const tree = ["fig2_ours.png", "fig2_overlay.png", "fig2a_ours.png", "fig2a_overlay.png", "fig2b_ours.png", "fig3a_ours.png", "fig3a_overlay.png", "fig3b_ours.png", "figS1_ours.png", "figS1_overlay.png", "fig_s4_ours.png", "fig20_ours.png"]
    .map((f) => `${out}/${f}`).concat([`${pub}/figure-2.png`, `${pub}/figure-3.png`, `${pub}/figure-S1.png`]);
  const items = [item("fig1", "not_attempted"), item("fig2.a"), item("fig2.b"), item("fig3.a"), item("fig3.b"), item("fig_s1.nfkb"), item("fig_s4", "not_attempted"), item("fig5")];
  const got = Object.fromEntries(core.figureStations("PMC1", items, tree).map((st) => [st.title, st.renders.map((r) => [r.ours, r.overlay, r.published].map((p) => p && p.split("/").pop()))]));
  assert.deepEqual(got, {
    "Fig. 1": [], // not attempted: nothing to look for
    "Fig. 2": [["fig2_ours.png", "fig2_overlay.png", "figure-2.png"]], // the picture of the whole figure, not its panels, and not Fig. 20
    "Fig. 3": [["fig3a_ours.png", "fig3a_overlay.png", "figure-3.png"], ["fig3b_ours.png", null, "figure-3.png"]], // no picture of the whole: its panels
    "Fig. S1": [["figS1_ours.png", "figS1_overlay.png", "figure-S1.png"]],
    "Fig. S4": [],
    "Fig. 5": [], // attempted, and no picture by that name
  });
  const results = { paper: { id: "PMC1" }, items };
  const { html } = core.reviewHtml({ repo: "o/r", label: "#7", url: "u", number: 7, sha: "a".repeat(40), files: [], papers: [{ folder: "PMC1", results, baseResults: null, tree }] }, ctx);
  assert.equal((html.match(/found by their names: results.json lists none/g) || []).length, 2); // Fig. 2 and Fig. 3: the review does not ask about Fig. S1
  assert.ok(html.includes("<summary>Not asked: 2 supplementary results</summary>") && !html.includes('id="fig-s1"'));
  // a change that does not hold the pictures: the page knows to read the folders ours are written to
  assert.equal(core.withoutOriginal("PMC1", results, []).undrawn, true);
  assert.equal(core.withoutOriginal("PMC1", { items: items.filter((it) => it.id !== "fig5") }, tree).undrawn, false);
  // a picture that an item lists is used as listed
  const listed = { ...item("fig2.a"), outputs: ["figure-reproduction/output/figures/fig2a_ours.png"] };
  assert.deepEqual(core.figureStations("PMC1", [listed], tree)[0].renders.map((r) => r.label), ["fig2a"]);
});

test("the versions of a picture of ours are shown as pictures, newest first, each with how many commits ago it was", () => {
  const { html } = core.reviewHtml(review(), ctx);
  assert.ok(html.includes('<button type="button" class="linkish earlier" data-path="PMC1/figure-reproduction/output/fig1_ours.png">Earlier versions of ours</button></p><ul class="versions" hidden></ul>'));
  assert.deepEqual([0, 1, 3, null].map((n) => core.agoText(n)), ["the latest commit", "1 commit ago", "3 commits ago", ""]);
  assert.equal(core.agoText(null, 100), "more than 100 commits ago"); // older than the commits that were read
  const sha = (ch) => ch.repeat(40), src = (ch) => `https://raw.example/${sha(ch)}/fig1_ours.png`;
  const list = core.versionsHtml([
    { sha: sha("c"), when: "13 Nov, 16:18", message: "pin the kernel", ago: 2, src: src("c") },
    { sha: sha("b"), when: "13 Nov, 16:03", message: "redraw <Fig. 5>", ago: 5, src: src("b") },
    { sha: sha("a"), when: "9 Nov, 11:59", message: "x".repeat(120), ago: null, src: src("a") },
  ], { path: "PMC1/out/fig1_ours.png", beyond: 100 });
  assert.ok(list.startsWith('<li class="vhead">Ours was written 3 times. Each picture is ours as that commit left it, the newest first.'));
  // ours as it is now: marked, with when its commit was
  assert.ok(list.includes(`<li><button type="button" data-sha="${sha("c")}" data-when="13 Nov, 16:18" data-ago="" data-now="1" aria-current="true">` +
    `<img src="${src("c")}" data-path="PMC1/out/fig1_ours.png" data-sha="${sha("c")}" alt="Ours, as it is now" loading="lazy">` +
    '<b class="vago vnow">As it is now</b><span class="vwhen">Written 2 commits ago, 13 Nov, 16:18</span><span class="vmsg">pin the kernel</span></button></li>'));
  // an earlier one: its picture, named by how many commits ago it was
  assert.ok(list.includes(`data-when="13 Nov, 16:03" data-ago="5 commits ago"><img src="${src("b")}" data-path="PMC1/out/fig1_ours.png" data-sha="${sha("b")}" alt="Ours, 5 commits ago" loading="lazy">` +
    '<b class="vago">5 commits ago</b><span class="vwhen">13 Nov, 16:03</span><span class="vmsg">redraw &lt;Fig. 5&gt;</span></button>') && !list.includes("<Fig. 5>"));
  assert.ok(list.includes('data-ago="more than 100 commits ago">') && list.includes('<b class="vago">more than 100 commits ago</b><span class="vwhen">9 Nov, 11:59</span>'));
  assert.ok(list.includes("x".repeat(95) + "…") && !list.includes("x".repeat(97)));
  // the head of the change wrote it
  assert.ok(core.versionsHtml([{ sha: sha("c"), when: "13 Nov", message: "m", ago: 0 }, { sha: sha("b"), when: "12 Nov", message: "m", ago: 1 }]).includes('<span class="vwhen">Written by the latest commit, 13 Nov</span>'));
  // the commits of the change could not be read: the dates alone, as before
  const dates = core.versionsHtml([{ sha: sha("c"), when: "13 Nov", message: "m", ago: null }, { sha: sha("b"), when: "12 Nov", message: "n", ago: null }]);
  assert.ok(dates.includes('<b class="vago vnow">As it is now</b><span class="vwhen">Written 13 Nov</span>') && dates.includes('data-ago=""><b class="vago">12 Nov</b><span class="vmsg">n</span>') && !dates.includes("<img"));
  assert.equal(core.versionsHtml([{ sha: sha("a"), when: "9 Nov, 11:59", message: "first", ago: 3 }]), '<li class="only">Ours has one version, written 9 Nov, 11:59 (3 commits ago). There is nothing earlier to compare it with.</li>');
  assert.equal(core.versionsHtml([{ sha: sha("a"), when: "9 Nov, 11:59", message: "first" }]), '<li class="only">Ours has one version, written 9 Nov, 11:59. There is nothing earlier to compare it with.</li>');
});

test("only the method and what is shared is shown as code", () => {
  const { html, summary } = core.reviewHtml(review(), ctx);
  assert.match(html, /<details class="file"[^>]*data-path="PMC1\/package\/src\/m\/core.py" data-status="A" open>/);
  assert.match(html, /data-path="README.md" data-status="M">.*<span class="l add" data-n="3">line about PMC1<\/span>/s);
  assert.doesNotMatch(html, /<details class="file"[^>]*check_results.py/); // listed with a link, not shown
  assert.ok(html.includes("pipeline/check_results.py"));
  assert.equal(summary.lines.method, 4);
  assert.equal(summary.lines.generated, 90);
});

test("a change without a paper still gets a page", () => {
  const r = review();
  r.papers = [];
  const { html } = core.reviewHtml(r, ctx);
  assert.ok(html.includes("No Paper2Repro results.json"));
  assert.equal((html.match(/<div class="dbox"/g) || []).length, 1);
  assert.ok(html.includes('data-title="Changed files" data-ask="ok"'));
});

test("a decision stands as the pull request says, or asks for a change", () => {
  assert.equal(core.standOf({ given: "partly" }, "partly"), "same");
  assert.equal(core.standOf({ given: "partly" }, "agrees"), "change");
  assert.equal(core.standOf({ given: "mixed" }, "partly"), "change");
  assert.equal(core.standOf({ given: "differs" }, "pr"), "same");
  assert.equal(core.standOf({ given: "" }, "ok"), "same");
  assert.equal(core.standOf({ given: "" }, "no"), "change");
  assert.equal(core.standOf({ given: "differs" }, ""), "");
  assert.equal(core.standOf({}, "agrees"), "unknown"); // kept by an older version, without what the pull request said
});

test("a pull request stands by the reviewer's decisions: to review, changes requested, accepted", () => {
  const { summary } = core.reviewHtml(review(), ctx);
  assert.deepEqual(summary.units.map((u) => u.title), ["Fig. 1", "Fig. 2", "Table 1", "Table 2", "Changes outside the paper folder"]);
  assert.deepEqual(summary.keys, summary.units.map((u) => u.key));
  const sum = { sha: "a".repeat(40), keys: summary.keys, units: summary.units };
  const by = Object.fromEntries(summary.units.map((u) => [u.title, u.key]));
  const stand = (decisions, sha = sum.sha, kept = sum) => core.standing(kept, (k) => decisions[k] || {}, sha);
  assert.equal(core.standing(null, () => ({}), "x").state, "new");
  assert.equal(stand({}).state, "seen");
  const some = { [by["Fig. 1"]]: { v: "agrees", kind: "noise", note: "Within the spread of our runs." }, [by["Table 1"]]: { v: "differs" } };
  assert.deepEqual([stand(some).state, stand(some).done, stand(some).all, stand(some).change], ["started", 2, 5, ["Fig. 1"]]);
  const all = { ...some, [by["Fig. 2"]]: { v: "no", note: "Draw it." }, [by["Table 2"]]: { v: "agrees" }, [by["Changes outside the paper folder"]]: { v: "ok" } };
  assert.deepEqual([stand(all).state, stand(all).change], ["changes", ["Fig. 1", "Fig. 2"]]);
  const agreed = { ...all, [by["Fig. 1"]]: { v: "partly" }, [by["Fig. 2"]]: { v: "ok" } };
  assert.equal(stand(agreed).state, "agreed");
  // the pull request changed after the review: it is to review again; one that was only opened is not "changed"
  assert.equal(stand(agreed, "b".repeat(40)).state, "updated");
  assert.equal(stand({}, "b".repeat(40)).state, "seen");
  // kept by an older version, without what the pull request said: Not OK is a change anyway, a verdict is not known
  const old = { sha: sum.sha, keys: summary.keys };
  assert.equal(stand(all, sum.sha, old).state, "changes");
  assert.equal(stand(agreed, sum.sha, old).state, "reviewed");
  // results.json alone gives the same decisions as the page, so the first page can read an old review again
  assert.deepEqual(core.paperUnits("PMC1", structuredClone(RESULTS)), summary.units.slice(0, 4));
  // the set of decisions has a name that changes with a verdict or a comment
  const sig = (d) => core.reviewSig(summary.keys, (k) => d[k] || {});
  assert.equal(sig(all), sig(structuredClone(all)));
  assert.notEqual(sig(all), sig(agreed));
  assert.notEqual(sig(all), sig({ ...all, [by["Table 2"]]: { v: "agrees", note: "a comment" } }));
});

test("the review page lists the decisions apart: not decided, to change, accepted", () => {
  const { html, summary } = core.reviewHtml(review(), ctx);
  assert.equal((html.match(/<section class="rmap"/g) || []).length, 2); // below the paper's head, and on the last card of a phone
  const by = Object.fromEntries(summary.units.map((u) => [u.title, u.key]));
  const said = { [by["Fig. 1"]]: { v: "agrees", kind: "judgment", note: "It <agrees>." }, [by["Fig. 2"]]: { v: "no", note: "Draw it." }, [by["Table 1"]]: { v: "differs" } };
  const map = core.mapHtml(summary.units, (k) => said[k] || {}, "Review copied.");
  const row = (cls) => [...(new RegExp(`<div class="mrow m-${cls}">.*?</span></div>`, "s").exec(map) || [""])[0].matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  assert.deepEqual(row("open"), ["Table 2", "Changes outside the paper folder"]);
  assert.deepEqual(row("change"), ["Fig. 1: Partly → Agrees with a comment", "Fig. 2: Not OK with a comment"]);
  assert.deepEqual(row("same"), ["Table 1"]);
  assert.ok(map.includes(`data-key="${by["Table 1"]}"`) && map.includes('title="It &lt;agrees&gt;."') && map.includes('<p class="mfoot">Review copied.</p>'));
  assert.ok(!core.mapHtml(summary.units, () => ({})).includes("m-same")); // a row with nothing in it is left out
  // what changed since the reviewer decided is said by its name in the list
  const marked = summary.units.map((u) => (u.title === "Table 2" ? { ...u, before: { v: "agrees" } } : u.title === "Table 1" ? { ...u, redrawn: { sha: "abc" } } : u));
  const list = core.mapHtml(marked, (k) => said[k] || {});
  assert.ok(list.includes('Table 2 <i class="pen new">changed since you decided</i>') && list.includes('Table 1 <i class="pen new">drawn again</i>'));
  // the pictures of a figure have a name by their blobs, so the page can tell when they are drawn again
  const r = review();
  r.files.find((f) => f.path.endsWith("fig1_ours.png")).sha = "1".repeat(40);
  const first = core.reviewHtml(r, ctx).summary.units[0].pics;
  r.files.find((f) => f.path.endsWith("fig1_ours.png")).sha = "2".repeat(40);
  assert.ok(first && first !== core.reviewHtml(r, ctx).summary.units[0].pics);
  assert.equal(summary.units[0].pics, ""); // not known here: this change does not give the blobs
});

test("the first page keeps apart what is to review, where changes are requested and what is accepted", () => {
  const pull = (number) => ({ number, title: `Reproduce PMC${number}`, user: { login: "x" }, head: { sha: "abc", ref: "b" } });
  const mine = new Map([
    [1, { state: "agreed", done: 3, all: 3, change: [], sent: { state: "yes", when: "12 Nov", how: "added" } }],
    [2, { state: "changes", done: 3, all: 3, change: ["Fig. 2", "Table <1>"], sent: { state: "no" } }],
    [3, { state: "started", done: 1, all: 3, change: [] }],
    [4, { state: "updated", done: 3, all: 3, change: ["Fig. 1"], again: 2 }],
  ]);
  const html = core.pullsHtml("o/r", [1, 2, 3, 4, 5].map(pull), mine);
  const groups = html.split('<section class="rgroup ').slice(1).map((g) => [/<h3 class="ghead">([^<]+) <span class="count">(\d+)/.exec(g).slice(1).join(" "), [...g.matchAll(/data-number="(\d+)".*?<span class="rstate">([^<]+)</g)].map((m) => `#${m[1]} ${m[2]}`)]);
  assert.deepEqual(groups, [
    ["To review 3", ["#3 In progress", "#4 Changed since your review", "#5 Not opened"]],
    ["Changes requested 1", ["#2 Changes requested"]],
    ["Accepted 1", ["#1 Accepted"]],
  ]);
  const facts = (n) => new RegExp(`data-number="${n}".*?<p class="facts">(.*?)</p>`).exec(html)[1].replace(/<\/span>/g, " | ").replace(/<[^>]+>/g, "");
  assert.equal(facts(1), "3 of 3 decided | Review added 12 Nov | "); // the page put it on the pull request
  assert.equal(facts(2), "3 of 3 decided | 2 to change: Fig. 2, Table &lt;1&gt; | Review not added yet | ");
  // copied: the page cannot know that it was pasted, so it says no more than that
  const sentAs = (sent) => /<p class="facts">(.*?)<\/p>/.exec(core.pullsHtml("o/r", [pull(1)], new Map([[1, { state: "agreed", done: 3, all: 3, change: [], sent }]])))[1].replace(/<[^>]+>/g, " ").trim().split(/\s{2,}/).pop();
  assert.equal(sentAs({ state: "yes", when: "12 Nov", how: "copied" }), "Review copied 12 Nov");
  assert.equal(sentAs({ state: "stale", when: "12 Nov", how: "copied" }), "Decisions changed since you copied the review");
  assert.equal(sentAs({ state: "stale", when: "12 Nov", how: "added" }), "Decisions changed since you added the review");
  // a pull request takes the review as a comment; a branch has no pull request, so its review is copied
  const page = core.reviewHtml(review(), ctx).html;
  assert.equal((page.match(/<button type="button" class="send">Add review<\/button>/g) || []).length, 2); // the bar, and the last card of a phone
  assert.equal((page.match(/<p class="sendnote" role="status" hidden><\/p>/g) || []).length, 2);
  assert.ok(!page.includes("Copy review"));
  assert.equal((core.reviewHtml({ ...review(), number: undefined, label: "side" }, ctx).html.match(/class="send">Copy review</g) || []).length, 2);
  assert.equal(facts(3), "1 of 3 decided | ");
  assert.equal(facts(4), "3 of 3 decided before it changed | 2 to decide again | 1 to change: Fig. 1 | ");
  assert.equal(facts(5), "Not opened yet | ");
});

test("a review says to GitHub what the decisions say: approve, request changes, or comment", () => {
  const { summary } = core.reviewHtml(review(), ctx);
  const by = Object.fromEntries(summary.units.map((u) => [u.title, u.key]));
  const event = (said) => core.reviewEvent(summary.units, (k) => said[k] || {});
  const all = { [by["Fig. 1"]]: { v: "partly" }, [by["Fig. 2"]]: { v: "ok" }, [by["Table 1"]]: { v: "pr" }, [by["Table 2"]]: { v: "agrees" }, [by["Changes outside the paper folder"]]: { v: "ok" } };
  assert.equal(event(all), "APPROVE"); // all decided, all as the pull request says: also where it says Partly and Differs
  assert.equal(event({ ...all, [by["Fig. 1"]]: { v: "agrees", kind: "noise", note: "Within noise." } }), "REQUEST_CHANGES"); // a verdict of the reviewer's own, with its reason
  assert.equal(event({ ...all, [by["Fig. 2"]]: { v: "no", note: "Draw it." } }), "REQUEST_CHANGES");
  assert.equal(event({ [by["Fig. 2"]]: { v: "no", note: "Draw it." } }), "REQUEST_CHANGES"); // one to change is enough, the rest open
  assert.equal(event({ ...all, [by["Fig. 1"]]: { v: "agrees" } }), "COMMENT"); // without its reason it is not decided yet
  assert.equal(event({ ...all, [by["Table 2"]]: {} }), "COMMENT"); // one is not decided: no approval yet
  assert.equal(event({}), "COMMENT");
  assert.equal(core.reviewEvent([], () => ({})), "COMMENT"); // nothing to decide is nothing to approve
  // a verdict kept by an older version of the page, which did not keep what the pull request said: not an approval
  assert.equal(core.reviewEvent([{ key: "k" }], () => ({ v: "agrees", kind: "noise", note: "A reason." })), "COMMENT");
  assert.deepEqual(Object.keys(core.EVENT_LABEL), ["APPROVE", "REQUEST_CHANGES", "COMMENT"]);
});

test("who is asked to review is named on the card and next to the commit, the reader as you and first", () => {
  const pull = (number, more = {}) => ({ number, title: `Reproduce PMC${number}`, user: { login: "x" }, head: { sha: "abc", ref: "b" }, ...more });
  assert.deepEqual(core.reviewersOf(pull(1, { requested_reviewers: [{ login: "alice" }, null], requested_teams: [{ slug: "stats", name: "Stats team" }, { slug: "ml" }] })), ["alice", "Stats team", "ml"]);
  assert.deepEqual(core.reviewersOf(pull(1)), []);
  assert.equal(core.askedText(["alice"]), "Review asked of alice");
  assert.equal(core.askedText(["alice", "bob", "Stats team"]), "Review asked of alice, bob and Stats team");
  assert.equal(core.askedText(["alice", "Bob"], "bob"), "Review asked of you and alice"); // by the login, whatever its case
  assert.equal(core.askedText([], "bob"), "");
  const pulls = [pull(1, { requested_reviewers: [{ login: "al<ice" }] }), pull(2), pull(3, { requested_reviewers: [{ login: "al<ice" }, { login: "Bob" }] })];
  const cards = (me) => core.pullsHtml("o/r", pulls, new Map(), me).split('<a class="rcard').slice(1).map((c) => [/data-number="(\d+)"/.exec(c)[1], (/<p class="asked( you)?">(.*?)<\/p>/.exec(c) || []).slice(1).join("|")]);
  assert.deepEqual(cards(""), [["1", "|Review asked of al&lt;ice"], ["2", ""], ["3", "|Review asked of al&lt;ice and Bob"]]);
  assert.deepEqual(cards("bob"), [["3", " you|Review asked of you and al&lt;ice"], ["1", "|Review asked of al&lt;ice"], ["2", ""]]); // the reader's own first
  // the review page: next to the commit
  const top = (r) => /<span class="refline">(.*?)<\/span><\/div><\/header>/.exec(core.reviewHtml(r, ctx).html)[1];
  assert.ok(top({ ...review(), reviewers: ["alice", "Bob"] }).includes('<span class="asked">review asked of alice and Bob</span>'));
  assert.ok(top({ ...review(), reviewers: ["alice", "Bob"], me: "bob" }).includes('<span class="asked you">review asked of you and alice</span>'));
  assert.ok(!top(review()).includes("asked"));
});

test("the first page lists what is open, each with its address", () => {
  const html = core.homeHtml({ repo: "o/r", pulls: [{ number: 7, title: "Reproduce <PMC1>", user: { login: "x" }, head: { sha: "abc", ref: "paper" }, updated_at: "2026-11-09" }], recent: [] });
  assert.ok(html.includes('href="?r=o/r/pull/7"'));
  assert.ok(html.includes("Reproduce &lt;PMC1&gt;"));
  assert.ok(html.includes('class="paste"'));
});

// ---------------------------------------------- #131: review only the exceptions

/** A trusted prediction map, as a trusted source would give it: item id → {verdict, flag}. The app has no such source today. */
const trusted = (entries) => new Map(Object.entries(entries));
const unitsBy = (r) => Object.fromEntries(core.reviewHtml(r, ctx).summary.units.map((u) => [u.title, u]));

test("with no trusted AI prediction every figure and table is for a person, and nothing is approved in bulk", () => {
  const { html, summary } = core.reviewHtml(review(), ctx);
  // the page says why, without saying that predictions are on
  assert.ok(html.includes('<section class="triage" aria-label="What needs you">'));
  assert.ok(html.includes("No trusted AI prediction is available, so nothing is approved in bulk. Each figure and table needs your decision."));
  assert.ok(!/predictions? (?:is|are) (?:on|enabled)/i.test(html));
  // no button approves anything in bulk: not the old "accept the rest as the pull request says" either
  assert.ok(!html.includes('class="btn rest"') && !html.includes("Accept these as the pull request says"));
  assert.ok(!html.includes('class="matched"'));
  assert.ok(summary.units.every((u) => u.match === false));
  assert.equal((html.match(/<div class="dbox"/g) || []).length, 5); // all of them still ask
  // the app passes no source: core.triageOf with null is for a person whatever the verdicts say
  const fig1 = core.paperLayout("PMC1", structuredClone(RESULTS)).units[0];
  assert.equal(core.triageOf(fig1, null).route, "person");
});

test("a figure or table is approved in bulk only where a trusted prediction says the checker's verdict, and nothing is in doubt", () => {
  const r = review();
  r.predictions = trusted({ "fig1.curve": { verdict: "partly", flag: false }, table1: { verdict: "", flag: false }, table2: { verdict: "agrees", flag: false } });
  const by = unitsBy(r);
  assert.deepEqual(Object.values(by).map((u) => [u.title, u.match]), [["Fig. 1", true], ["Fig. 2", false], ["Table 1", false], ["Table 2", true], ["Changes outside the paper folder", false]]);
  const { html } = core.reviewHtml(r, ctx);
  assert.ok(html.includes("2 of 5 match the AI prediction and the checker."));
  assert.ok(html.includes('<button type="button" class="btn rest">Approve the 2 that match</button>'));
  // the matched ones are closed at the end of their section; what needs a person is open
  const figs = html.slice(html.indexOf('id="figures-0"'), html.indexOf('id="tables-0"'));
  assert.ok(figs.indexOf('id="fig-2"') < figs.indexOf('<details class="matched">') && figs.indexOf('<details class="matched">') < figs.indexOf('id="fig-1"'));
  // why a person is asked, at the question
  const t1 = html.slice(html.indexOf('id="i-table1"'), html.indexOf('id="i-table2"'));
  assert.ok(t1.includes('<p class="triage-why">The AI gave no verdict for it.</p>'));
  const one = (preds, results = null) => {
    const x = review();
    if (results) results(x.papers[0].results);
    x.predictions = trusted(preds);
    return unitsBy(x)["Fig. 1"];
  };
  // a different verdict, a flag, no entry at all: a person
  assert.deepEqual(one({ "fig1.curve": { verdict: "agrees", flag: false } }).why, ["The AI expects Agrees; the checker says Partly."]);
  assert.deepEqual(one({ "fig1.curve": { verdict: "partly", flag: true, flagReason: "The overlay <looks> off." } }).why, ["The AI flagged it: The overlay <looks> off."]);
  assert.deepEqual(one({}).why, ["The AI made no prediction for it."]);
  // exact and agrees are the same verdict to a reviewer
  assert.equal(unitsBy(r)["Table 2"].match, true);
  // the checker's own doubt wins over a matching prediction: inconclusive, and claims that hold with the cause still open
  assert.deepEqual(one({ "fig1.curve": { verdict: "partly", flag: false } }, (res) => { res.items[0].verdict = "inconclusive"; }).why, ["The AI expects Partly; the checker says Inconclusive.", "The checker cannot tell (inconclusive)."]);
  const guarded = one({ "fig1.curve": { verdict: "partly", flag: false } }, (res) => { res.claims = [{ id: "c1", text: "A is better", where: "Results", test: "x", result: "holds", items: ["fig1.curve"] }]; });
  assert.deepEqual([guarded.match, guarded.why], [false, ["Its claims hold, but the cause of the gap is open: a person decides."]]);
  // a figure of several results matches only when each of them does, and each reason says which
  const several = review();
  several.papers[0].results.items.push({ ...several.papers[0].results.items[0], id: "fig1.b", label: "Fig. 1, the other curve" });
  several.predictions = trusted({ "fig1.curve": { verdict: "partly", flag: false } });
  assert.deepEqual(unitsBy(several)["Fig. 1"].why, ["The other curve: the AI made no prediction for it."]);
  // a figure that was not attempted has nothing to match
  assert.deepEqual(unitsBy(r)["Fig. 2"].why, ["Nothing was compared, so there is nothing to match."]);
});

test("a verdict of the reviewer's own needs a reason {kind, text}; until then it is not decided", () => {
  const unit = { key: "k", ask: "verdict", given: "partly" };
  const ok = { key: "o", ask: "ok", given: "" };
  const state = (u, s) => core.decisionOf(u, s);
  assert.equal(state(unit, { v: "partly" }), "same"); // accepting needs no reason
  assert.equal(state(unit, { v: "pr" }), "same");
  assert.equal(state(unit, { v: "agrees" }), "unfinished"); // a click alone: no reason
  assert.equal(state(unit, { v: "agrees", note: "It agrees within the noise of our runs." }), "unfinished"); // no kind
  assert.equal(state(unit, { v: "agrees", kind: "noise", note: "  " }), "unfinished");
  for (const note of ["without comment", "Partly → Agrees", "partly -> agrees.", "per review comment 12"]) assert.equal(state(unit, { v: "agrees", kind: "judgment", note }), "unfinished", note);
  assert.equal(state(unit, { v: "agrees", kind: "bogus", note: "A reason." }), "unfinished");
  assert.equal(state(unit, { v: "agrees", kind: "follows", note: "Same gap as Table 1." }), "unfinished"); // which one it follows
  assert.equal(state(unit, { v: "agrees", kind: "follows", item: "table1", note: "Same gap as Table 1." }), "change");
  assert.equal(state(unit, { v: "agrees", kind: "noise", note: "Within the spread of our five seeds." }), "change");
  assert.equal(state(ok, { v: "ok" }), "same");
  assert.equal(state(ok, { v: "no" }), "unfinished"); // Not OK says what is not
  assert.equal(state(ok, { v: "no", note: "Draw it." }), "change");
  assert.equal(state(unit, {}), "");
  assert.equal(state({ key: "x" }, { v: "agrees", kind: "noise", note: "A reason." }), "unknown"); // kept by an older version
  assert.equal(state({ key: "x" }, { v: "agrees" }), "unknown"); // not known to be a change, so no reason is asked
  assert.match(core.reasonProblem(unit, { v: "agrees" }), /Pick why/);
  assert.match(core.reasonProblem(unit, { v: "agrees", kind: "noise" }), /Write the reason/);
  assert.match(core.reasonProblem(unit, { v: "agrees", kind: "noise", note: "Partly → Agrees" }), /own words/);
  assert.equal(core.reasonProblem(unit, { v: "agrees", kind: "noise", note: "Within the spread." }), "");
  assert.deepEqual(core.REASON_KINDS, ["noise", "paper_error", "follows", "data_release", "judgment"]); // as check_results.py 0.7.0 takes them
  // an unfinished change is neither a request for changes nor an approval, and is listed as not decided
  const { summary } = core.reviewHtml(review(), ctx);
  const by = Object.fromEntries(summary.units.map((u) => [u.title, u.key]));
  const rest = { [by["Fig. 2"]]: { v: "ok" }, [by["Table 1"]]: { v: "pr" }, [by["Table 2"]]: { v: "agrees" }, [by["Changes outside the paper folder"]]: { v: "ok" } };
  assert.equal(core.reviewEvent(summary.units, (k) => ({ ...rest, [by["Fig. 1"]]: { v: "agrees" } })[k] || {}), "COMMENT");
  assert.equal(core.reviewEvent(summary.units, (k) => ({ ...rest, [by["Fig. 1"]]: { v: "agrees", kind: "noise", note: "Within noise." } })[k] || {}), "REQUEST_CHANGES");
  const map = core.mapHtml(summary.units, (k) => ({ [by["Fig. 1"]]: { v: "agrees" } })[k] || {});
  assert.ok(/<div class="mrow m-open">.*Fig\. 1: Partly → Agrees <i class="pen need">needs a reason<\/i>/s.test(map));
  const st = core.standing({ sha: "s", keys: summary.keys, units: summary.units }, (k) => ({ ...rest, [by["Fig. 1"]]: { v: "agrees" } })[k] || {}, "s");
  assert.deepEqual([st.state, st.done, st.change], ["started", 4, []]);
});

test("the reason box offers the kinds check_results.py takes, and the result it follows", () => {
  const { html } = core.reviewHtml(review(), ctx);
  const fig1 = html.slice(html.indexOf('id="fig-1"'), html.indexOf('id="fig-2"'));
  assert.ok(fig1.includes('<div class="why" hidden><span class="ask">Why?</span><span class="kinds" role="group" aria-label="Kind of reason">' +
    '<button type="button" data-kind="noise">Method noise</button><button type="button" data-kind="paper_error">Paper error</button>' +
    '<button type="button" data-kind="follows">Follows another result</button><button type="button" data-kind="data_release">Data release</button>' +
    '<button type="button" data-kind="judgment">Judgment</button></span>'));
  // the results it can follow are the paper's other results, by their ids
  assert.ok(fig1.includes('<select class="follows" aria-label="The result it follows" hidden><option value="">Pick the result</option><option value="table1">table1: Table 1, two methods</option>'));
  assert.ok(!/<option value="fig1\.curve">/.test(fig1));
  // Not OK asks for the reason too, without a kind
  const fig2 = html.slice(html.indexOf('id="fig-2"'), html.indexOf('id="tables-0"'));
  assert.ok(fig2.includes("<textarea") && !fig2.includes('class="why"'));
});

test("the review blocks name each result by its id in results.json, with the reason as {kind, text}", () => {
  const r = review();
  const res = r.papers[0].results;
  res.items.push({ ...res.items[0], id: "fig1.b", label: "Fig. 1, the other curve", verdict: "agrees" }); // agrees already: no block when the reviewer says Agrees
  res.items.push({ ...res.items[0], id: "fig1.c-2", label: "Fig. 1, a third", verdict: "differs", review: { verdict: "differs", computed: "partly", by: "x", url: "u", reason: { kind: "judgment", text: "old" } } });
  const { summary } = core.reviewHtml(r, ctx);
  const by = Object.fromEntries(summary.units.map((u) => [u.title, u.key]));
  const said = {
    [by["Fig. 1"]]: { v: "agrees", kind: "noise", note: "  Within the spread of\nour five seeds. " },
    [by["Table 1"]]: { v: "agrees", kind: "follows", item: "fig1.curve", note: "Same setting as Fig. 1." },
    [by["Table 2"]]: { v: "differs" }, // unfinished: no block
    [by["Fig. 2"]]: { v: "no", note: "Draw it." }, // not a verdict: no block
  };
  const blocks = core.reviewBlocks(summary.units, (k) => said[k] || {});
  assert.deepEqual(blocks, [
    { paper: "PMC1", item: "fig1.curve", verdict: "agrees", computed: "partly", reason: { kind: "noise", text: "Within the spread of our five seeds." } },
    // computed is what the numbers gave, as the earlier review recorded it
    { paper: "PMC1", item: "fig1.c-2", verdict: "agrees", computed: "partly", reason: { kind: "noise", text: "Within the spread of our five seeds." } },
    { paper: "PMC1", item: "table1", verdict: "agrees", computed: "differs", reason: { kind: "follows", text: "Same setting as Fig. 1.", item: "fig1.curve" } },
  ]);
  // Differs for the figure: each result that does not say Differs gets a block, the one that does gets none
  const differs = core.reviewBlocks(summary.units, (k) => (k === by["Fig. 1"] ? { v: "differs", kind: "judgment", note: "The curves cross at 0.3." } : {}));
  assert.deepEqual(differs.map((b) => [b.item, b.computed]), [["fig1.curve", "partly"], ["fig1.b", "agrees"]]);
  // the blocks go with the review as JSON, in a fence the reason cannot close
  const at = { repo: "o/r", pull: 7, sha: "a".repeat(40) };
  const text = core.reviewBlocksText([{ paper: "PMC1", item: "t.1", verdict: "agrees", computed: "partly", reason: { kind: "noise", text: "a ``` b" } }], at);
  assert.ok(text.startsWith("**Review blocks for results.json** (by and url: this review)\n\n````json\n") && text.endsWith("\n````"));
  assert.deepEqual(JSON.parse(text.split("\n").slice(3, -1).join("\n")), {
    schema: "paper2repro/review-decisions/v1", repo: "o/r", pull: 7, sha: "a".repeat(40),
    reviews: [{ paper: "PMC1", item: "t.1", verdict: "agrees", computed: "partly", reason: { kind: "noise", text: "a ``` b" } }],
  });
  assert.equal(core.reviewBlocksText([], at), "");
  assert.equal(core.DECISIONS_SCHEMA, "paper2repro/review-decisions/v1");
  // the units the page keeps name their results by id
  assert.deepEqual(summary.units[0].items.map((x) => x.id), ["fig1.curve", "fig1.b", "fig1.c-2"]);
});

test("the paper's claims are listed for approval, each with the results it rests on", () => {
  const r = review();
  r.papers[0].results.claims = [
    { id: "c1", text: "Method A beats <B>.", where: "Abstract", test: "A > B on Table 1", result: "holds", items: ["table1", "text.n"] },
    { id: "c2", text: "The curve rises.", where: "Results, p. 4", test: "slope > 0", result: "partly", items: ["fig1.curve"] },
  ];
  const { html, summary } = core.reviewHtml(r, ctx);
  const sec = html.slice(html.indexOf('id="claims-0"'), html.indexOf('id="code"'));
  assert.ok(html.indexOf('id="tables-0"') < html.indexOf('id="claims-0"'));
  assert.ok(sec.includes("<h2>Claims</h2>") && sec.includes("Method A beats &lt;B&gt;.") && sec.includes("Abstract"));
  assert.ok(sec.includes('<span class="chip r-holds">holds</span>') && sec.includes('<span class="chip r-partly">partly</span>'));
  assert.ok(sec.includes('<a href="#i-table1">Table 1</a>') && sec.includes('<a href="#i-text.n">Number of chains</a>') && sec.includes('<a href="#i-fig1.curve">Fig. 1</a>'));
  assert.ok(sec.includes('data-title="The paper&#39;s claims" data-ask="ok"'));
  assert.deepEqual(summary.units.map((u) => u.title), ["Fig. 1", "Fig. 2", "Table 1", "Table 2", "The paper's claims", "Changes outside the paper folder"]);
  assert.equal(summary.units[4].match, false); // claims are always approved by a person
  // a figure says which claims rest on it
  const fig1 = html.slice(html.indexOf('id="fig-1"'), html.indexOf('id="fig-2"'));
  assert.ok(fig1.includes('<p class="claims-on">Claims on it: <span class="chip r-partly">c2 partly</span></p>'));
  // a change to the claims asks again
  const again = review();
  again.papers[0].results.claims = structuredClone(r.papers[0].results.claims);
  again.papers[0].results.claims[1].result = "holds";
  assert.notEqual(unitsBy(again)["The paper's claims"].key, unitsBy(r)["The paper's claims"].key);
  // no claims: the section says so and asks nothing
  const none = core.reviewHtml(review(), ctx).html;
  assert.ok(none.includes("results.json lists no claims.") && !none.includes("The paper&#39;s claims"));
});
