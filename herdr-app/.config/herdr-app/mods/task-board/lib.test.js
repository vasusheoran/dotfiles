// Behaviour tests for the task board's pure logic (kuchbhi#1410). Run: node --test herdr-app/.config/herdr-app/mods/task-board/
// All data here is synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { column, taskBadge, lastAssistantText, whyText, logPath, wakes, columns, cliArgv } from "./lib.js";

const live = (status) => ({ address: "t-9", state: "live", status });
const card = (o = {}) => ({ id: "c1", title: "Card", state: "started", terminal: "t-9", session: "s-1", gate: null, pr: null, ...o });

test("a card with no session is queued", () => {
  assert.equal(column(card({ state: "queued", terminal: null, session: null }), {}), "queued");
});

test("a busy session is working", () => {
  assert.equal(column(card(), { term: live("working") }), "working");
});

test("an open gate is needs-you, even while the session keeps working", () => {
  assert.equal(column(card({ gate: { kind: "question", text: "?" } }), { term: live("working") }), "needs");
});

test("a session on a permission prompt is needs-you", () => {
  assert.equal(column(card(), { term: live("blocked") }), "needs");
});

test("an open PR is in review; a merged one is done", () => {
  assert.equal(column(card({ pr: "u" }), { term: live("idle"), pr: "OPEN" }), "review");
  assert.equal(column(card({ pr: "u" }), { term: live("idle"), pr: "MERGED" }), "done");
});

test("an idle session with no PR is stalled, never needs-you", () => {
  assert.equal(column(card(), { term: live("idle") }), "stalled");
  assert.equal(column(card(), { term: live("done") }), "stalled");
});

test("a session whose terminal is gone is stalled", () => {
  assert.equal(column(card(), { term: null }), "stalled");
  assert.equal(column(card(), { term: { address: "t-9", state: "exited", status: null } }), "stalled");
});

test("done and parked cards stay where the lead put them", () => {
  assert.equal(column(card({ state: "done" }), { term: null }), "done");
  assert.equal(column(card({ state: "parked" }), { term: null }), "parked");
});

test("a gate on a done card still asks the owner", () => {
  assert.equal(column(card({ state: "done", gate: { kind: "publish", text: "x" } }), {}), "needs");
});

test("the task badge is its most urgent card", () => {
  assert.equal(taskBadge(["working", "done", "needs"]), "needs");
  assert.equal(taskBadge(["working", "stalled"]), "stalled");
  assert.equal(taskBadge(["queued", "working"]), "working");
  assert.equal(taskBadge(["done", "parked"]), "done");
  assert.equal(taskBadge([]), "empty");
});

test("columns groups cards and a lead gate becomes a needs-you card", () => {
  const task = { id: "t", lead: { terminal: "t-1", gate: { kind: "finish", text: "7 reels" } }, cards: [card({ id: "c1" }), card({ id: "c2", terminal: null, session: null, state: "queued" })] };
  const g = columns(task, { terms: { "t-9": live("working") }, prs: {} });
  assert.deepEqual(g.working.map((c) => c.id), ["c1"]);
  assert.deepEqual(g.queued.map((c) => c.id), ["c2"]);
  assert.deepEqual(g.needs.map((c) => c.id), ["lead"]);
  assert.equal(g.needs[0].gate.kind, "finish");
});

test("lastAssistantText reads the last assistant text from a Claude log, skipping tool calls and a cut first line", () => {
  const log = [
    '{"type":"assistant","message":{"content":[{"type":"te',
    JSON.stringify({ type: "user", message: { content: "go" } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Rendering day 8." }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }),
    "",
  ].join("\n");
  assert.equal(lastAssistantText(log), "Rendering day 8.");
  assert.equal(lastAssistantText(""), null);
});

test("whyText prefers the log, falls back to the screen, and stays one short line", () => {
  assert.equal(whyText("Line one\n\nline two", ""), "Line one line two");
  assert.equal(whyText(null, "❯ \n● Recording take 2\n  ⎿ saved\n\n"), "⎿ saved");
  assert.equal(whyText("x".repeat(300), "").length, 140);
  assert.equal(whyText(null, ""), "");
});

test("logPath follows Claude Code's project folder naming", () => {
  assert.equal(logPath("/Users/v", "/Users/v/work/kuchbhi", "abc"), "/Users/v/.claude/projects/-Users-v-work-kuchbhi/abc.jsonl");
  assert.equal(logPath("/Users/v", "/Users/v/.cfg/x", "s"), "/Users/v/.claude/projects/-Users-v--cfg-x/s.jsonl");
});

test("wakes: a card moving into done or stalled wakes the lead once; the first look wakes nobody", () => {
  assert.deepEqual(wakes(null, { c1: "stalled" }), []);
  assert.deepEqual(wakes({ c1: "working", c2: "working" }, { c1: "stalled", c2: "working" }), [{ id: "c1", col: "stalled" }]);
  assert.deepEqual(wakes({ c1: "stalled" }, { c1: "stalled" }), []);
  assert.deepEqual(wakes({ c1: "review" }, { c1: "done" }), [{ id: "c1", col: "done" }]);
  assert.deepEqual(wakes({ c1: "working" }, { c1: "needs" }), []);
  assert.deepEqual(wakes({}, { c9: "done" }), []);
});

test("cliArgv runs the task script through `work`", () => {
  assert.deepEqual(cliArgv(["send", "t", "c1", "hi"]), ["work", ["task", "send", "t", "c1", "hi"]]);
});

test("whyText shows a markdown link as its text", () => {
  assert.equal(whyText("Wrote [poem.txt](vscode://file//x/poem.txt) and set it done.", ""), "Wrote poem.txt and set it done.");
});

test("a card the lead set back to queued is queued, even with an old session", () => {
  assert.equal(column(card({ state: "queued" }), { term: null }), "queued");
});

test("the lead is woken only when it is idle or done, never on a prompt or mid-turn", async () => {
  const { leadCanTake } = await import("./lib.js");
  const live = (status) => ({ state: "live", status });
  assert.equal(leadCanTake(live("idle")), true);
  assert.equal(leadCanTake(live("done")), true);
  assert.equal(leadCanTake(live("blocked")), false);
  assert.equal(leadCanTake(live("working")), false);
  assert.equal(leadCanTake({ state: "live", status: null }), false);
  assert.equal(leadCanTake(undefined), true); // gone: `task send` resumes it
  assert.equal(leadCanTake({ state: "exited", status: null }), true);
});
