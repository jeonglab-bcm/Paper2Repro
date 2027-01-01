// The app in a real browser, with GitHub answered from a local clone (mock-github.cjs).
//
//   node review-site/tests/browser.test.cjs                 the small repository of fixture.cjs
//   REVIEW_CLONE=work/fossil REVIEW_REPO=jeonglab-bcm/fossil REVIEW_PULLS=pulls.json \
//     node review-site/tests/browser.test.cjs               every pull request of a real clone
//
// Needs Playwright with Chromium. pulls.json: [{number, title, user: {login}, head: {ref}, git}].
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");
const { makeMock } = require("./mock-github.cjs");
const { makeRepo } = require("./fixture.cjs");

const ROOT = path.resolve(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css" };

/** Serves the app; the first page lists the open pull requests of `repo`. */
function serve(repo) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "") || "index.html";
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    const body = fs.readFileSync(file);
    res.end(rel === "index.html" ? body.toString().replace(/data-repo="[^"]*"/, `data-repo="${repo}"`) : body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}
async function open(browser, mock, viewport = { width: 1280, height: 1000 }) {
  const ctx = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.route(/^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//, mock.handle);
  await ctx.route(/^https:\/\/github\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>GitHub</title>" }));
  const page = await ctx.newPage();
  // how the app asks GitHub: the cache mode of each request to the API
  await page.addInitScript(() => {
    const real = window.fetch;
    window.asked = [];
    window.fetch = (url, init) => { if (String(url).startsWith("https://api.github.com/")) window.asked.push((init && init.cache) || "default"); return real(url, init); };
  });
  page.errors = [];
  page.on("pageerror", (err) => page.errors.push(String(err)));
  page.on("console", (m) => { if (m.type() === "error" && !/404|403|422|500/.test(m.text())) page.errors.push(m.text()); }); // the answers the tests ask the stand-in for
  return page;
}
/** Presses the button that sends the review, and gives the address of the tab it opens on GitHub. */
async function sendAndSee(page, button = ".bar .send") {
  const [tab] = await Promise.all([page.waitForEvent("popup"), page.locator(button).click()]);
  await tab.waitForURL(/^https:\/\/github\.com\//);
  const url = tab.url();
  await tab.close();
  await page.bringToFront();
  return url;
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const picturesLoaded = (page) => page.evaluate(async () => {
  const imgs = [...document.querySelectorAll(".stage img")];
  imgs.forEach((i) => { i.loading = "eager"; });
  await Promise.all(imgs.map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })));
  return { all: imgs.length, ok: imgs.filter((i) => i.naturalWidth > 0).length };
});

/** The first page as its groups: [[heading, ["#7 its state", ...]], ...]. */
const groupsOf = (page) => page.locator(".rgroup").evaluateAll((gs) => gs.map((g) => [g.querySelector(".ghead").textContent, [...g.querySelectorAll(".rcard")].map((c) => `#${c.dataset.number} ${c.querySelector(".rstate").textContent}`)]));
/** What the browser keeps, changed as an older version or another day would have left it. */
const kept = (page, fn, arg) => page.evaluate(([code, a]) => {
  const sumKey = "rv:sum:o/r:#7", sum = JSON.parse(localStorage[sumKey]);
  const say = (title, v) => { const k = `rv:o/r:${sum.units.find((u) => u.title === title).key}`; localStorage[k] = JSON.stringify({ ...JSON.parse(localStorage[k] || "{}"), v }); };
  new Function("sum", "say", "arg", code)(sum, say, a);
  localStorage[sumKey] = JSON.stringify(sum);
}, [`(${fn})(sum, say, arg)`, arg]);
const home = async (page, base) => { await page.goto(base); await page.waitForSelector(".rcard .vbar"); };

async function small(browser, base) {
  const repo = makeRepo();
  const mock = makeMock({ clone: repo.clone, owner: "o", repo: "r", pulls: repo.pulls, branches: repo.branches });
  // the same repository as o/r2, where the paper is already in and pull request 9 changes it: its base is the paper's commit
  const paper = require("child_process").execFileSync("git", ["-C", repo.clone, "rev-parse", "origin/paper"]).toString().trim();
  const later = makeMock({ clone: repo.clone, owner: "o", repo: "r2", base: paper, pulls: [{ number: 9, title: "PMC1: more", user: { login: "someone" }, head: { ref: "paper" }, updated_at: "2026-11-12T00:00:00Z", git: "origin/paper" }] });
  const page = await open(browser, { handle: (route) => (route.request().url().includes("/o/r2/") ? later : mock).handle(route) });
  const step = async (name, fn) => { try { await fn(); console.log("ok  ", name); } catch (err) { console.log("FAIL", name); throw err; } };

  await step("the first page has a box for a link and lists what is open", async () => {
    await page.goto(base);
    await page.waitForSelector(".rcard");
    assert.equal(await page.locator(".paste input").count(), 1);
    assert.equal(await page.locator(".rcard").count(), 1);
    await page.waitForSelector(".rcard .vbar");
    assert.equal(await page.locator(".rcard .pmc").textContent(), "PMC1");
    assert.equal(await page.locator(".rcard .progress").textContent(), "Not opened yet");
    assert.deepEqual(await groupsOf(page), [["To review 1", ["#7 Not opened"]]]);
    // who is asked to review, as GitHub says with the list; with no token the page does not know which one reads
    assert.equal(await page.locator(".rcard .asked").textContent(), "Review asked of alice, Reviewer and Stats team");
    assert.equal(await page.locator(".rcard .asked.you").count(), 0);
  });

  await step("a link that is not GitHub's is refused with a reason", async () => {
    await page.locator(".paste input").fill("https://example.org/x");
    await page.locator(".paste button").click();
    assert.match(await page.locator(".paste-error").textContent(), /not a GitHub/);
  });

  await step("a pasted pull request link opens its review", async () => {
    await page.locator(".paste input").fill("https://github.com/o/r/pull/7/files");
    await page.locator(".paste button").click();
    await page.waitForSelector(".dbox");
    assert.equal(new URL(page.url()).search, "?r=o/r/pull/7");
    assert.equal(await page.locator(".dbox").count(), 5);
    assert.equal(await page.locator("h1").textContent(), "A paper <script>alert(1)</script>");
    assert.equal(await page.locator("script").count(), 1); // app.js only
    assert.equal(await page.locator(".refline .chip.ci-passed").count(), 1);
    assert.equal(await page.locator(".refline .asked").textContent(), "review asked of alice, Reviewer and Stats team"); // next to the commit
    assert.deepEqual(await picturesLoaded(page), { all: 3, ok: 3 });
    assert.equal(await page.locator(".matrix td.err").count(), 1);
  });

  await step("the method's file is read and coloured, the shared file is a diff", async () => {
    const file = page.locator('details.file[data-path="PMC1/package/src/m/core.py"]');
    await file.locator("pre.code .l").first().waitFor();
    assert.equal(await file.locator("pre.code .l").count(), 4);
    assert.ok((await file.locator(".hljs-keyword").count()) > 0);
    assert.match(await file.locator("pre.code").textContent(), /<b>not html<\/b>/);
    assert.equal(await page.locator('details.file[data-path="README.md"] .l.add').count(), 1);
    assert.equal(await page.locator('details.file[data-path$="check_results.py"]').count(), 0);
  });

  await step("each figure and table has its decision below it, and there is no section of decisions", async () => {
    assert.equal(await page.locator(".dbox").count(), 5);
    assert.equal(await page.locator("#fig-1 .dbox").count(), 1);
    assert.equal(await page.locator("#fig-2 .dbox").count(), 1);
    assert.equal(await page.locator("#i-table1 + .dbox").count(), 1);
    assert.equal(await page.locator("#code .dbox").count(), 1);
    assert.deepEqual(await page.locator("h2").allTextContents(), ["Figures", "Tables", "Claims", "Code"]);
    assert.deepEqual(await page.locator(".tabs a").evaluateAll((as) => as.map((a) => a.childNodes[0].textContent.trim())), ["Figures", "Tables", "Claims", "Code"]);
    assert.equal(await page.locator("#claims-0 .note").textContent(), "results.json lists no claims.");
    // no trusted AI prediction: the page says so, and nothing is approved in bulk
    assert.equal(await page.locator(".triage").textContent(), "No trusted AI prediction is available, so nothing is approved in bulk. Each figure and table needs your decision.");
    assert.equal(await page.locator(".rest").count(), 0);
    assert.equal(await page.locator("details.matched").count(), 0);
    // the number in the text is not asked: it is listed below the tables, closed, with no decision
    const aside = page.locator("details.aside");
    assert.equal(await aside.locator("summary").first().textContent(), "Not asked: 1 number in the text");
    assert.equal(await aside.evaluate((d) => d.open), false);
    assert.equal(await aside.locator(".dbox").count(), 0);
    assert.equal(await aside.locator("#i-text\\.n").count(), 1);
    await aside.locator("summary").first().click();
    assert.ok(await aside.locator("#i-text\\.n").isVisible());
    await aside.locator("summary").first().click();
    // a figure block is the pictures, then the question; what was measured and why stays closed
    const gap = await page.evaluate(() => {
      const st = document.querySelector("#fig-1"), box = st.querySelector(".dbox");
      return Math.round(box.getBoundingClientRect().top - st.querySelector(".views").getBoundingClientRect().bottom);
    });
    assert.ok(gap >= 0 && gap < 40, `gap ${gap}`);
    assert.equal(await page.locator("#fig-1 .irow").isVisible(), false);
    assert.equal(await page.locator("svg").count(), 0);
    await page.locator("#fig-1 details.info > summary").click();
    assert.equal(await page.locator("#fig-1 .irow").isVisible(), true);
    assert.match(await page.locator("#fig-1 details.info").textContent(), /Our curve is lower\./);
    await page.locator("#fig-1 details.info > summary").click();
    // a table shows its numbers, then the question
    assert.equal(await page.locator("#i-table1 .matrix").isVisible(), true);
  });

  await step("a verdict of your own and a comment are kept and counted", async () => {
    const fig = page.locator("#fig-1 .dbox"), table = page.locator("#i-table1 + .dbox"), drawing = page.locator("#fig-2 .dbox");
    // a decision is Accept or Revise; the verdicts and the reason come with Revise
    assert.equal(await fig.locator(".ask").first().textContent(), "The pull request says Partly (60% within 2 px, pass 75%).");
    assert.deepEqual(await fig.locator(".because li").allTextContents(), ["Our curve is lower."]); // why, at the question; the details stay closed
    assert.equal(await page.locator("#fig-1 .irow").isVisible(), false);
    assert.equal(await page.locator(".again:visible").count(), 0);
    assert.deepEqual(await fig.locator(".decide button:visible").allTextContents(), ["Accept", "Revise"]);
    assert.equal(await fig.locator("textarea").isVisible(), false);
    await fig.locator(".differ").click();
    assert.deepEqual(await fig.locator(".mine button:visible").allTextContents(), ["Agrees", "Differs"]); // not Partly again
    assert.equal(await fig.locator("textarea").getAttribute("placeholder"), "Why? For the author (needed)");
    assert.equal(await page.locator(".bar .done").textContent(), "0"); // nothing is decided by Revise alone
    await fig.locator(".differ").click(); // and it closes again
    assert.equal(await fig.locator(".mine").isVisible(), false);
    assert.equal(await fig.locator("textarea").isVisible(), false);
    await fig.locator(".differ").click();
    await fig.locator('.mine button[data-v="agrees"]').click();
    // a verdict of your own is not decided until it says why: the kind of reason, and the reason itself
    assert.equal(await fig.locator(".state").textContent(), "You say: Agrees. Not decided yet: Pick why: method noise, paper error, follows another result, data release or judgment.");
    assert.equal(await page.locator(".bar .done").textContent(), "0");
    assert.deepEqual(await fig.locator(".why .kinds button:visible").allTextContents(), ["Method noise", "Paper error", "Follows another result", "Data release", "Judgment"]);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA"); // the reason is next
    await fig.locator("textarea").fill("The curve agrees within noise.");
    assert.match(await fig.locator(".state").textContent(), /Not decided yet: Pick why/);
    assert.deepEqual(await page.locator(".phead .rmap .m-open .mchip").first().textContent(), "Fig. 1: Partly → Agrees needs a reason with a comment");
    // "follows" names the result it follows, by its id
    await fig.locator('.why button[data-kind="follows"]').click();
    assert.equal(await fig.locator(".follows").isVisible(), true);
    assert.equal(await fig.locator(".state").textContent(), "You say: Agrees. Not decided yet: Pick the result it follows.");
    assert.deepEqual((await fig.locator(".follows option").allTextContents()).slice(0, 3), ["Pick the result", "table1: Table 1, two methods", "text.n: Number of chains"]);
    await fig.locator(".follows").selectOption("table1");
    assert.equal(await fig.locator(".state").textContent(), "You say: Agrees");
    assert.equal(await page.locator(".bar .done").textContent(), "1");
    // a reason that says nothing is not a reason
    await fig.locator("textarea").fill("Partly → Agrees");
    assert.match(await fig.locator(".state").textContent(), /Not decided yet: Say why in your own words/);
    await fig.locator("textarea").fill("The curve agrees within noise.");
    await fig.locator('.why button[data-kind="noise"]').click();
    assert.equal(await fig.locator(".follows").isVisible(), false);
    assert.equal(await fig.locator(".state").textContent(), "You say: Agrees");
    assert.deepEqual(await fig.locator(".why button[aria-pressed=true]").allTextContents(), ["Method noise"]);
    // Accept passes it: one click, and the next one not decided comes to the top
    await table.locator('button[data-v="same"]').click();
    assert.equal(await table.locator(".state").textContent(), "You accept: Differs");
    assert.equal(await table.locator(".mine").isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.title), "Table 2");
    // (to the top, or as far as this short page scrolls)
    await page.waitForFunction(() => { const top = document.querySelectorAll(".nblock")[1].getBoundingClientRect().top; return top >= 0 && (top < 120 || scrollY >= document.documentElement.scrollHeight - innerHeight - 2); });
    assert.ok(await page.evaluate(() => scrollY > 1000));
    // what is accepted can still get a comment, one click away
    assert.equal(await table.locator("textarea").isVisible(), false);
    await table.locator(".addnote").click();
    assert.equal(await table.locator("textarea").getAttribute("placeholder"), "Comment for the author");
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
    // Revise takes back what was accepted, and Accept what was revised
    await table.locator(".differ").click();
    assert.deepEqual([await table.locator(".state").textContent(), await page.locator(".bar .done").textContent()], ["", "1"]);
    await table.locator('.mine button[data-v="partly"]').click();
    assert.match(await table.locator(".state").textContent(), /^You say: Partly\. Not decided yet: Pick why/);
    await table.locator('button[data-v="same"]').click();
    assert.equal(await table.locator(".state").textContent(), "You accept: Differs");
    assert.equal(await drawing.locator(".ask").textContent(), "Is this OK?");
    await drawing.locator('button[data-v="no"]').click();
    assert.equal(await drawing.locator(".state").textContent(), "Not OK. Not decided yet: Write what is not OK.");
    assert.equal(await drawing.locator(".why").count(), 0); // no kind: Not OK is not a verdict
    await drawing.locator("textarea").fill("Draw it.");
    assert.equal(await drawing.locator(".state").textContent(), "Not OK");
    assert.equal(await page.locator(".bar .done").textContent(), "3");
    assert.equal(await page.locator(".bar .all").textContent(), "5");
    // what is decided shows: in the bar, at the top of its figure or table, and in the list of the review
    assert.equal(await page.locator(".bar .chg").textContent(), " · 2 to change");
    assert.deepEqual([await page.locator("#fig-1").getAttribute("data-mine"), await page.locator(".nblock").first().getAttribute("data-mine"), await page.locator(".nblock").nth(1).getAttribute("data-mine")], ["change", "same", ""]);
    const row = (cls) => page.locator(`.phead .rmap .m-${cls} .mchip`).allTextContents();
    assert.deepEqual(await row("open"), ["Table 2", "Changes outside the paper folder"]);
    assert.deepEqual(await row("change"), ["Fig. 1: Partly → Agrees with a comment", "Fig. 2: Not OK with a comment"]);
    assert.deepEqual(await row("same"), ["Table 1"]);
    assert.equal(await page.locator(".phead .rmap .mfoot").count(), 0);
    await page.locator(".phead .rmap .m-same .mchip").click(); // a name goes to its table
    assert.equal(await page.evaluate(() => document.activeElement.dataset.title), "Table 1");
    // no token: Add review copies the review and opens the pull request at its comment box, where it is pasted
    assert.equal(await page.locator(".bar .send").textContent(), "Add review");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#issuecomment-new");
    assert.equal(await page.locator(".bar .sendnote").textContent(), "The review is copied. Paste it in the comment box of #7. Open #7. Add a GitHub token that may write, and the page submits the review itself.");
    assert.equal(await page.locator(".bar .sendnote a").getAttribute("href"), "https://github.com/o/r/pull/7#issuecomment-new");
    assert.equal(mock.state.reviews.length, 0);
    const text = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(text, /### Review of PMC1 at [0-9a-f]{7} \(#7\)/);
    assert.match(text, /\*\*Verdicts to change \(1\)\*\*\n- \*\*Fig\. 1\*\*: Partly → Agrees\. Method noise: The curve agrees within noise\./);
    // and as review blocks for results.json, by the id of each result, with the reason as {kind, text}
    const block = /\*\*Review blocks for results\.json\*\* \(by and url: this review\)\n\n```json\n([\s\S]*?)\n```/.exec(text);
    assert.ok(block, text);
    assert.deepEqual(JSON.parse(block[1]), {
      schema: "paper2repro/review-decisions/v1", repo: "o/r", pull: 7, sha: await page.evaluate(() => JSON.parse(localStorage["rv:sum:o/r:#7"]).sha),
      reviews: [{ paper: "PMC1", item: "fig1.curve", verdict: "agrees", computed: "partly", reason: { kind: "noise", text: "The curve agrees within noise." } }],
    });
    assert.match(text, /\*\*Not OK \(1\)\*\*\n- \*\*Fig\. 2\*\*: Draw it\./);
    assert.match(text, /\*\*Accepted \(1\):\*\* Table 1 \(Differs\)/);
    assert.match(text, /\*\*Not decided \(2\)\*\*\n- \*\*Table 2\*\*\n- \*\*Changes outside the paper folder\*\*/);
    assert.match(await page.locator(".phead .rmap .mfoot").textContent(), /^Review copied .+\. Nothing changed since\.$/);
  });

  await step("the next one not decided is one click away, and each is decided by the reviewer", async () => {
    await page.locator(".next").click();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.title), "Table 2");
    await page.locator(".next").click();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.title), "Changes outside the paper folder");
    // with no trusted AI prediction nothing is approved in bulk: there is no button for the rest
    assert.equal(await page.locator(".restbar, .rest").count(), 0);
    await page.locator('#i-table2 + .dbox button[data-v="same"]').click();
    await page.locator('#code .dbox button[data-v="ok"]').click();
    assert.equal(await page.locator("#i-table2 + .dbox .state").textContent(), "You accept: Agrees"); // the pull request says Exact
    assert.equal(await page.locator("#code .dbox .state").textContent(), "OK");
    assert.equal(await page.locator(".bar .done").textContent(), "5");
    assert.equal(await page.locator(".next").isVisible(), false);
    await page.reload();
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator(".bar .done").textContent(), "5");
    assert.equal(await page.locator("#fig-1 .dbox .state").textContent(), "You say: Agrees");
    assert.equal(await page.locator("#fig-1 .dbox textarea").inputValue(), "The curve agrees within noise.");
    await page.locator(".back").click();
    await page.waitForSelector(".rcard .progress b");
    assert.equal(await page.locator(".rcard .progress").textContent(), "5 of 5 decided");
    assert.match(await page.locator(".recent").textContent(), /o\/r #7 · PMC1/);
    // all decided, two of them to change, and decided on after the review was copied
    assert.deepEqual(await groupsOf(page), [["Changes requested 1", ["#7 Changes requested"]]]);
    assert.equal(await page.locator(".rcard .rchange").textContent(), "2 to change: Fig. 1, Fig. 2");
    assert.equal(await page.locator(".rcard .rsent").textContent(), "Decisions changed since you copied the review");
  });

  await step("a decision saved by an older version keeps its comment and asks again", async () => {
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("rv:o/r:") && JSON.parse(localStorage[k]).v === "ok");
      localStorage.setItem(key, JSON.stringify({ d: "ok", note: "an old note" }));
    });
    await page.locator(".rcard").click();
    await page.waitForSelector(".dbox");
    const old = page.locator("#code .dbox");
    assert.equal(await old.locator(".state").textContent(), "");
    assert.equal(await old.locator("textarea").inputValue(), "an old note");
    assert.equal(await page.locator(".bar .done").textContent(), "4");
    await page.locator(".back").click();
    await page.waitForSelector(".rcard");
    assert.deepEqual(await groupsOf(page), [["To review 1", ["#7 In progress"]]]);
    assert.equal(await page.locator(".rcard .facts").innerText(), "4 of 5 decided\n2 to change: Fig. 1, Fig. 2");
  });

  await step("the first page keeps apart what is to review, where changes are requested and what is accepted", async () => {
    await page.locator(".rcard").click();
    await page.waitForSelector(".dbox");
    await page.locator('#code .dbox button[data-v="ok"]').click();
    assert.equal(await page.locator(".bar .sendnote").isVisible(), false); // what the button said was of before this decision
    await sendAndSee(page);
    await page.locator(".back").click();
    await page.waitForSelector(".rcard .vbar");
    assert.deepEqual(await groupsOf(page), [["Changes requested 1", ["#7 Changes requested"]]]);
    assert.match(await page.locator(".rcard .rsent").textContent(), /^Review copied /);
    // a review kept by an older version did not keep what the pull request says: the results tell that Fig. 1 is a change
    await kept(page, (sum, say) => { say("Fig. 2", "ok"); delete sum.units; });
    await home(page, base);
    await page.waitForFunction(() => document.querySelector(".rcard .rstate").textContent === "Changes requested");
    assert.equal(await page.locator(".rcard .rchange").textContent(), "1 to change: Fig. 1");
    assert.equal(await page.locator(".rcard .rsent").textContent(), "Decisions changed since you copied the review");
    assert.equal(await page.locator(".rcard .pmc").textContent(), "PMC1");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage["rv:sum:o/r:#7"]).units.length), 5);
    // everything as the pull request says
    await kept(page, (sum, say) => say("Fig. 1", "partly"));
    await home(page, base);
    assert.deepEqual(await groupsOf(page), [["Accepted 1", ["#7 Accepted"]]]);
    assert.equal(await page.locator(".rcard .rchange").count(), 0);
    // the pull request changes after that: it is to review again, and the card says how much
    await kept(page, (sum, say, sha) => { sum.was = sum.sha; sum.sha = sha; }, "0".repeat(40));
    await home(page, base);
    await page.waitForSelector(".rcard .ragain");
    assert.deepEqual(await groupsOf(page), [["To review 1", ["#7 Changed since your review"]]]);
    assert.equal(await page.locator(".rcard .facts").innerText(), "5 of 5 decided before it changed\nnothing in the paper to decide again");
    await kept(page, (sum) => { sum.sha = sum.was; });
    await home(page, base);
  });

  await step("a page left open asks GitHub again when the reader comes back to it", async () => {
    // ten minutes pass, and the reader comes back to the tab
    const comeBackLater = () => page.evaluate(() => { Date.now = ((now) => () => now() + 600000)(Date.now); window.dispatchEvent(new Event("focus")); });
    const first = await page.locator(".rcard").getAttribute("data-sha");
    // GitHub is asked past the browser's cache, which keeps its answers for a minute
    assert.deepEqual(await page.evaluate(() => [...new Set(window.asked)]), ["no-cache"]);
    // coming back at once asks nothing
    let calls = mock.state.calls;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(200);
    assert.equal(mock.state.calls, calls);
    // the first page: the pull request got a commit, so its card is drawn again and is to review again
    const second = repo.push();
    assert.notEqual(second, first);
    await comeBackLater();
    await page.waitForSelector(`.rcard[data-sha="${second}"] .ragain`);
    assert.deepEqual(await groupsOf(page), [["To review 1", ["#7 Changed since your review"]]]);
    // a review opened from there is at that commit, with the files of that commit
    await page.locator(".rcard").click();
    await page.waitForSelector(".dbox");
    assert.match(await page.locator(".refline").textContent(), new RegExp(second.slice(0, 7)));
    assert.equal(await page.locator('details.file[data-path$="more1.py"]').count(), 1);
    assert.equal(await page.locator(".bar .done").textContent(), "5");
    // a review that is open: a new commit is said, and the page waits for the reader
    const third = repo.push();
    await comeBackLater();
    await page.waitForSelector(".stale");
    assert.equal(await page.locator(".stale span").textContent(), `There is a new commit, ${third.slice(0, 7)}. This page shows ${second.slice(0, 7)}. Your decisions are kept.`);
    assert.match(await page.locator(".refline").textContent(), new RegExp(second.slice(0, 7)));
    await comeBackLater(); // said once
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".stale").count(), 1);
    // "Later" puts it away, and it is said again the next time
    await page.locator(".stale .later").click();
    assert.equal(await page.locator(".stale").count(), 0);
    await comeBackLater();
    await page.waitForSelector(".stale");
    await page.locator(".stale .now").click();
    await page.waitForFunction((sha) => document.querySelector(".refline")?.textContent.includes(sha), third.slice(0, 7));
    assert.equal(await page.locator(".stale").count(), 0);
    assert.equal(await page.locator('details.file[data-path$="more2.py"]').count(), 1);
    assert.equal(await page.locator(".bar .done").textContent(), "5");
    await home(page, base);
    assert.deepEqual(await groupsOf(page), [["Accepted 1", ["#7 Accepted"]]]);
  });

  await step("a change to a paper that is already in the repository still shows the original", async () => {
    // the change holds two new files and no picture: the published figure is read from the paper's folder
    const calls = later.state.calls;
    await page.goto(base + "?r=o/r2/pull/9");
    await page.waitForSelector(".dbox");
    assert.deepEqual(await page.locator('details.file').evaluateAll((ds) => ds.map((d) => d.dataset.path.split("/").pop())), ["more1.py", "more2.py"]);
    assert.deepEqual(await page.locator("#fig-1 .viewer figure:visible figcaption").allTextContents(), ["Original", "Ours", "Overlap"]);
    assert.deepEqual(await picturesLoaded(page), { all: 3, ok: 3 });
    assert.equal(later.state.calls - calls, 4); // the pull request, its files, the folder of published figures, the checks
    await home(page, base);
  });

  await step("what the pull request changed since you decided is said at its figure", async () => {
    await page.locator(".rcard").click();
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator(".bar .done").textContent(), "5");
    assert.equal(await page.locator(".again:visible").count(), 0);
    const seenAt = (await page.locator(".refline").textContent()).match(/[0-9a-f]{7}/)[0];
    // our Fig. 1 is drawn again, with the same verdict and explanation: the decision stands, and the page says the picture is new
    repo.push({ ours: true });
    await page.goto(base + "?r=o/r/pull/7");
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator("#fig-1 .again").textContent(), `Drawn again since you decided, at ${seenAt}. Your decision is kept. Show ours as it was Seen`);
    // ours as it was then opens in the place of ours, and a click on the picture goes between the two
    const fig1 = page.locator("#fig-1 .viewer");
    await page.locator("#fig-1 .again .wasthen").click();
    assert.deepEqual([await fig1.getAttribute("data-mode"), await fig1.locator("figure:visible figcaption").allTextContents()], ["was", ["Ours when you decided"]]);
    await page.waitForFunction(() => document.querySelector("#fig-1 figure.was img").naturalWidth === 8);
    assert.match(await fig1.locator("figure.was img").getAttribute("src"), new RegExp(`/o/r/${seenAt}[0-9a-f]+/PMC1/figure-reproduction/output/fig1_ours\\.png$`));
    await fig1.locator(".stage").click();
    assert.deepEqual([await fig1.getAttribute("data-mode"), await fig1.locator("figure:visible figcaption").allTextContents()], ["ours", ["Ours"]]);
    await fig1.locator(".stage").click();
    assert.equal(await fig1.getAttribute("data-mode"), "was");
    await fig1.locator('.modes button[data-m="side"]').click();
    assert.equal(await fig1.locator("figure:visible").count(), 3);
    // the commits that wrote our picture are read when asked for: two here, the redraw and the first
    await fig1.locator(".earlier").click();
    await fig1.locator(".versions button").first().waitFor();
    assert.match(await fig1.locator(".versions .vhead").textContent(), /^Ours was written 2 times\./);
    // each version is a picture, named by how many commits before the head of the pull request it was written
    const behind = (sha) => Number(require("child_process").execFileSync("git", ["-C", repo.clone, "rev-list", "--count", `${sha}..origin/paper`]).toString());
    const shas = await fig1.locator(".versions button").evaluateAll((bs) => bs.map((b) => b.dataset.sha));
    const [now, first] = shas.map(behind);
    assert.ok(first > now && first > 1, `${now} ${first}`);
    assert.deepEqual(await fig1.locator(".versions .vago").allTextContents(), ["As it is now", `${first} commits ago`]);
    const whens = await fig1.locator(".versions .vwhen").allTextContents();
    assert.ok(whens[0].startsWith(now ? `Written ${now} commit${now === 1 ? "" : "s"} ago, ` : "Written by the latest commit, ") && !/commit/.test(whens[1]), JSON.stringify(whens));
    assert.match((await fig1.locator(".versions .vmsg").allTextContents()).join(" | "), /^more \d+ \| paper$/);
    await page.waitForFunction(() => [...document.querySelectorAll("#fig-1 .versions img")].every((i) => i.naturalWidth === 8));
    assert.equal(await fig1.locator(".versions img").count(), 2);
    assert.equal(await fig1.locator(".earlier").isVisible(), false);
    await fig1.locator(".versions button").nth(1).click();
    assert.equal(await fig1.getAttribute("data-mode"), "was");
    assert.match((await fig1.locator("figure:visible figcaption").allTextContents())[0], new RegExp(`^Ours, ${first} commits ago \\(.+\\)$`));
    assert.equal(await fig1.locator('.versions button[aria-current="true"]').count(), 1);
    assert.equal(await fig1.locator('.versions button[aria-current="true"] .vmsg').textContent(), "paper");
    await page.waitForFunction(() => document.querySelector("#fig-1 figure.was img").naturalWidth === 8);
    await fig1.locator(".versions button").first().click(); // back to ours as it is now
    assert.equal(await fig1.getAttribute("data-mode"), "ours");
    assert.equal(await fig1.locator('.versions button[aria-current="true"] .vago').textContent(), "As it is now");
    await fig1.locator('.modes button[data-m="side"]').click();
    assert.equal(await page.locator(".again:visible").count(), 1);
    assert.deepEqual([await page.locator("#fig-1 .dbox .state").textContent(), await page.locator(".bar .done").textContent()], ["You accept: Partly", "5"]);
    assert.match((await page.locator(".phead .rmap .m-same .mchip").allTextContents()).join(" | "), /Fig\. 1 with a comment drawn again/);
    await page.locator("#fig-1 .again .seen").click();
    assert.equal(await page.locator(".again:visible").count(), 0);
    await page.reload();
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator(".again:visible").count(), 0);
    // the explanation of Fig. 1 changes: it asks again, and says what was decided before
    const decidedAt = (await page.locator(".refline").textContent()).match(/[0-9a-f]{7}/)[0];
    repo.push({ cause: "Our curve is lower after the redraw. Fig. 3 shows it too." });
    await page.goto(base + "?r=o/r/pull/7");
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator("#fig-1 .again").textContent(), `Changed since you decided, at ${decidedAt}. Then the pull request said Partly and you accepted it: “The curve agrees within noise.”. It asks again. Show ours as it was `);
    assert.deepEqual([await page.locator("#fig-1").getAttribute("data-mine"), await page.locator(".bar .done").textContent()], ["again", "4"]);
    assert.deepEqual(await page.locator(".phead .rmap .m-open .mchip").allTextContents(), ["Fig. 1 changed since you decided"]);
    assert.deepEqual(await page.locator("#fig-1 .because li").allTextContents(), ["Our curve is lower after the redraw."]);
    await page.reload(); // it is said until it is decided again
    await page.waitForSelector(".dbox");
    assert.equal(await page.locator("#fig-1 .again").isVisible(), true);
    await page.locator('#fig-1 .dbox button[data-v="same"]').click();
    assert.equal(await page.locator(".again:visible").count(), 0);
    await page.reload();
    await page.waitForSelector(".dbox");
    assert.deepEqual([await page.locator(".again:visible").count(), await page.locator(".bar .done").textContent()], [0, "5"]);
    await home(page, base);
  });

  await step("a figure shows the original, ours and the overlap at once; other views are a click away", async () => {
    await page.locator(".rcard").click();
    await page.waitForSelector(".viewer");
    const v = page.locator("#fig-1 .viewer");
    assert.equal(await v.getAttribute("data-mode"), "side");
    assert.deepEqual(await v.locator("figure:visible figcaption").allTextContents(), ["Original", "Ours", "Overlap"]);
    // three in a row, each name above its picture
    const boxes = await v.locator("figure").evaluateAll((fs) => fs.map((f) => { const r = f.getBoundingClientRect(), c = f.querySelector("figcaption").getBoundingClientRect(), i = f.querySelector("img").getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), nameAbove: c.bottom <= i.top + 1 }; }));
    assert.ok(boxes[0].left < boxes[1].left && boxes[1].left < boxes[2].left && boxes[0].top === boxes[2].top, JSON.stringify(boxes));
    assert.ok(boxes.every((b) => b.nameAbove));
    await v.locator('.modes button[data-m="swipe"]').click();
    await v.locator(".swipe").fill("20");
    assert.equal(await v.locator(".stage").evaluate((el) => el.style.getPropertyValue("--cut")), "20%");
    assert.equal(await v.locator(".stage").evaluate((el) => el.style.getPropertyValue("--ar")), "8 / 6");
    await v.locator('.modes button[data-m="overlay"]').click();
    assert.equal(await v.locator(".ovl").isVisible(), true);
    assert.equal(await v.locator(".pub").isVisible(), false);
    await v.locator('.modes button[data-m="side"]').click();
    assert.equal(await v.locator("figure:visible").count(), 3);
    // a click on a picture opens it large, alone; a click on the large one shows the next, and its name says which
    const small = (await v.locator(".ours img").boundingBox()).width;
    await v.locator(".ours img").click();
    assert.equal(await v.getAttribute("data-mode"), "ours");
    assert.deepEqual(await v.locator("figure:visible figcaption").allTextContents(), ["Ours"]);
    assert.equal(await v.locator('.modes button[aria-pressed="true"]').textContent(), "Ours");
    await v.locator(".stage").click();
    assert.deepEqual([await v.getAttribute("data-mode"), await v.locator("figure:visible figcaption").allTextContents()], ["overlay", ["Overlap"]]);
    await v.locator(".stage").click();
    assert.equal(await v.getAttribute("data-mode"), "pub");
    await v.locator('.modes button[data-m="side"]').click();
    assert.equal(await v.locator("figure:visible").count(), 3);
    // large is larger than side by side, within the window; the page knows the picture's own size for that
    await v.locator(".ours img").click();
    const large = await v.locator(".ours img").boundingBox();
    assert.ok(large.width > small && large.height <= 1000 * 0.83, JSON.stringify([small, large]));
    assert.deepEqual(await v.locator(".stage").evaluate((el) => [el.style.getPropertyValue("--nw"), el.style.getPropertyValue("--fit")]), ["8px", "calc(82vh * 1.3333)"]);
    await v.locator('.modes button[data-m="side"]').click();
  });

  await step("a link pasted anywhere on the first page opens at once", async () => {
    await page.goto(base);
    await page.waitForSelector(".rcard");
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text", "https://github.com/o/r/tree/side");
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector(".dbox");
    assert.equal(new URL(page.url()).search, "?r=o/r/tree/side");
    assert.match(await page.locator(".note").first().textContent(), /No Paper2Repro results.json/);
    assert.equal(await page.locator('details.file[data-path="tools.py"]').count(), 1);
  });

  await step("a branch that has a pull request opens as that pull request", async () => {
    await page.goto(base + "?url=" + encodeURIComponent("https://github.com/o/r/tree/paper"));
    await page.waitForSelector(".dbox");
    assert.equal(new URL(page.url()).search, "?r=o/r/pull/7");
  });

  await step("a tree link that ends in a path still finds its branch", async () => {
    await page.goto(base + "?url=" + encodeURIComponent("https://github.com/o/r/tree/side/PMC1"));
    await page.waitForSelector(".dbox");
    assert.equal(new URL(page.url()).search, "?r=o/r/tree/side");
  });

  await step("what GitHub does not find is said, with the way to add a token", async () => {
    await page.goto(base + "?r=o/r/pull/999");
    await page.waitForSelector(".problem");
    assert.match(await page.locator(".problem").textContent(), /does not find it/);
    assert.equal(await page.locator(".token").count(), 1);
  });

  await step("a used-up request limit is said, and a token can be saved", async () => {
    mock.state.rateLimited = true;
    await page.goto(base + "?r=o/r/tree/side");
    await page.waitForSelector(".problem");
    assert.match(await page.locator(".problem").textContent(), /limit for requests without a token is used up until/);
    mock.state.rateLimited = false;
    await page.locator(".token").click();
    await page.locator("dialog .tok").fill("github_pat_test");
    await page.locator("dialog .save").click();
    await page.waitForSelector(".dbox");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("rv:token"))), "github_pat_test");
  });

  await step("on a phone the review is a deck of cards: one at a time, a verdict brings the next", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + "?r=o/r/pull/7");
    await page.waitForSelector(".dbox", { state: "attached" });
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("rv:o/r:")) localStorage.removeItem(k); });
    await page.reload();
    await page.waitForSelector("body.deck .current");
    const title = () => page.locator(".deckbar .dtitle").textContent(), count = () => page.locator(".deckbar .dcount").textContent();
    assert.deepEqual([await title(), await count()], ["Fig. 1", "1 / 5"]);
    // one card on the screen, and it fits: the picture above, the verdict buttons below
    assert.equal(await page.locator(".station:visible, .nblock:visible, .outside:visible").count(), 1);
    assert.equal(await page.locator(".top").isVisible(), false);
    assert.deepEqual(await page.locator(".current .decide .opts button:visible").allTextContents(), ["Accept", "Revise"]);
    const fit = await page.evaluate(() => {
      const card = document.querySelector(".current").getBoundingClientRect(), stage = document.querySelector(".current .stage").getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".current .decide .opts button")].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect());
      return { cardBottom: Math.round(card.bottom), stageH: Math.round(stage.height), buttonsBelowPicture: buttons.every((b) => b.top >= stage.bottom), buttonsOnScreen: buttons.every((b) => b.bottom <= innerHeight), wide: buttons.every((b) => b.height >= 44) };
    });
    assert.deepEqual([fit.cardBottom, fit.buttonsBelowPicture, fit.buttonsOnScreen, fit.wide], [844, true, true, true], JSON.stringify(fit));
    assert.ok(fit.stageH >= 200, JSON.stringify(fit));
    // one picture at a time: the overlap first, a tap flips to the next
    const v = page.locator(".current .viewer");
    assert.deepEqual(await v.locator(".pick button").allTextContents(), ["Original", "Ours", "Overlap"]);
    assert.equal(await v.getAttribute("data-mode"), "overlay");
    assert.equal(await v.locator("figure:visible").count(), 1);
    await v.locator(".stage").click();
    assert.equal(await v.getAttribute("data-mode"), "pub");
    assert.equal(await v.locator(".pick button[aria-pressed=true]").textContent(), "Original");
    await v.locator('.pick button[data-m="ours"]').click();
    assert.equal(await v.locator(".ours").isVisible(), true);
    assert.equal(await v.locator(".pub").isVisible(), false);
    // Revise stays on the card and opens the verdicts and the reason, all on the screen
    await page.locator(".current .differ").click();
    assert.deepEqual(await page.locator(".current .mine button:visible").allTextContents(), ["Agrees", "Differs"]);
    assert.equal(await page.locator(".current textarea").isVisible(), true);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll(".current .mine button, .current textarea")].every((x) => x.getBoundingClientRect().bottom <= innerHeight)));
    assert.equal(await page.locator(".current .why .kinds button:visible").count(), 5); // the kinds of reason come with it
    assert.equal(await title(), "Fig. 1");
    // Accept goes straight to the next card
    await page.locator('.current .decide button[data-v="same"]').click();
    await page.waitForFunction(() => document.querySelector(".deckbar .dtitle").textContent === "Fig. 2");
    assert.equal(await count(), "2 / 5");
    // a change stays for the comment, and Next goes on
    await page.locator('.current .decide button[data-v="no"]').click();
    await page.waitForTimeout(500);
    assert.equal(await title(), "Fig. 2");
    await page.locator(".current textarea").fill("Draw it.");
    await page.locator(".current .dgo").click();
    assert.deepEqual([await title(), await count()], ["Table 1", "3 / 5"]);
    assert.equal(await page.locator(".current .matrix").isVisible(), true);
    // back and forward
    await page.locator(".dprev").click();
    assert.equal(await title(), "Fig. 2");
    assert.equal(await page.locator(".current .state").textContent(), "Not OK");
    await page.locator(".dnext").click();
    await page.locator('.current .decide button[data-v="same"]').click();
    await page.waitForFunction(() => document.querySelector(".deckbar .dtitle").textContent === "Table 2");
    await page.locator(".dnext").click();
    assert.equal(await title(), "Changes outside the paper folder");
    assert.equal(await page.locator('.current details.file[data-path="README.md"]').isVisible(), true);
    await page.locator(".dnext").click();
    // the last card: what is left, and the review to copy
    assert.equal(await title(), "Done");
    assert.equal(await page.locator(".deckend .dsum").textContent(), "3 of 5 decided. 2 are not decided yet.");
    assert.equal(await page.locator(".deckend .rest").count(), 0); // with no trusted AI prediction nothing is approved in bulk
    await page.locator(".deckend .dfirst").click();
    assert.equal(await title(), "Table 2");
    await page.locator('.current .decide button[data-v="same"]').click();
    await page.waitForFunction(() => document.querySelector(".deckbar .dtitle").textContent === "Changes outside the paper folder");
    await page.locator('.current .decide button[data-v="ok"]').click();
    await page.waitForFunction(() => document.querySelector(".deckbar .dtitle").textContent === "Done");
    assert.equal(await page.locator(".deckend .dsum").textContent(), "All 5 decided.");
    assert.equal(await page.locator(".deckend .dfirst").isVisible(), false);
    // a token is saved by now and it may write: the page submits the review to the pull request, and opens it there.
    // One decision is Not OK, so the review requests changes, and the button said so before it was pressed.
    assert.equal(await page.locator(".deckend .send").textContent(), "Request changes on GitHub");
    assert.equal(await sendAndSee(page, ".deckend .send"), "https://github.com/o/r/pull/7#pullrequestreview-5000");
    assert.equal(mock.state.reviews.length, 1);
    assert.deepEqual([mock.state.reviews[0].event, mock.state.reviews[0].commit_id], ["REQUEST_CHANGES", await page.evaluate(() => JSON.parse(localStorage["rv:sum:o/r:#7"]).sha)]);
    assert.match(mock.state.reviews[0].body, /\*\*Not OK \(1\)\*\*\n- \*\*Fig\. 2\*\*: Draw it\./);
    assert.equal(await page.locator(".deckend .sendnote").textContent(), "Your review is on #7 and requests changes. Open it on GitHub.");
    // the last card lists the decisions apart, and a name goes to its card
    assert.deepEqual(await page.locator(".deckend .rmap .m-change .mchip").allTextContents(), ["Fig. 2: Not OK with a comment"]);
    await page.locator(".deckend .rmap .m-change .mchip").click();
    assert.deepEqual([await title(), await count()], ["Fig. 2", "2 / 5"]);
    // the whole page is one tap away, and so are the cards again
    await page.locator(".dprev").click();
    await page.locator(".dpage").click();
    assert.equal(await page.evaluate(() => document.body.classList.contains("deck")), false);
    assert.equal(await page.locator("#fig-1 .viewer").getAttribute("data-mode"), "side");
    assert.equal(await page.locator(".station:visible").count(), 2);
    await page.reload();
    await page.waitForSelector(".dbox");
    assert.equal(await page.evaluate(() => document.body.classList.contains("deck")), false); // the choice is kept
    await page.locator(".bar .dcards").click();
    assert.equal(await page.evaluate(() => document.body.classList.contains("deck")), true);
    // a wide screen has no cards
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.waitForFunction(() => !document.body.classList.contains("deck"), null, { timeout: 5000 });
    assert.equal(await page.locator(".deckbar").isVisible(), false);
    assert.equal(await page.locator(".station:visible").count(), 2);
    await page.setViewportSize({ width: 390, height: 844 });
  });

  await step("a phone-wide page does not scroll sideways", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const q of ["", "?r=o/r/pull/7"]) {
      await page.goto(base + q);
      await page.waitForSelector(q ? ".dbox" : ".rcard", { state: q ? "attached" : "visible" });
      assert.equal(await overflow(page), 0, q || "first page");
    }
  });

  await step("with a token that may write, the review is submitted as a review of the pull request", async () => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(base + "?r=o/r/pull/7");
    await page.waitForSelector(".dbox", { state: "attached" });
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("rv:o/r:") || k.startsWith("rv:sent:")) localStorage.removeItem(k); });
    mock.state.reviews.length = 0;
    await page.reload();
    await page.waitForSelector("#fig-1 .dbox");
    const label = () => page.locator(".bar .send").textContent(), settled = (text) => page.waitForFunction((t) => document.querySelector(".bar .send").textContent === t, text);
    const foot = () => page.locator(".phead .rmap .mfoot").textContent(), note = () => page.locator(".bar .sendnote").textContent();
    const last = () => mock.state.reviews.at(-1);
    const sha = await page.evaluate(() => JSON.parse(localStorage["rv:sum:o/r:#7"]).sha);
    // something is not decided yet: the review is a comment, and the button says so before it is pressed
    assert.equal(await label(), "Comment on GitHub");
    await page.locator('#fig-1 .dbox button[data-v="same"]').click();
    assert.equal(await label(), "Comment on GitHub");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5000");
    assert.equal(mock.state.reviews.length, 1);
    assert.deepEqual([last().event, last().commit_id], ["COMMENT", sha]); // at the commit that was read
    assert.match(last().body, /^### Review of PMC1 at [0-9a-f]{7} \(#7\)\n\n\*\*Accepted \(1\):\*\* Fig\. 1 \(Partly\)/);
    assert.equal(await note(), "Your review is on #7 as a comment: not everything is decided yet. Open it on GitHub.");
    assert.equal(await page.locator(".bar .sendnote a").getAttribute("href"), "https://github.com/o/r/pull/7#pullrequestreview-5000");
    assert.match(await foot(), /^Review added .+\. Nothing changed since\.$/);
    // the review is as the decisions are: the button opens it, and submits no other
    await settled("Open review");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5000");
    assert.equal(mock.state.reviews.length, 1);
    assert.equal(await note(), "Your review is on #7 as it is here. Open it on GitHub.");
    // a decision more, and still a comment: the text of the same review is edited
    await page.locator('#i-table1 + .dbox button[data-v="same"]').click();
    assert.equal(await label(), "Update review");
    assert.match(await foot(), /^Your decisions changed since you added the review \(.+\)\.$/);
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5000");
    assert.equal(mock.state.reviews.length, 1);
    assert.match(last().body, /\*\*Accepted \(2\):\*\* Fig\. 1 \(Partly\); Table 1 \(Differs\)/);
    assert.equal(await note(), "Your review on #7 is updated. Open it on GitHub.");
    await settled("Open review");
    // all decided, all as the pull request says: an approval. What a submitted review does cannot be changed, so it is a new review
    assert.equal(await page.locator(".restbar, .rest").count(), 0); // each one by the reviewer: nothing is approved in bulk
    await page.locator('#fig-2 .dbox button[data-v="ok"]').click();
    await page.locator('#i-table2 + .dbox button[data-v="same"]').click();
    await page.locator('#code .dbox button[data-v="ok"]').click();
    assert.equal(await label(), "Approve on GitHub");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5001");
    assert.deepEqual([mock.state.reviews.length, last().event, last().state], [2, "APPROVE", "APPROVED"]);
    assert.equal(await note(), "Your review is on #7 and approves it. Open it on GitHub.");
    // the first page says that it is on the pull request, and names the reader among those asked to review
    await page.locator(".back").click();
    await page.waitForSelector(".rcard .vbar");
    assert.match(await page.locator(".rcard .rsent").textContent(), /^Review added /);
    assert.equal(await page.locator(".rcard .asked").textContent(), "Review asked of you, alice and Stats team");
    assert.ok(await page.locator(".rcard .asked.you").count());
    // a token that may read and not write: the review is copied, as with no token, and the page says why
    await page.locator(".rcard").click();
    await page.waitForSelector("#fig-1 .dbox");
    assert.equal(await page.locator(".refline .asked.you").textContent(), "review asked of you, alice and Stats team");
    mock.state.readOnly = true;
    await page.locator('#fig-2 .dbox button[data-v="no"]').click();
    assert.equal(await label(), "Comment on GitHub"); // Not OK without what is not OK is not decided yet
    await page.locator('#fig-2 .dbox textarea').fill("Draw it.");
    assert.equal(await label(), "Request changes on GitHub"); // one is to change
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#issuecomment-new");
    mock.state.readOnly = false;
    assert.equal(await note(), "The token may not review on this repository, so the review is copied. Paste it in the comment box of #7. Open #7. Change the token for one with Pull requests: write, and the page submits the review itself.");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\*\*Not OK \(1\)\*\*\n- \*\*Fig\. 2\*\*/);
    assert.equal(mock.state.reviews.length, 2);
    assert.match(await foot(), /^Review copied .+\. Nothing changed since\.$/);
    await settled("Request changes on GitHub");
    // GitHub does not answer: nothing is submitted and nothing is copied, and the page says so
    mock.state.broken = true;
    await page.locator('#fig-2 .dbox textarea').fill("Draw it, please.");
    await page.locator(".bar .send").click();
    await page.waitForFunction(() => /The review is not added\.$/.test(document.querySelector(".bar .sendnote").textContent));
    mock.state.broken = false;
    assert.equal(await note(), "GitHub answered 500. The review is not added.");
    assert.equal(await label(), "Request changes on GitHub");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5002");
    assert.deepEqual([mock.state.reviews.length, last().event], [3, "REQUEST_CHANGES"]);
    assert.equal(await note(), "Your review is on #7 and requests changes. Open it on GitHub.");
    // The pull request is the reader's own, which the page does not know yet: GitHub refuses the approval, and the review is a comment
    mock.state.me = "someone";
    await page.locator('#fig-2 .dbox button[data-v="ok"]').click();
    await settled("Approve on GitHub"); // once the button is done saying Submitted
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5003");
    assert.deepEqual([mock.state.reviews.length, last().event], [4, "COMMENT"]);
    assert.equal(await note(), "Your review is on #7 as a comment: GitHub takes no approval and no request for changes from the author of a pull request. Open it on GitHub.");
    // once the page knows who reads, the button of one's own pull request says Comment from the start
    await page.evaluate(() => { localStorage["rv:me"] = JSON.stringify({ login: "Someone" }); for (const k of Object.keys(localStorage)) if (k.startsWith("rv:sent:")) localStorage.removeItem(k); });
    await page.reload();
    await page.waitForSelector("#fig-1 .dbox");
    assert.equal(await label(), "Comment on GitHub");
    assert.equal(await page.locator(".refline .asked").textContent(), "review asked of alice, Reviewer and Stats team");
    assert.equal(await page.locator(".refline .asked.you").count(), 0);
    mock.state.me = "reviewer";
    await page.evaluate(() => { localStorage["rv:me"] = JSON.stringify({ login: "reviewer" }); });
    // a verdict of the reviewer's own goes to GitHub with its reason, and as a review block by the id of the result
    await page.reload();
    await page.waitForSelector("#fig-1 .dbox");
    const t1 = page.locator("#i-table1 + .dbox");
    await t1.locator(".differ").click();
    await t1.locator('.mine button[data-v="partly"]').click();
    assert.equal(await label(), "Comment on GitHub"); // no reason yet: not a request for changes
    await t1.locator('.why button[data-kind="paper_error"]').click();
    await t1.locator("textarea").fill("The paper's A ACC does not follow from its own counts.");
    assert.equal(await label(), "Request changes on GitHub");
    assert.equal(await sendAndSee(page), "https://github.com/o/r/pull/7#pullrequestreview-5004");
    assert.deepEqual([mock.state.reviews.length, last().event], [5, "REQUEST_CHANGES"]);
    assert.match(last().body, /- \*\*Table 1\*\*: Differs → Partly\. Paper error: The paper's A ACC does not follow from its own counts\./);
    const sent = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(last().body)[1]);
    assert.deepEqual(sent, { schema: "paper2repro/review-decisions/v1", repo: "o/r", pull: 7, sha,
      reviews: [{ paper: "PMC1", item: "table1", verdict: "partly", computed: "differs", reason: { kind: "paper_error", text: "The paper's A ACC does not follow from its own counts." } }] });
    // a branch has no pull request to review: its review is copied
    await page.goto(base + "?r=o/r/tree/side");
    await page.waitForSelector(".dbox");
    assert.equal(await label(), "Copy review");
    await page.locator(".bar .send").click();
    await page.waitForFunction(() => document.querySelector(".bar .send").textContent === "Copied");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^### Review of side at /);
    assert.equal(mock.state.reviews.length, 5);
  });

  assert.deepEqual(page.errors, []);
  fs.rmSync(repo.dir, { recursive: true, force: true });
}

async function real(browser, base) {
  const [owner, repo] = process.env.REVIEW_REPO.split("/");
  const pulls = JSON.parse(fs.readFileSync(process.env.REVIEW_PULLS, "utf8"));
  const mock = makeMock({ clone: process.env.REVIEW_CLONE, owner, repo, pulls });
  const page = await open(browser, mock);
  const shots = process.env.REVIEW_SHOTS;
  await page.goto(base);
  await page.waitForFunction((n) => document.querySelectorAll(".rcard .vbar").length === n, pulls.length, { timeout: 60000 });
  console.log(JSON.stringify({ firstPage: await page.locator(".rcard").count(), apiCalls: mock.state.calls, overflow: await overflow(page) }));
  if (shots) await page.screenshot({ path: path.join(shots, "app-home.png") });
  for (const p of pulls) {
    const before = mock.state.calls, t0 = Date.now();
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`${base}?url=${encodeURIComponent(`https://github.com/${owner}/${repo}/pull/${p.number}`)}`);
    await page.waitForSelector(".dbox", { timeout: 120000 });
    await page.locator("details.file[open] pre.code .l").first().waitFor({ timeout: 30000 }).catch(() => {});
    const pics = await picturesLoaded(page);
    const wide = await overflow(page);
    if (shots) await page.screenshot({ path: path.join(shots, `app-pr-${p.number}.png`) });
    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await overflow(page);
    const facts = {
      pr: p.number, decisions: await page.locator(".dbox").count(), figures: await page.locator(".station").count(),
      inFigures: await page.locator(".station .dbox").count(), inTables: await page.locator(".nblock .dbox").count(),
      pictures: `${pics.ok}/${pics.all}`, files: await page.locator("details.file").count(),
      apiCalls: mock.state.calls - before, seconds: ((Date.now() - t0) / 1000).toFixed(1), overflow: [wide, narrow],
    };
    console.log(JSON.stringify(facts));
    assert.equal(pics.ok, pics.all, `#${p.number}: every picture loads`);
    assert.deepEqual([wide, narrow], [0, 0], `#${p.number}: no sideways scroll`);
  }
  assert.deepEqual(page.errors, []);
}

(async () => {
  const server = await serve(process.env.REVIEW_REPO || "o/r");
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    await (process.env.REVIEW_CLONE ? real : small)(browser, base);
    console.log("ALL OK");
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
