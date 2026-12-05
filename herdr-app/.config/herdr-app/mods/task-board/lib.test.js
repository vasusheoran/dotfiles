// Behaviour tests for the task board's pure logic (kuchbhi#1410). Run: node --test herdr-app/.config/herdr-app/mods/task-board/
// All data here is synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkItems, stuckStatus, column, taskBadge, lastAssistantText, whyText, logPath, columns, cliArgv, toggleTab, lastActivity, leadsToKeep, ago, gateLinks, headline, newlyWaiting, nextLeads, leadState, lastAnswer, mcpProblems, gateCommands, stuckEpics, epicSubs, fullText, keyAction, moveSel, findSel, keyMark, closedTasks, decisionLines, checksPass, landView, landSteps, hookInput, hookVerdict, land, leadOverview, bodyParts, parkedLive, askKind, landFor, KIND_LABEL, answerParts, askExpired, clickSel, orphanLands, questionsLeft, answerArgs, wakeLine, COLUMNS, checksState, landWho, waitLine, boardClock, landCard, prRef, taskEpic, STUCK_MS, declineArgs, CI_MS, clockStale, wakeBackoff, deskPrs, takeTold, fileAddArgs, runRef, runDue, runRecord, recordRefusal, recordClock, presenceOf, ownerLine, withOwner, presenceTells, ownerItems, capLine, awayLog, awaySummary, untilOptions, guessChip, leadArgs } from "./lib.js";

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

test("an open PR waits on someone; a merged one is done", () => {
  assert.notEqual(column(card({ pr: "u" }), { term: live("idle"), pr: "OPEN" }), "review");
  assert.equal(column(card({ pr: "u" }), { term: live("idle"), pr: "MERGED" }), "done");
});

test("an idle session with no PR waits on the lead, never needs-you", () => {
  assert.equal(column(card(), { term: live("idle") }), "lead");
  assert.equal(column(card(), { term: live("done") }), "lead");
});

test("a session whose terminal is gone waits on the lead", () => {
  assert.equal(column(card(), { term: null }), "lead");
  assert.equal(column(card(), { term: { address: "t-9", state: "exited", status: null } }), "lead");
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
  assert.equal(taskBadge(["working", "lead"]), "working");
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

test("a quiet card waits on its lead, not the owner: it sits in Working, never in Needs you (kuchbhi#1425)", () => {
  const task = { id: "t", lead: { terminal: "t-1" }, cards: [card({ id: "c4" }), card({ id: "c5", gate: { kind: "question", text: "?" } })] };
  const g = columns(task, { terms: { "t-9": live("done") }, prs: {} });
  assert.deepEqual(g.needs.map((c) => c.id), ["c5"]);
  assert.deepEqual(g.working.map((c) => [c.id, c.col, c.why]), [["c4", "lead", "stalled"]]);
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

const sp = (id, tabs) => ({ id, tabs: tabs.map((t) => ({ id: t })) });
const at = (space, tab) => ({ space, tab });
const boardPane = (tab) => ({ pane: "p-b", terminal: null, mod: "task-board", tab });

test("the key opens a Tasks tab in this space when there is none", () => {
  const r = toggleTab({ spaces: [sp("s1", ["a"])], panes: [], focused: at("s1", "a"), from: null, mod: "task-board" });
  assert.deepEqual(r.steps, [["tab.new", { mod: "task-board", name: "Tasks" }]]);
  assert.deepEqual(r.from, at("s1", "a"));
});

test("the key switches to the existing Tasks tab, even in another space", () => {
  const r = toggleTab({ spaces: [sp("s1", ["a"]), sp("s2", ["b"])], panes: [boardPane("b")], focused: at("s1", "a"), from: null, mod: "task-board" });
  assert.deepEqual(r.steps, [["space.select", { id: "s2" }], ["tab.select", { id: "b" }]]);
  assert.deepEqual(r.from, at("s1", "a"));
});

test("on the Tasks tab, the key goes back to the tab you came from", () => {
  const r = toggleTab({ spaces: [sp("s1", ["a", "b"])], panes: [boardPane("b")], focused: at("s1", "b"), from: at("s1", "a"), mod: "task-board" });
  assert.deepEqual(r.steps, [["tab.select", { id: "a" }]]);
});

test("on the Tasks tab with nowhere to go back to, the key does nothing", () => {
  const r = toggleTab({ spaces: [sp("s1", ["b"])], panes: [boardPane("b")], focused: at("s1", "b"), from: at("s1", "gone"), mod: "task-board" });
  assert.deepEqual(r.steps, []);
});

const entry = (content) => JSON.stringify({ type: "assistant", message: { content } });

test("lastActivity shows the newest step: a tool call names the tool and what it is doing", () => {
  const log = [entry([{ type: "text", text: "Reading the reels data." }]), entry([{ type: "tool_use", name: "Bash", input: { command: "ls reels/", description: "List the reels folder" } }])].join("\n");
  assert.equal(lastActivity(log), "Bash: List the reels folder");
});

test("lastActivity falls back to a tool's command or file when it has no description", () => {
  assert.equal(lastActivity(entry([{ type: "tool_use", name: "Read", input: { file_path: "/x/plan.md" } }])), "Read: /x/plan.md");
  assert.equal(lastActivity(entry([{ type: "tool_use", name: "Bash", input: { command: "gh issue view 1246" } }])), "Bash: gh issue view 1246");
});

test("lastActivity prefers words when the newest entry is text", () => {
  const log = [entry([{ type: "tool_use", name: "Bash", input: { command: "x" } }]), entry([{ type: "text", text: "Week one: 12 reels." }])].join("\n");
  assert.equal(lastActivity(log), "Week one: 12 reels.");
  assert.equal(lastActivity(""), null);
});

test("a live lead with no pane gets a tab, once", () => {
  const tasks = [{ id: "a", lead: { terminal: "t1" } }, { id: "b", lead: { terminal: "t2" } }, { id: "c", lead: { terminal: "t3" } }, { id: "d", lead: { terminal: "t4" } }];
  const terms = { t1: { state: "live" }, t2: { state: "live" }, t3: { state: "exited" }, t4: { state: "live" } };
  const panes = [{ terminal: "t2", tab: "x" }];
  assert.deepEqual(leadsToKeep(tasks, terms, panes, new Set(["t4"])), [{ task: "a", terminal: "t1" }]);
});

test("ago says how long a card has been going, in the largest whole unit", () => {
  const now = Date.parse("2026-11-30T15:00:00Z");
  assert.equal(ago("2026-11-30T14:59:30Z", now), "<1m");
  assert.equal(ago("2026-11-30T14:48:00Z", now), "12m");
  assert.equal(ago("2026-11-30T12:30:00Z", now), "2h");
  assert.equal(ago("2026-11-28T15:00:00Z", now), "2d");
  assert.equal(ago(null, now), "");
});

const GATE = "OK to schedule week two? Queue page: /Users/x/reels/out/queue/index.html (7 reels; why: week-one report https://github.com/o/r/issues/1246#issuecomment-72). Please play one reel: /Users/x/reels/out/r14-en.mp4. Reply 'OK'.";

test("gateLinks turns the gate's links and files into named buttons, in order", () => {
  assert.deepEqual(gateLinks(GATE), [
    { label: "index.html", url: "/Users/x/reels/out/queue/index.html" },
    { label: "o/r#1246 comment", url: "https://github.com/o/r/issues/1246#issuecomment-72" },
    { label: "r14-en.mp4", url: "/Users/x/reels/out/r14-en.mp4" },
  ]);
});

test("gateLinks reads markdown links and bare issue refs, once each", () => {
  assert.deepEqual(gateLinks("See [the report](https://x.dev/r) and zakshahq/kuchbhi#12, again https://x.dev/r."), [
    { label: "the report", url: "https://x.dev/r" },
    { label: "zakshahq/kuchbhi#12", url: "https://github.com/zakshahq/kuchbhi/issues/12" },
  ]);
  assert.deepEqual(gateLinks("no links here"), []);
});

test("headline is the gate's first sentence, without its links", () => {
  assert.equal(headline(GATE), "OK to schedule week two?");
  assert.equal(headline("Merge PR https://github.com/o/r/pull/3 now. Then more."), "Merge PR now.");
});

test("newlyWaiting names the gates that opened since the last look; the first look tells nobody", () => {
  const before = { "a/c1": "t1", "a/lead": "t2" };
  assert.deepEqual(newlyWaiting(null, before), []);
  assert.deepEqual(newlyWaiting(before, before), []);
  assert.deepEqual(newlyWaiting(before, { "a/c1": "t1", "a/lead": "t3", "b/c2": "t4" }), ["a/lead", "b/c2"]);
  assert.deepEqual(newlyWaiting(before, {}), []);
});

const item = (title, status, priority, number, repository = "zakshahq/kuchbhi") =>
  ({ status, priority, content: { title, number, repository, url: `https://github.com/${repository}/issues/${number}` } });

test("nextLeads offers P0 cards first, then open epics (in progress first), then urgent Ready cards", () => {
  const items = [
    item("Epic 09: Reels round 1", "Ready", "P1", 9),
    item("Epic 11: Filtering categories", "In progress", "P2", 11),
    item("Epic 15: One source of truth", "Backlog", null, 15),
    item("Epic 01: Launch", "Done", "P1", 1),
    item("Fix login loop", "Ready", "P0", 50),
    item("Polish footer", "Ready", "P2", 51),
    item("Epic 07: Pricing truth", "Needs answer", null, 7),
  ];
  assert.deepEqual(nextLeads(items, []).map((x) => x.number), [50, 11, 9, 7]);
  assert.equal(nextLeads(items, [])[1].line, "Epic 11: Filtering categories (zakshahq/kuchbhi#11)");
});

test("nextLeads leaves out what an open task already names", () => {
  const items = [item("Epic 09: Reels round 1", "Ready", "P1", 9), item("Epic 11: Filtering", "In progress", "P2", 11)];
  assert.deepEqual(nextLeads(items, [{ line: "lead zakshahq/kuchbhi#11 to done" }]).map((x) => x.number), [9]);
  assert.deepEqual(nextLeads(items, [{ line: "reels https://github.com/zakshahq/kuchbhi/issues/9" }]).map((x) => x.number), [11]);
});

test("lastActivity names an MCP tool by its own short name, and reads a url when nothing else says what for", () => {
  assert.equal(lastActivity(entry([{ type: "tool_use", name: "mcp__claude-in-chrome__browser_batch", input: { actions: [] } }])), "browser_batch");
  assert.equal(lastActivity(entry([{ type: "tool_use", name: "mcp__claude-in-chrome__navigate", input: { url: "https://instagram.com/zakshahq" } }])), "navigate: https://instagram.com/zakshahq");
});

test("leadState says what the lead is doing in the owner's words, never a bare 'done'", () => {
  assert.equal(leadState({ state: "live", status: "working" }), "working");
  assert.equal(leadState({ state: "live", status: "done" }), "waiting on its cards");
  assert.equal(leadState({ state: "live", status: "idle" }), "waiting on its cards");
  assert.equal(leadState({ state: "live", status: "blocked" }), "stuck at a prompt: Peek");
  assert.equal(leadState({ state: "live" }), "no status: a prompt may be waiting, Peek");
  assert.equal(leadState(undefined), "not running: Tell resumes it");
});

test("lastAnswer shows the owner's last reply on a card, so a new question reads as new", () => {
  assert.equal(lastAnswer({ decisions: [{ kind: "question", answer: "old" }, { kind: "question", answer: "test flight has 1.6.1 not in distribution" }] }),
    "You answered: test flight has 1.6.1 not in distribution");
  assert.equal(lastAnswer({ decisions: [{ kind: "publish", answer: "approved" }] }), "You approved the last publish");
  assert.equal(lastAnswer({ decisions: [{ kind: "pr", answer: "declined: tests first" }] }), "You declined the last pr: tests first");
  assert.equal(lastAnswer({ decisions: [] }), "");
  assert.equal(lastAnswer({}), "");
});

const MCP_LIST = `Checking MCP server health…

canvas: http://127.0.0.1:8618/mcp (HTTP) - ✔ Connected
aws-mcp: uvx mcp-proxy-for-aws@latest https://aws-mcp.us-east-1.api.aws/mcp --metadata X=y - ! Connected · tools fetch failed — Your session has expired or credentials have changed. Please reauthenticate using 'aws login'.
db: bash scripts/db-mcp.sh - ✗ Failed to connect
vault: bash scripts/vault-mcp.sh - ✔ Connected
`;

test("mcpProblems lists the MCP servers that are not fully up, with what to do", () => {
  assert.deepEqual(mcpProblems(MCP_LIST), [
    { name: "aws-mcp", why: "session expired: run aws login" },
    { name: "db", why: "failed to connect" },
  ]);
  assert.deepEqual(mcpProblems("canvas: x - ✔ Connected\n"), []);
  assert.deepEqual(mcpProblems(""), []);
});

test("gateCommands finds the commands a gate asks for: code spans that read as commands, and text after Run:", () => {
  const c2 = "Submit iOS 1.6.1. Steps: (1) In App Store Connect, add the text of ios/fastlane/review-notes/x.txt. (2) Run: gh workflow run ios-release.yml -R zakshahq/kuchbhi -f submit=true -f build=44 (Mac runner). (3) After approval, check.";
  assert.deepEqual(gateCommands(c2), ["gh workflow run ios-release.yml -R zakshahq/kuchbhi -f submit=true -f build=44"]);
  assert.deepEqual(gateCommands("OK to run `vault kv get -field=key_id secret/bastion/ios/asc`? Or `aws login` first. Not `main`."),
    ["vault kv get -field=key_id secret/bastion/ios/asc", "aws login"]);
  assert.deepEqual(gateCommands("No commands here."), []);
});

// the board's statuses for some cards, and each epic's sub-issues as GitHub returns them
const BOARD = [
  item("Epic 02: Security", "In progress", "P1", 162), item("Epic 10: Legacy DNS", "In progress", "P1", 562),
  item("Epic 22: Forgot password", "In progress", "P1", 1381), item("Epic 15: One source", "Backlog", null, 458),
  item("Rotate secrets", "Ready", "P0", 1199), item("Pilot site", "Blocked", "P1", 600), item("Harden x", "Ready", "P2", 170),
  item("Fix y", "In progress", "P2", 171), item("Refactor z", "Ready", "P2", 459),
];
const sub = (number, state = "OPEN") => ({ number, state, repository: { nameWithOwner: "zakshahq/kuchbhi" } });
const SEARCH = { data: { search: { nodes: [
  { number: 162, title: "Epic 02: Security", subIssues: { nodes: [sub(170), sub(171), sub(1, "CLOSED")] } },
  { number: 562, title: "Epic 10: Legacy DNS", subIssues: { nodes: [sub(600), sub(2, "CLOSED")] } },
  { number: 1381, title: "Epic 22: Forgot password", subIssues: { nodes: [sub(3, "CLOSED"), sub(4, "CLOSED"), sub(5, "CLOSED")] } },
  { number: 458, title: "Epic 15: One source", subIssues: { nodes: [sub(459)] } },
  { number: 9, title: "Not an epic", subIssues: { nodes: [] } },
] } } };

test("epicSubs keys each epic's sub-issues by repo#number", () => {
  const s = epicSubs(SEARCH, "zakshahq/kuchbhi");
  assert.deepEqual(Object.keys(s), ["zakshahq/kuchbhi#162", "zakshahq/kuchbhi#562", "zakshahq/kuchbhi#1381", "zakshahq/kuchbhi#458"]);
  assert.deepEqual(s["zakshahq/kuchbhi#162"], [{ key: "zakshahq/kuchbhi#170", closed: false }, { key: "zakshahq/kuchbhi#171", closed: false }, { key: "zakshahq/kuchbhi#1", closed: true }]);
});

test("with sub-issues known, an epic is offered only when a card in it is Ready or In progress, and says how many", () => {
  const leads = nextLeads(BOARD, [], epicSubs(SEARCH, "zakshahq/kuchbhi"));
  assert.deepEqual(leads.map((x) => x.number), [1199, 162]);
  assert.equal(leads[1].counts, "1 ready · 1 in progress");
});

test("stuckEpics names the open epics with nothing to lead, and why", () => {
  assert.deepEqual(stuckEpics(BOARD, [], epicSubs(SEARCH, "zakshahq/kuchbhi")).map((x) => [x.number, x.why]), [
    [562, "1 card left, Blocked"],
    [1381, "all 3 cards closed"],
    [458, "epic in Backlog · 1 ready"],
  ]);
  assert.deepEqual(stuckEpics(BOARD, [{ line: "zakshahq/kuchbhi#562" }], epicSubs(SEARCH, "zakshahq/kuchbhi")).map((x) => x.number), [1381, 458]);
});

test("nextLeads puts epics before P1 cards, so a long list of cards cannot push an epic out", () => {
  const items = [...Array.from({ length: 12 }, (_, k) => item(`Card ${k}`, "Ready", "P1", 100 + k)), item("Epic 02: Security", "Needs answer", "P1", 2)];
  assert.equal(nextLeads(items, [])[0].number, 2);
  assert.equal(nextLeads(items, []).length, 10);
});

test("a merged PR does not finish a card whose session is still working on more", () => {
  assert.equal(column(card({ pr: "https://x/pull/1" }), { term: live("working"), pr: "MERGED" }), "working");
  assert.equal(column(card({ pr: "https://x/pull/1" }), { term: live("done"), pr: "MERGED" }), "done");
  assert.equal(column(card({ pr: "https://x/pull/1" }), { term: null, pr: "MERGED" }), "done");
});

test("fullText keeps a message's lines and words, drops link targets and markdown marks, and caps the length", () => {
  assert.equal(fullText("**#1414 is merged** (`11cfd8f6`).\n\n- c1 starts [the release](https://x/y) now."), "#1414 is merged (11cfd8f6).\n- c1 starts the release now.");
  assert.equal(fullText("x".repeat(900)).length, 600);
  assert.equal(fullText(null), "");
});

test("keyAction maps keys to board actions, vim keys and arrows alike", () => {
  for (const [k, a] of [["j", "down"], ["down", "down"], ["k", "up"], ["up", "up"], ["h", "left"], ["left", "left"], ["l", "right"], ["right", "right"],
    ["]", "next-task"], ["[", "prev-task"], ["enter", "peek"], ["p", "peek"], ["a", "approve"], ["d", "decline"], ["r", "reply"], ["s", "status"],
    ["o", "open"], ["n", "new"], ["shift-n", "next-lead"], ["0", "lead"], ["f", "fold"], ["shift-r", "recheck"], ["shift-/", "help"], ["?", "help"], ["escape", "escape"]])
    assert.equal(keyAction(k), a, k);
  assert.equal(keyAction("x"), null);
  assert.equal(keyAction("cmd-k"), null);
});

// columns hold [2, 0, 1, 0, 3] cards; the lead strip sits above them as col -1
const COUNTS = [2, 0, 1, 0, 3];
test("moveSel walks a column with j/k and stops at its ends; k from the top goes to the lead", () => {
  assert.deepEqual(moveSel(COUNTS, { col: 0, row: 0 }, "down"), { col: 0, row: 1 });
  assert.deepEqual(moveSel(COUNTS, { col: 0, row: 1 }, "down"), { col: 0, row: 1 });
  assert.deepEqual(moveSel(COUNTS, { col: 0, row: 0 }, "up"), { col: -1, row: 0 });
  assert.deepEqual(moveSel(COUNTS, { col: -1, row: 0 }, "down"), { col: 0, row: 0 });
});

test("moveSel h/l skips empty columns and keeps the row when it can", () => {
  assert.deepEqual(moveSel(COUNTS, { col: 0, row: 1 }, "right"), { col: 2, row: 0 });
  assert.deepEqual(moveSel(COUNTS, { col: 2, row: 0 }, "right"), { col: 4, row: 0 });
  assert.deepEqual(moveSel(COUNTS, { col: 4, row: 2 }, "right"), { col: 4, row: 2 });
  assert.deepEqual(moveSel(COUNTS, { col: 4, row: 2 }, "left"), { col: 2, row: 0 });
});

test("moveSel starts on the first card that needs you, else the first card, else the lead", () => {
  assert.deepEqual(moveSel(COUNTS, null, "down"), { col: 2, row: 0 });
  assert.deepEqual(moveSel([1, 0, 0, 0, 0], null, "down"), { col: 0, row: 0 });
  assert.deepEqual(moveSel([0, 0, 0, 0, 0], null, "down"), { col: -1, row: 0 });
  assert.deepEqual(moveSel(COUNTS, { col: 0, row: 5 }, "down"), { col: 0, row: 1 });
});

test("a session stuck at a prompt shows Needs you even when its PR merged", () => {
  assert.equal(column(card({ pr: "https://x/pull/1" }), { term: live("blocked"), pr: "MERGED" }), "needs");
});

test("findSel finds the selected card by id wherever it moved, and nothing when it is gone", () => {
  const ids = [["c1"], [], ["lead", "c2"], [], []];
  assert.deepEqual(findSel(ids, "c2"), { col: 2, row: 1 });
  assert.deepEqual(findSel(ids, "lead"), { col: 2, row: 0 });
  assert.equal(findSel(ids, "c9"), null);
  assert.equal(findSel(ids, null), null);
});

test("keyMark splits a button label around the letter its key types, or adds the key when the label lacks it", () => {
  assert.deepEqual(keyMark("Approve", "a"), ["", "A", "pprove", ""]);
  assert.deepEqual(keyMark("Peek", "p"), ["", "P", "eek", ""]);
  assert.deepEqual(keyMark("Decline", "d"), ["", "D", "ecline", ""]);
  assert.deepEqual(keyMark("Tell", "r"), ["Tell", "", "", "r"]);
  assert.deepEqual(keyMark("Status", null), ["Status", "", "", ""]);
});

test("fullText turns a markdown table into one line per row, cells joined by ·, with no divider row", () => {
  assert.equal(fullText("Finish line:\n\n| Part | State |\n|---|---|\n| 1. Linux release | In progress |\n| 2. iOS | Done |"),
    "Finish line:\nPart · State\n1. Linux release · In progress\n2. iOS · Done");
});

test("closedTasks lists archived tasks newest first, by their last decision", () => {
  const a = { id: "a", line: "A", state: "closed", lead: { decisions: [{ at: "2026-11-30T10:00:00Z" }] }, cards: [] };
  const b = { id: "b", line: "B", state: "closed", lead: { decisions: [{ at: "2026-11-30T15:52:58Z" }] }, cards: [{ decisions: [{ at: "2026-11-30T16:00:00Z" }] }] };
  const c = { id: "c", line: "C", state: "open", lead: { decisions: [] }, cards: [] };
  assert.deepEqual(closedTasks([a, b, c]).map((t) => [t.id, t.closedAt]), [["b", "2026-11-30T16:00:00Z"], ["a", "2026-11-30T10:00:00Z"]]);
  assert.deepEqual(closedTasks(null), []);
});

test("decisionLines says what the owner decided on a card, oldest first", () => {
  assert.deepEqual(decisionLines({ decisions: [
    { kind: "question", text: "Trim the line or slow the clip?", answer: "Trim the line" },
    { kind: "publish", text: "Week two queue. OK?", answer: "approved: swap 3 and 4" },
    { kind: "pr", text: "x", answer: "declined" },
  ] }), ["Q: Trim the line or slow the clip? → Trim the line", "publish: approved, swap 3 and 4", "pr: declined"]);
  assert.deepEqual(decisionLines({}), []);
});

test("closedTasks uses the close time task.sh records, keeps stopped tasks, and handles a task with no decisions", () => {
  const a = { id: "a", line: "A", state: "closed", closed: "2026-11-30T15:53:00Z", lead: { decisions: [{ at: "2026-11-30T15:52:58Z" }] }, cards: [] };
  const s = { id: "s", line: "S", state: "stopped", lead: { decisions: [] }, cards: [], created: "2026-11-30T17:00:00Z" };
  const n = { id: "n", line: "N", state: "closed", lead: {}, cards: [] };
  assert.deepEqual(closedTasks([a, s, n]).map((t) => [t.id, t.closedAt]), [["s", "2026-11-30T17:00:00Z"], ["a", "2026-11-30T15:53:00Z"], ["n", ""]]);
});

// Ready to land (kuchbhi#1429): owner-only landing asks, from `work ask open --kind <landing kind>`
const H = "a".repeat(40), H2 = "b".repeat(40);
const ask = (o = {}) => ({ id: "a-1", title: "Land the hook fix", why_you: "It changes a hook.", ts: "2026-12-01T08:00:00Z", state: "waiting", after_landing: [],
  prs: [{ id: "a-1", repo: "o/r", pr: 7, head: H, key: null, progress: null, reason: null }], ...o });
const view = (o = {}) => ({ state: "OPEN", headRefOid: H, statusCheckRollup: [{ conclusion: "SUCCESS" }], ...o });

test("checks pass the way the landing hook judges them: success, skipped or neutral, or no checks at all", () => {
  assert.equal(checksPass([]), true);
  assert.equal(checksPass([{ conclusion: "SUCCESS" }, { conclusion: "SKIPPED" }, { state: "NEUTRAL" }, { state: "success" }]), true);
  assert.equal(checksPass([{ conclusion: "SUCCESS" }, { conclusion: null, status: "IN_PROGRESS" }]), false, "a running check is not a pass");
  assert.equal(checksPass([{ conclusion: "FAILURE" }]), false);
  assert.equal(checksPass(undefined), false, "an unread check list is not a pass");
});

test("a waiting ask whose PR is open at the asked head with green checks can be landed", () => {
  const v = landView(ask(), { "o/r#7": view() });
  assert.equal(v.landable, true);
  assert.deepEqual(v.prs.map((p) => [p.ref, p.status, p.url]), [["o/r#7", "ready", "https://github.com/o/r/pull/7"]]);
});

test("a PR that is closed, red, still running or not read yet blocks Land and says why", () => {
  for (const [vw, status, why] of [
    [view({ state: "CLOSED" }), "closed", /closed/],
    [view({ statusCheckRollup: [{ conclusion: "FAILURE" }] }), "red", /checks/],
    [view({ statusCheckRollup: [{ conclusion: null, status: "QUEUED" }] }), "running", /running/],
    [undefined, "reading", /reading/],
  ]) {
    const v = landView(ask(), { "o/r#7": vw });
    assert.equal(v.landable, false, status); assert.equal(v.prs[0].status, status); assert.match(v.prs[0].why, why);
  }
});

test("new commits since the ask block Land: the ask records the head it approved, so the lead has to ask again", () => {
  const v = landView(ask(), { "o/r#7": view({ headRefOid: H2 }) });
  assert.equal(v.landable, false); assert.equal(v.prs[0].status, "moved"); assert.match(v.prs[0].why, /ask again/);
});

test("a pending status check reads as running, not red", () => {
  const v = landView(ask(), { "o/r#7": view({ statusCheckRollup: [{ state: "PENDING" }] }) });
  assert.equal(v.prs[0].status, "running");
});

test("an ask the lead answered for the owner cannot land: the hook needs the owner's answer", () => {
  const a = ask({ state: "approved", prs: [{ id: "a-1", repo: "o/r", pr: 7, head: H, key: "a", by: "lead", progress: null }] });
  const v = landView(a, { "o/r#7": view() });
  assert.equal(v.landable, false); assert.equal(v.prs[0].status, "not-yours"); assert.match(v.prs[0].why, /owner/);
});


test("in a batch, landed and held PRs are skipped, a failed one can be tried again, and the steps keep the batch's order", () => {
  const a = ask({ state: "approved", prs: [
    { id: "a-1", repo: "o/r", pr: 7, head: H, key: "a", progress: "landed" },
    { id: "a-2", repo: "o/r", pr: 8, head: H, key: "b", progress: null },
    { id: "a-3", repo: "o/r", pr: 9, head: H, key: "a", progress: "failed", reason: "checks were red" },
    { id: "a-4", repo: "x/y", pr: 3, head: H, key: "a", progress: null }] });
  const v = landView(a, { "o/r#7": view({ state: "MERGED" }), "o/r#8": view(), "o/r#9": view(), "x/y#3": view() });
  assert.deepEqual(v.prs.map((p) => p.status), ["landed", "held", "failed", "ready"]);
  assert.equal(v.landable, true);
  assert.deepEqual(landSteps(a, { "o/r#7": view({ state: "MERGED" }) }).map((s) => `${s.repo}#${s.pr}`), ["o/r#9", "x/y#3"]);
});

test("a PR GitHub shows merged counts as landed even before the ask records it", () => {
  const v = landView(ask(), { "o/r#7": view({ state: "MERGED" }) });
  assert.equal(v.prs[0].status, "landed"); assert.equal(v.landable, false);
  assert.deepEqual(landSteps(ask(), { "o/r#7": view({ state: "MERGED" }) }), []);
});

test("an ask whose PRs have all landed or been held is settled, so the board stops showing it", () => {
  assert.equal(landView(ask(), { "o/r#7": view({ state: "MERGED" }) }).settled, true);
  assert.equal(landView(ask(), { "o/r#7": view() }).settled, false);
});

test("the board asks the landing hook itself, with the exact command it will run", () => {
  const input = JSON.parse(hookInput("o/r", 7, H, "/Users/x"));
  assert.equal(input.tool_name, "Bash"); assert.equal(input.cwd, "/Users/x");
  assert.equal(input.tool_input.command, `gh pr merge 7 --squash --match-head-commit ${H} -R o/r --delete-branch`);
  assert.deepEqual(hookVerdict(JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow", permissionDecisionReason: "ok" } })), { ok: true, why: "ok" });
  assert.deepEqual(hookVerdict(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "merge-green: refused: checks are red" } })), { ok: false, why: "refused: checks are red" });
  assert.equal(hookVerdict("").ok, false, "no verdict is no landing");
  assert.equal(hookVerdict("not json").ok, false);
});

test("shift-L lands the top ready card", () => {
  assert.equal(keyAction("shift-l"), "land");
});

// Land, shared by the desk board and the phone page (kuchbhi#1435): a fake exec stands in for work, gh and the hook
const fakeExec = ({ verdict = "allow", mergeCode = 0, after = "OPEN", answerCode = 0, head = H } = {}) => {
  const calls = [], tried = new Set();
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "work" && args[1] === "answer") return { code: answerCode, stdout: "", stderr: answerCode ? "no such ask" : "" };
    if (cmd === "work") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "sh") return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: verdict, permissionDecisionReason: "merge-green: checks are red" } }), stderr: "" };
    if (args[1] === "view") return { code: 0, stdout: JSON.stringify({ headRefOid: head, state: tried.has(args[2]) ? after : "OPEN" }), stderr: "" };
    if (args[1] === "merge") { tried.add(args[2]); return { code: mergeCode, stdout: "", stderr: mergeCode ? "GitHub said no" : "" }; }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { calls, exec };
};
const two = () => ask({ after_landing: ["roll stage"], prs: [{ id: "a-1", repo: "o/r", pr: 7, head: H, key: null }, { id: "a-2", repo: "x/y", pr: 3, head: H, key: null }] });
const ready2 = { "o/r#7": view(), "x/y#3": view() };
const opts = (f) => ({ exec: f.exec, hook: "/h.sh", cwd: "/home", say: () => {} });

test("Land on a waiting ask records the owner's answer, then asks the hook and lands each PR in order", async () => {
  const f = fakeExec();
  const out = await land(two(), ready2, opts(f));
  assert.match(f.calls[0], /^work ask answer a-1 --key a --by owner --via screen --note /);
  const steps = f.calls.slice(1).map((c) => c.split(" ").slice(0, 3).join(" "));
  assert.deepEqual(steps, ["gh pr view", "sh -c printf", "gh pr merge", "work ask progress", "gh pr view", "sh -c printf", "gh pr merge", "work ask progress"]);
  assert.ok(f.calls.includes(`gh pr merge 7 --squash --match-head-commit ${H} -R o/r --delete-branch`));
  assert.ok(f.calls.includes("work ask progress a-1 --pr x/y#3 --state landed"));
  assert.deepEqual(out, { ok: true, msg: "landed. Next: roll stage" });
});

test("a hook refusal records the failure with its reason and stops the chain before gh lands anything", async () => {
  const f = fakeExec({ verdict: "deny" });
  const out = await land(two(), ready2, opts(f));
  assert.ok(!f.calls.some((c) => c.startsWith("gh pr merge")));
  assert.ok(f.calls.includes("work ask progress a-1 --pr o/r#7 --state failed --reason checks are red"));
  assert.ok(!f.calls.some((c) => c.includes("x/y")), "the second PR is not touched");
  assert.deepEqual(out, { ok: false, msg: "o/r#7 not landed: checks are red" });
});

test("when the owner's answer does not record, no PR is touched", async () => {
  const f = fakeExec({ answerCode: 1 });
  const out = await land(two(), ready2, opts(f));
  assert.equal(f.calls.length, 1); assert.deepEqual(out, { ok: false, msg: "not landed: no such ask" });
});

test("an approved ask skips the answer, and a failed gh call on a PR GitHub shows landed counts as landed", async () => {
  const f = fakeExec({ mergeCode: 1, after: "MERGED" });
  const out = await land(ask({ state: "approved" }), { "o/r#7": view() }, opts(f));
  assert.ok(!f.calls.some((c) => c.startsWith("work ask answer")));
  assert.ok(f.calls.includes("work ask progress a-1 --pr o/r#7 --state landed"));
  assert.equal(out.ok, true);
});

test("a PR whose head moved since the ask is refused before the hook runs, so nothing lands at a head the owner never saw", async () => {
  const f = fakeExec({ head: H2 });
  const out = await land(ask({ state: "approved" }), { "o/r#7": view() }, opts(f));
  assert.ok(!f.calls.some((c) => c.startsWith("sh ") || c.startsWith("gh pr merge")));
  assert.ok(f.calls.includes("work ask progress a-1 --pr o/r#7 --state failed --reason new commits since the ask; the lead has to ask again"));
  assert.equal(out.ok, false);
});

// Next lead overview (kuchbhi#1444): what an epic holds, before the owner starts it
const bi = (number, title, status, priority = "P2", note) => ({ status, priority, note, content: { number, title, repository: "z/k", url: `https://github.com/z/k/issues/${number}` } });
const OV_ITEMS = [bi(1419, "Epic 24: Secrets and prod access", "Ready", "P1"),
  bi(1199, "Rotate secrets in git history", "Ready", "P0"), bi(1166, "Grafana scrape bearer", "Ready"),
  bi(295, "Rotate the tofu password", "In progress", "P3"), bi(923, "Finish the n8n secret cleanup", "Needs answer"),
  bi(652, "Prod access over Tailscale", "Backlog", "P1"), bi(561, "Trial features disabled", "Blocked", "P4", "Needs the entitlement model from #348."),
  bi(1500, "A plain P0 card", "Ready", "P0")];
const OV_SUBS = { "z/k#1419": ["1199", "1166", "295", "923", "652", "561", "700", "701"].map((n) => ({ key: `z/k#${n}`, closed: n === "700" })) };

test("the overview groups an epic's open cards by board status, keeps Needs answer cards for Waiting on you, and counts closed ones as done", () => {
  const o = leadOverview("z/k#1419", OV_ITEMS, OV_SUBS);
  assert.deepEqual([o.number, o.title, o.status, o.priority, o.epic, o.line], [1419, "Epic 24: Secrets and prod access", "Ready", "P1", true, "Epic 24: Secrets and prod access (z/k#1419)"]);
  assert.deepEqual(o.groups.map((g) => [g.status, g.cards.map((c) => c.number)]),
    [["Ready", [1199, 1166]], ["In progress", [295]], ["Blocked", [561]], ["Backlog", [652]], ["Not on the board", [701]]]);
  assert.equal(o.groups[0].cards[0].priority, "P0");
  assert.equal(o.groups[2].cards[0].note, "Needs the entitlement model from #348.", "a blocked card carries its note");
  assert.equal(o.groups[0].cards[0].note, undefined, "other cards do not");
  assert.deepEqual(o.waiting.map((w) => [w.number, w.title]), [[923, "Finish the n8n secret cleanup"]]);
  assert.equal(o.done, 1); assert.equal(o.count, 8); assert.equal(o.nothing, null); assert.equal(o.partial, null);
});

test("open asks for the epic or its cards join Waiting on you once each; answered asks and free-text notes never do", () => {
  const asks = [{ card: "z/k#1199", title: "Which token first?", open: true }, { card: "z/k#923", title: "Reset the bot token?", open: true },
    { card: "z/k#1166", title: "Old question", text: "yes" }, { card: null, epic: "z/k#1419", title: "Split the epic?", open: true }];
  const o = leadOverview("z/k#1419", OV_ITEMS, OV_SUBS, { asks });
  assert.deepEqual(o.waiting.map((w) => [w.number, w.title]), [[923, "Finish the n8n secret cleanup"], [1199, "Which token first?"], [1419, "Split the epic?"]]);
});

test("an epic with nothing Ready or In progress says so; when the card list did not load, it says that instead of showing an empty epic", () => {
  const items = OV_ITEMS.map((i) => (i.status === "Ready" && i.content.number !== 1419) || i.status === "In progress" ? { ...i, status: "Backlog" } : i);
  assert.equal(leadOverview("z/k#1419", items, OV_SUBS).nothing, "only blocked, backlog or waiting cards left");
  const closed = { "z/k#1419": [{ key: "z/k#1", closed: true }, { key: "z/k#2", closed: true }] };
  assert.equal(leadOverview("z/k#1419", OV_ITEMS, closed).nothing, "all 2 cards closed");
  const o = leadOverview("z/k#1419", OV_ITEMS, null);
  assert.equal(o.partial, "The card list did not load"); assert.deepEqual(o.groups, []); assert.equal(o.nothing, null, "unknown is not nothing");
});

test("a plain card is not an epic: no groups, and it is never nothing to lead", () => {
  const o = leadOverview("z/k#1500", OV_ITEMS, OV_SUBS);
  assert.deepEqual([o.epic, o.groups, o.nothing, o.partial, o.line], [false, [], null, null, "A plain P0 card (z/k#1500)"]);
});

test("the goal is the body's first paragraph that is not the finish line, cut at 300 characters; the finish line is copied as written", () => {
  const body = "Rotations that need the owner\n(Vault writes, Cloudflare, tofu).\n\nEnds when every card below is closed: #1199, #295.\n\n## Notes\nmore";
  assert.deepEqual(bodyParts(body), { goal: "Rotations that need the owner (Vault writes, Cloudflare, tofu).", finish: "Ends when every card below is closed: #1199, #295." });
  assert.deepEqual(bodyParts("**Done when** the gate is on in prod.\n\nWhy: users asked."), { goal: "Why: users asked.", finish: "**Done when** the gate is on in prod." });
  assert.deepEqual(bodyParts("## Acceptance criteria\n- one"), { goal: "- one", finish: null }, "a heading is not the goal");
  assert.equal(bodyParts("x".repeat(400)).goal.length, 300);
  assert.deepEqual(bodyParts(""), { goal: null, finish: null });
  assert.deepEqual(bodyParts(null), { goal: null, finish: null });
});

test("a parked epic stays until a task names it or the board shows it Done", () => {
  const parked = { key: "z/k#1419", title: "Epic 24: Secrets and prod access" };
  assert.deepEqual(parkedLive(parked, [], OV_ITEMS), parked);
  assert.equal(parkedLive(parked, [{ line: "Epic 24 (z/k#1419). Start with #1199" }], OV_ITEMS), null);
  assert.equal(parkedLive(parked, [], OV_ITEMS.map((i) => (i.content.number === 1419 ? { ...i, status: "Done" } : i))), null);
  assert.deepEqual(parkedLive(parked, [], null), parked, "no board read yet keeps it");
  assert.equal(parkedLive(null, [], OV_ITEMS), null);
});

test("a card the board shows Done counts as closed even while GitHub still has it open", () => {
  const items = [...OV_ITEMS, bi(702, "Shipped, issue left open", "Done")];
  const subs = { "z/k#1419": [...OV_SUBS["z/k#1419"], { key: "z/k#702", closed: false }] };
  const o = leadOverview("z/k#1419", items, subs);
  assert.ok(!o.groups.some((g) => g.status === "Done")); assert.equal(o.done, 2); assert.equal(o.count, 9);
});

test("a card with an open ask shows once, under Waiting on you, and still counts as work to lead", () => {
  const asks = [{ card: "z/k#1199", title: "Which token first?", open: true }, { card: "z/k#1166", title: "Bearer or key?", open: true }];
  const o = leadOverview("z/k#1419", OV_ITEMS, OV_SUBS, { asks });
  assert.ok(!o.groups.flatMap((g) => g.cards).some((c) => [1199, 1166].includes(c.number)));
  assert.deepEqual(o.groups.map((g) => g.status), ["In progress", "Blocked", "Backlog", "Not on the board"]);
  const items = OV_ITEMS.map((i) => (i.status === "In progress" ? { ...i, status: "Backlog" } : i));
  assert.equal(leadOverview("z/k#1419", items, OV_SUBS, { asks }).nothing, null, "Ready cards with a question are still work");
});

test("a parked issue is not mistaken for a longer number that starts the same way", () => {
  const parked = { key: "z/k#144", title: "Epic 9" };
  assert.deepEqual(parkedLive(parked, [{ line: "Next overview (z/k#1444)" }], []), parked);
  assert.equal(parkedLive(parked, [{ line: "Epic 9 (z/k#144). go" }], []), null);
});

// Needs you says what kind of ask each card is (kuchbhi#1451)
test("a Needs-you card says what kind of ask it is: land, command, question or approve", () => {
  assert.equal(askKind({ col: "needs", gate: { kind: "pr" } }), "land");
  assert.equal(askKind({ col: "needs", gate: { kind: "hooks" } }), "land");
  assert.equal(askKind({ col: "needs", gate: { kind: "question" } }), "question");
  assert.equal(askKind({ col: "needs", gate: { kind: "finish" } }), "approve");
  assert.equal(askKind({ col: "needs", gate: { kind: "publish" } }), "approve");
  assert.equal(askKind({ col: "working" }), null, "a card that does not need the owner has no kind");
});

test("a card whose session waits at a permission prompt is a command ask", () => {
  const task = { lead: {}, cards: [{ id: "c1", title: "x", state: "started", terminal: "t1", session: "s" }] };
  const [c] = columns(task, { terms: { t1: { state: "live", status: "blocked" } } }).needs;
  assert.equal(askKind(c), "command");
});

test("a landing ask shows in Needs you of the task whose line names its epic, not of a longer number", () => {
  const asks = [{ id: "a", epic: "z/k#144" }, { id: "b", epic: "z/k#1444" }, { id: "c", epic: null }];
  assert.deepEqual(landFor("Next overview (z/k#1444)", asks).map((a) => a.id), ["b"]);
  assert.deepEqual(landFor("Epic 9 z/k#144", asks).map((a) => a.id), ["a"]);
  assert.deepEqual(landFor("Device apps", asks), []);
});

test("a landing ask's view keeps its epic", () => {
  assert.equal(landView(ask({ epic: "o/r#3" }), {}).epic, "o/r#3");
  assert.equal(landView(ask(), {}).epic, null);
});

// Ask (kuchbhi#1452): the new-task box answers before it leads
test("an ask's answer is its own kind of Needs-you card, titled by what the owner typed", () => {
  const task = { line: "is 317,515 queries or domains?", kind: "ask", lead: { gate: { kind: "answer", text: "Queries. Recommend: close.", at: "2026-12-03T10:00:00Z#1" } }, cards: [] };
  const [c] = columns(task).needs;
  assert.equal(askKind(c), "answer"); assert.equal(c.title, task.line); assert.equal(KIND_LABEL.answer, "💬 Answer");
  assert.equal(columns({ ...task, kind: undefined }).needs[0].title, "Lead", "a lead's gate keeps its title");
});

test("an answer splits into the answer, one recommendation and the details", () => {
  assert.deepEqual(answerParts("Total queries over 30 days.\nRecommend: attach to Epic 21's lead (#1388).\nDetails:\nSELECT 1\nfile.tsx:88"),
    { answer: "Total queries over 30 days.", recommend: "attach to Epic 21's lead (#1388).", details: "SELECT 1\nfile.tsx:88" });
  assert.deepEqual(answerParts("Open the panel and click Details: it lists them.\n**Recommend:** close this.\n**Details:**\nSELECT 1"),
    { answer: "Open the panel and click Details: it lists them.", recommend: "close this.", details: "SELECT 1" }, "only a line that starts with the word splits");
  assert.deepEqual(answerParts("Just an answer."), { answer: "Just an answer.", recommend: null, details: "" });
});

test("an ask whose answer waits a day with no follow-up is due to close; a lead or a pending follow-up never is", () => {
  const at = "2026-12-03T10:00:00Z#4", t = Date.parse("2026-12-04T10:00:01Z");
  const ask = (gate) => ({ kind: "ask", lead: { gate } });
  assert.equal(askExpired(ask({ kind: "answer", at }), t), true);
  assert.equal(askExpired(ask({ kind: "answer", at }), Date.parse("2026-12-04T09:59:00Z")), false);
  assert.equal(askExpired(ask(null), t), false);
  assert.equal(askExpired({ lead: { gate: { kind: "answer", at } } }, t), false);
  assert.equal(askExpired(ask({ kind: "answer", at }), t, { state: "live", status: "working" }), false, "a session still working on a follow-up is left alone");
});

test("clicking the board brings back the last selected card, or the lead when that card is gone", () => {
  const ids = [["c1"], ["c2", "c3"], [], [], []];
  assert.equal(clickSel("c3", ids), "c3");
  assert.equal(clickSel("@lead", ids), "@lead");
  assert.equal(clickSel("c9", ids), "@lead", "a card that left the board");
  assert.equal(clickSel(null, ids), "@lead", "nothing selected before");
});

test("after a restart the board rebuilds a task from its file alone: no terminals, PR states from gh", () => {
  const task = { id: "t", line: "x", lead: { terminal: "t-1", session: "s0", gate: null }, cards: [
    { id: "c1", state: "started", terminal: "t-2", session: "s1" },
    { id: "c2", state: "started", terminal: "t-3", session: "s2", pr: "pr/2" },
    { id: "c3", state: "started", terminal: "t-4", session: "s3", pr: "pr/3" },
    { id: "c4", state: "queued" },
    { id: "c5", state: "done", terminal: "t-5", session: "s5" },
    { id: "c6", state: "started", terminal: "t-6", session: "s6", gate: { kind: "question", text: "q?", at: "a" } }] };
  const g = columns(task, { terms: {}, prs: { "pr/2": { state: "OPEN", checks: "running", done: 1, total: 3 }, "pr/3": "MERGED" } });
  const at = Object.fromEntries(Object.entries(g).flatMap(([k, v]) => v.map((c) => [c.id, `${k}/${c.col}`])));
  assert.deepEqual(at, { c1: "working/lead", c2: "working/ci", c3: "done/done", c4: "queued/queued", c5: "done/done", c6: "needs/needs" });
});

test("only a landing ask that matches no open task stays outside a task's Needs you", () => {
  const asks = [{ id: "a1", epic: "zakshahq/kuchbhi#11" }, { id: "a2", epic: "zakshahq/kuchbhi#18" }, { id: "a3", epic: "zakshahq/kuchbhi#99" }];
  const tasks = [{ line: "Epic 11: Filtering (zakshahq/kuchbhi#11)" }, { line: "Epic 18: Main green (zakshahq/kuchbhi#18)" }];
  assert.deepEqual(orphanLands(tasks, asks).map((a) => a.id), ["a3"]);
  assert.deepEqual(orphanLands([], asks).map((a) => a.id), ["a1", "a2", "a3"]);
});

// kuchbhi#1469: a question gate holds 1 to 4 questions, each answered on its own
const QG = { kind: "question", text: "Tooling is down.", at: "a#1", questions: [
  { q: "Password?", why: "vault MCP down", options: [{ label: "Vault CLI", recommended: true }, { label: "Wait" }], pick: "Vault CLI" },
  { q: "Goodbye rows?", options: [{ label: "SSH SELECT", recommended: true }, { label: "Reconnect db MCP" }], pick: null }] };

test("questionsLeft counts a gate's unanswered questions, and is null for a gate without questions", () => {
  assert.deepEqual(questionsLeft(QG), { left: 1, total: 2, next: 1 });
  assert.equal(questionsLeft({ kind: "question", text: "q?" }), null);
  assert.equal(questionsLeft(null), null);
});

test("answerArgs answers one question by number, else the whole gate", () => {
  assert.deepEqual(answerArgs("t", "c1", QG, "SSH SELECT", 1), ["answer", "t", "c1", "--q", "2", "--at", "a#1", "SSH SELECT"], "--at: a stale tap never answers a newer gate");
  assert.deepEqual(answerArgs("t", "c1", QG, "ask Vasu first"), ["answer", "t", "c1", "--q", "2", "--at", "a#1", "ask Vasu first"], "typed text answers the first open question");
  assert.deepEqual(answerArgs("t", "c1", { kind: "question", text: "q?" }, "yes"), ["answer", "t", "c1", "yes"]);
});

// kuchbhi#1474: no In review column; nothing waits unseen. Working only while something runs; a card waiting on the lead
// wakes it and comes to the owner after 30 minutes; a PR only the owner may land comes to the owner at once.
const OPEN = (o = {}) => ({ state: "OPEN", head: H, checks: "green", done: 2, total: 2, who: "lead", ...o });
const prCard = (o = {}) => card({ pr: "https://github.com/o/r/pull/7", ...o });

test("the board has four columns: Queued, Working, Needs you, Done", () => {
  assert.deepEqual(COLUMNS.map(([, l]) => l), ["Queued", "Working", "Needs you", "Done"]);
});

test("checks read from statusCheckRollup: none is green, any still going is running, any failure is failed, anything else unknown", () => {
  assert.deepEqual(checksState([]), { checks: "green", done: 0, total: 0 });
  assert.deepEqual(checksState([{ conclusion: "SUCCESS" }, { conclusion: "SKIPPED" }]), { checks: "green", done: 2, total: 2 });
  assert.deepEqual(checksState([{ conclusion: "SUCCESS" }, { conclusion: "", status: "IN_PROGRESS" }, { state: "PENDING" }]), { checks: "running", done: 1, total: 3 });
  assert.deepEqual(checksState([{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }]), { checks: "failed", done: 2, total: 2 });
  assert.equal(checksState([{ conclusion: "TIMED_OUT" }]).checks, "failed");
  assert.equal(checksState([{ conclusion: "STALE" }]).checks, "unknown");
  assert.equal(checksState(undefined).checks, "unknown", "an unread check list");
});

test("who may land a green PR is what the landing hook answers: only the owner, the lead, or not known yet", () => {
  const deny = (why) => JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: `merge-green: ${why}` } });
  assert.equal(landWho(hookVerdict(deny("refused: PR #7 touches protected or customer-facing files; only the owner lands it. Put a merge ask on the screen"))), "owner");
  assert.equal(landWho(hookVerdict(deny(`refused: no merge-ok record for PR #7 at ${H}.`))), "lead");
  assert.equal(landWho(hookVerdict(deny("refused: not every check on x has passed"))), "lead");
  assert.equal(landWho(hookVerdict(JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow", permissionDecisionReason: "ok" } }))), "lead");
  assert.equal(landWho(hookVerdict(deny("could not read PR #7 of o/r from GitHub; retry the same command"))), null, "a hook that could not read GitHub decides nothing");
  assert.equal(landWho(hookVerdict("")), null);
});

test("each row of the table: where a card sits and why", () => {
  const at = (c, o) => { const t = { id: "t", lead: {}, cards: [{ ...c, id: "c1" }] }, g = columns(t, o);
    const [k, [x]] = Object.entries(g).find(([, v]) => v.length); return [k, x.col, x.why ?? null]; };
  const pr = prCard().pr, idle = { "t-9": live("idle") };
  assert.deepEqual(at(prCard(), { terms: { "t-9": live("working") }, prs: { [pr]: OPEN({ checks: "running" }) } }), ["working", "working", null], "a working session");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN({ checks: "running", done: 4, total: 6 }) } }), ["working", "ci", "ci"], "checks running");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN({ checks: "failed" }) } }), ["working", "lead", "failed"], "checks failed");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN() } }), ["working", "lead", "green"], "green, the lead may land it");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN({ who: "owner" }) } }), ["needs", "land", "owner"], "green, only the owner may land it");
  assert.deepEqual(at(card(), { terms: idle }), ["working", "lead", "stalled"], "idle with nothing to show");
  assert.deepEqual(at(card({ gate: { kind: "publish", text: "x", at: "a" } }), { terms: idle }), ["needs", "needs", null], "a gate");
  assert.deepEqual(at(card(), { terms: { "t-9": live("blocked") } }), ["needs", "needs", null], "a prompt in the terminal");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN({ checks: "unknown" }) } }), ["working", "lead", "unknown"], "an unknown check state still has a clock");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: OPEN({ who: undefined }) } }), ["working", "lead", "unknown"], "green, and the hook has not answered yet");
  assert.deepEqual(at(prCard(), { terms: idle, prs: { [pr]: "OPEN" } }), ["working", "lead", "unknown"], "a PR state with no checks read");
});

test("after 30 minutes waiting on the lead the card is Stuck in Needs you; a clock for another wait does not count", () => {
  const now = Date.parse("2026-12-04T10:30:00Z"), t = { id: "t", lead: {}, cards: [card({ id: "c1" })] };
  const g = (since, why = "stalled") => columns(t, { terms: { "t-9": live("idle") }, waits: { "t/c1": { why, since, told: since } }, now });
  assert.equal(g("2026-12-04T10:01:00Z").working[0].col, "lead");
  assert.equal(g("2026-12-04T10:00:00Z").needs[0].col, "stuck");
  assert.equal(g("2026-12-04T09:00:00Z", "failed").working[0].col, "lead", "the clock of a wait the card has left");
  assert.equal(STUCK_MS, 30 * 60_000);
});

test("a Land card and a Stuck card say what they ask, and count as Needs you on the task dot", () => {
  assert.equal(askKind({ col: "land" }), "land");
  assert.equal(askKind({ col: "stuck" }), "stuck");
  assert.equal(KIND_LABEL.stuck, "⚠ Stuck");
  assert.equal(askKind({ col: "lead" }), null);
  assert.equal(askKind({ col: "ci" }), null);
  assert.equal(taskBadge(["working", "land"]), "needs");
  assert.equal(taskBadge(["ci", "stuck"]), "needs");
  assert.equal(taskBadge(["ci", "queued"]), "working");
});

test("a waiting card says what it waits on, and when the lead was told", () => {
  const now = Date.parse("2026-12-04T10:30:00Z"), w = (why, told) => ({ why, since: "2026-12-04T10:00:00Z", told });
  assert.equal(waitLine({ col: "ci", checks: { done: 4, total: 6 } }, now), "CI running · 4 of 6 checks done");
  assert.equal(waitLine({ col: "lead", why: "green", wait: w("green", "2026-12-04T10:18:00Z") }, now), "Waiting on the lead to land, told 12 min ago");
  assert.equal(waitLine({ col: "lead", why: "failed", wait: w("failed", "2026-12-04T10:29:30Z") }, now), "Checks failed, waiting on the lead, told just now");
  assert.equal(waitLine({ col: "lead", why: "stalled", wait: w("stalled", null) }, now), "Idle, waiting on the lead, not told yet: it is busy");
  assert.equal(waitLine({ col: "lead", why: "unknown" }, now), "Checks unclear, waiting on the lead");
  assert.equal(waitLine({ col: "stuck", why: "green", wait: w("green", "2026-12-04T09:56:00Z") }, now), "The lead was told 34 min ago and hasn't landed it.");
  assert.equal(waitLine({ col: "stuck", why: "stalled", wait: w("stalled", "2026-12-04T09:56:00Z") }, now), "The lead was told 34 min ago and the card is still idle.");
  assert.equal(waitLine({ col: "land" }, now), "Only you may land it: the landing hook protects it");
  assert.equal(waitLine({ col: "working" }, now), "");
});

test("the lead's wake line is plain short sentences for each wait", () => {
  assert.equal(wakeLine("c1", "Fuzz CI step", "green"), "c1 (Fuzz CI step): its PR is green and yours to land. Land it.");
  assert.equal(wakeLine("c4", "Race job", "failed"), "c4 (Race job): its PR checks failed. Get them fixed.");
  assert.equal(wakeLine("c5", "Pager", "stalled"), "c5 (Pager) is idle with nothing to show. Check on it.");
  assert.equal(wakeLine("c6", "Relay", "unknown"), "c6 (Relay): the board cannot read its PR checks. Look at the PR.");
  assert.equal(wakeLine("c7", "Docs", "done"), "c7 (Docs) is done.");
});

// the web server's clock (one file next to the task files): since and told per waiting card
const T1 = () => ({ id: "e18", line: "Epic 18 (o/r#18)", lead: { terminal: "t-lead" }, cards: [
  prCard({ id: "c1", title: "Fuzz", terminal: "t-1" }), card({ id: "c2", title: "Pager", terminal: "t-2" }), prCard({ id: "c3", title: "Lint", terminal: "t-3", pr: "https://github.com/o/r/pull/8" })] });
const TERMS = (lead = "idle") => ({ "t-lead": live(lead), "t-1": live("idle"), "t-2": live("idle"), "t-3": live("idle") });
const pick = (e) => e && { why: e.why, since: e.since, told: e.told };
const PRS = (o1 = {}) => ({ "https://github.com/o/r/pull/7": OPEN(o1), "https://github.com/o/r/pull/8": OPEN({ who: "owner" }) });

test("a card waiting on the lead starts a clock and wakes the lead once; an owner-only PR wakes nobody", () => {
  const r = boardClock({ tasks: [T1()], terms: TERMS(), prs: PRS(), at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(Object.fromEntries(Object.entries(r.clock).map(([k, e]) => [k, pick(e)])), { "e18/c1": { why: "green", since: "2026-12-04T10:00:00Z", told: null }, "e18/c2": { why: "stalled", since: "2026-12-04T10:00:00Z", told: null } });
  assert.deepEqual(r.wake, [{ task: "e18", keys: ["e18/c1", "e18/c2"],
    text: "Board: c1 (Fuzz): its PR is green and yours to land. Land it. c2 (Pager) is idle with nothing to show. Check on it." }]);
  const told = Object.fromEntries(Object.entries(r.clock).map(([k, v]) => [k, toldAt(v, "2026-12-04T10:00:00Z")]));
  const again = boardClock({ tasks: [T1()], terms: TERMS(), prs: PRS(), prev: told, prevCols: r.cols, at: "2026-12-04T10:10:00Z" });
  assert.deepEqual(again.clock, told, "the same wait keeps its clock"); assert.deepEqual(again.wake, []);
});

test("a new wait restarts the clock and wakes the lead again; CI running has its own clock and wakes nobody yet", () => {
  const prev = { "e18/c1": { why: "failed", pr: "https://github.com/o/r/pull/7", head: H, since: "2026-12-04T09:00:00Z", told: "2026-12-04T09:00:00Z", said: { [`failed@${H}`]: "2026-12-04T09:00:00Z" } } };
  const running = boardClock({ tasks: [T1()], terms: TERMS(), prs: PRS({ checks: "running" }), prev, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(pick(running.clock["e18/c1"]), { why: "ci", since: "2026-12-04T10:00:00Z", told: null });
  assert.ok(!running.wake.some((w) => w.keys.includes("e18/c1")));
  const green = boardClock({ tasks: [T1()], terms: TERMS(), prs: PRS(), prev, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(pick(green.clock["e18/c1"]), { why: "green", since: "2026-12-04T10:00:00Z", told: null });
  assert.ok(green.wake[0].keys.includes("e18/c1"));
});

test("a busy lead is not woken; the clock still runs, and the wake goes once the lead is free", () => {
  const r = boardClock({ tasks: [T1()], terms: TERMS("working"), prs: PRS(), at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(r.wake, []); assert.equal(r.clock["e18/c1"].since, "2026-12-04T10:00:00Z");
  const later = boardClock({ tasks: [T1()], terms: TERMS(), prs: PRS(), prev: r.clock, prevCols: r.cols, at: "2026-12-04T10:05:00Z" });
  assert.deepEqual(later.wake.map((w) => w.keys), [["e18/c1", "e18/c2"]]); assert.equal(later.clock["e18/c1"].since, "2026-12-04T10:00:00Z");
});

test("a card that turns done tells the lead once; after a restart (no last look) nothing done is told again", () => {
  const landed = { ...PRS(), "https://github.com/o/r/pull/7": { state: "MERGED" } };
  const first = boardClock({ tasks: [T1()], terms: TERMS(), prs: landed, at: "2026-12-04T10:00:00Z" });
  assert.equal(first.clock["e18/c1"], undefined, "the first look tells nobody a card is done");
  const turned = boardClock({ tasks: [T1()], terms: TERMS(), prs: landed, prevCols: { "e18/c1": "lead" }, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(pick(turned.clock["e18/c1"]), { why: "done", since: "2026-12-04T10:00:00Z", told: null });
  assert.match(turned.wake[0].text, /c1 \(Fuzz\) is done\./);
  const told = { ...turned.clock, "e18/c1": toldAt(turned.clock["e18/c1"], "2026-12-04T10:00:00Z"), "e18/c2": toldAt(turned.clock["e18/c2"], "2026-12-04T10:00:00Z") };
  const restarted = boardClock({ tasks: [T1()], terms: TERMS(), prs: landed, prev: told, at: "2026-12-04T10:20:00Z" });
  assert.deepEqual(restarted.wake, [], "the clock file carries what was told across a restart");
  assert.equal(restarted.clock["e18/c1"].told, "2026-12-04T10:00:00Z");
});

test("PR links and the task's epic: the first owner/repo#N in the task's line", () => {
  assert.equal(prRef("https://github.com/o/r/pull/7"), "o/r#7");
  assert.equal(prRef("https://example.com/x"), null);
  assert.equal(taskEpic("Epic 18: Main green (zakshahq/kuchbhi#1408). Then o/r#3"), "zakshahq/kuchbhi#1408");
  assert.equal(taskEpic("no epic here"), null);
});

test("a landing ask for a PR a Land card already shows is not shown twice", () => {
  const asks = [{ id: "a1", epic: "o/r#18", prs: [{ repo: "o/r", pr: 8 }] }, { id: "a2", epic: "o/r#18", prs: [{ repo: "o/r", pr: 8 }, { repo: "o/r", pr: 9 }] }];
  const cards = [{ col: "land", pr: "https://github.com/o/r/pull/8" }];
  assert.deepEqual(landFor("Epic 18 (o/r#18)", asks, cards).map((a) => a.id), ["a2"], "a batch with another PR stays");
  assert.deepEqual(landFor("Epic 18 (o/r#18)", asks).map((a) => a.id), ["a1", "a2"]);
});

// Land on a card: the same landing ask the lead would raise, the owner's Merge, then the landing chain
const cardExec = ({ open = [], created = "a-77", verdict = "allow" } = {}) => {
  const calls = [];
  let asks = open;
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "work" && args[1] === "open") return { code: 0, stdout: JSON.stringify(asks), stderr: "" };
    if (cmd === "sh" && args.includes("ask")) {
      asks = [...asks, { id: created, epic: "o/r#18", title: "t", state: "waiting", prs: [{ id: created, repo: "o/r", pr: 8, head: H, key: null, progress: null }] }];
      return { code: 0, stdout: `${created}\n`, stderr: "" };
    }
    if (cmd === "work") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "sh") return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: verdict, permissionDecisionReason: "merge-green: ok" } }), stderr: "" };
    if (args[1] === "view") return { code: 0, stdout: JSON.stringify({ headRefOid: H, state: calls.some((c) => c[2] === "merge") ? "MERGED" : "OPEN" }), stderr: "" };
    if (args[1] === "merge") return { code: 0, stdout: "", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { calls, exec };
};
const LT = { id: "e18", line: "Epic 18: Main green (o/r#18)" }, LC = { id: "c3", title: "Workflow lint", issue: "o/r#1442", pr: "https://github.com/o/r/pull/8" };
const lopts = (f, o = {}) => ({ exec: f.exec, hook: "/h.sh", cwd: "/home", ...o });

test("Land on an owner-only card raises the landing ask for the task's epic, records the owner's Merge and lands it through the hook", async () => {
  const f = cardExec(), out = await landCard(LT, LC, OPEN({ who: "owner" }), lopts(f));
  const mk = f.calls.find((c) => c[0] === "sh" && c.includes("ask")), flag = (k) => mk[mk.indexOf(k) + 1];
  assert.equal(mk[mk.indexOf("ask") + 1], "ask"); assert.equal(mk[mk.indexOf("ask") + 2], "o/r#1442");
  assert.deepEqual([flag("--role"), flag("--kind"), flag("--pr"), flag("--head"), flag("--epic"), flag("--batch-key")], ["lead", "merge", "o/r#8", H, "o/r#18", "merge:o/r#18"]);
  for (const k of ["--title", "--today", "--after", "--checked", "--why-you"]) assert.ok(flag(k), k);
  assert.match(mk[4], /^1\. .*\n {3}a\) Merge => .*\n {3}b\) Hold => /, "the question file's option block");
  const flat = f.calls.map((c) => c.join(" "));
  assert.ok(flat.some((c) => /^work ask answer a-77 --key a --by owner --via screen/.test(c)));
  assert.ok(flat.includes(`gh pr merge 8 --squash --match-head-commit ${H} -R o/r --delete-branch`));
  assert.equal(out.ok, true);
});

test("Land reuses an open landing ask for the same PR and head instead of raising another", async () => {
  const f = cardExec({ open: [{ id: "a-5", epic: "o/r#18", title: "t", state: "waiting", prs: [{ id: "a-5", repo: "o/r", pr: 8, head: H, key: null, progress: null }] }] });
  await landCard(LT, LC, OPEN({ who: "owner" }), lopts(f));
  assert.ok(!f.calls.some((c) => c[0] === "sh" && c.includes("ask")));
  assert.ok(f.calls.some((c) => c.join(" ").startsWith("work ask answer a-5 --key a")));
});

test("Decline answers Hold with the owner's reason and sends it to the card; nothing lands", async () => {
  const f = cardExec(), out = await landCard(LT, LC, OPEN({ who: "owner" }), lopts(f, { hold: "not before the release" }));
  const flat = f.calls.map((c) => c.join(" "));
  assert.ok(flat.includes("work ask answer a-77 --key b --by owner --via screen --note not before the release"));
  assert.ok(flat.includes("work task send e18 c3 The owner held PR o/r#8: not before the release"));
  assert.ok(!flat.some((c) => c.startsWith("gh pr merge")));
  assert.equal(out.ok, true);
});

test("Land refuses a card whose task names no epic, or whose PR the board has not read, and runs nothing", async () => {
  const f = cardExec();
  assert.equal((await landCard({ id: "x", line: "no epic" }, LC, OPEN({ who: "owner" }), lopts(f))).ok, false);
  assert.equal((await landCard(LT, LC, null, lopts(f))).ok, false);
  assert.deepEqual(f.calls, []);
});

// Decline takes a card out of Needs you until its PR moves; a customer-facing PR waits on the lead's ask with a preview link
const H5 = "d".repeat(40);
const held = (o = {}) => ({ "t/c1": { pr: "https://github.com/o/r/pull/7", head: H, reason: "not before the release", at: "2026-12-04T10:00:00Z", ...o } });
const one = (o) => { const t = { id: "t", lead: {}, cards: [prCard({ id: "c1" })] }, g = columns(t, { terms: { "t-9": live("idle") }, ...o });
  const [k, [x]] = Object.entries(g).find(([, v]) => v.length); return [k, x.col, x.why ?? null, x]; };

test("after Decline an owner-only card waits on its card in Working, until the PR gets a new head", () => {
  const pr = prCard().pr;
  assert.deepEqual(one({ prs: { [pr]: OPEN({ who: "owner" }) }, declined: held() }).slice(0, 3), ["working", "lead", "declined"]);
  assert.deepEqual(one({ prs: { [pr]: OPEN({ who: "owner", head: H5 }) }, declined: held() }).slice(0, 3), ["needs", "land", "owner"], "a new head comes back to Land");
  assert.deepEqual(one({ prs: { [pr]: OPEN({ who: "owner" }) }, declined: held({ pr: "https://github.com/o/r/pull/9" }) }).slice(0, 3), ["needs", "land", "owner"], "a decline of another PR");
  assert.deepEqual(one({ prs: { [pr]: OPEN({ who: "owner", checks: "running" }) }, declined: held() }).slice(0, 3), ["working", "ci", "ci"], "the card's CI runs");
  const x = one({ prs: { [pr]: OPEN({ who: "owner" }) }, declined: held() })[3];
  assert.equal(waitLine(x, Date.parse("2026-12-04T10:05:00Z")), "Declined: not before the release, waiting on the card");
});

test("a declined card that nobody acts on for 30 minutes is Stuck in Needs you", () => {
  const pr = prCard().pr, since = "2026-12-04T10:00:00Z", now = Date.parse("2026-12-04T10:30:00Z");
  const [k, col, , x] = one({ prs: { [pr]: OPEN({ who: "owner" }) }, declined: held(), waits: { "t/c1": { why: "declined", head: H, since, told: since } }, now });
  assert.deepEqual([k, col], ["needs", "stuck"]);
  assert.equal(waitLine(x, now), "The lead was told 30 min ago and the card has not acted on it.");
});

test("a customer-facing PR is not a Land card: it waits on the lead to raise its landing ask with a preview link", () => {
  const pr = prCard().pr, [k, col, why, x] = one({ prs: { [pr]: OPEN({ who: "preview" }) } });
  assert.deepEqual([k, col, why], ["working", "lead", "preview"]);
  assert.equal(waitLine(x), "Needs a preview link: the lead raises the landing ask");
  assert.equal(wakeLine("c1", "Pricing copy", "preview"), "c1 (Pricing copy): its PR is customer-facing. Raise its landing ask with a preview link.");
  assert.equal(wakeLine("c1", "Lint", "declined"), "c1 (Lint): the owner declined its PR. See that the card acts on the reason.");
});

test("the clock keeps a decline while the PR's head is the declined one, and drops it once the PR moves or the card goes", () => {
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1", title: "Lint" })] }, terms = { "t-lead": live("idle"), "t-9": live("idle") };
  const pr = prCard().pr, at = "2026-12-04T10:00:00Z";
  const r = boardClock({ tasks: [t], terms, prs: { [pr]: OPEN({ who: "owner" }) }, declined: held(), at });
  assert.deepEqual(r.declined, held()); assert.deepEqual(pick(r.clock["t/c1"]), { why: "declined", since: at, told: null });
  assert.match(r.wake[0].text, /the owner declined its PR/);
  assert.deepEqual(boardClock({ tasks: [t], terms, prs: { [pr]: OPEN({ who: "owner", head: H5 }) }, declined: held(), at }).declined, {});
  assert.deepEqual(boardClock({ tasks: [], terms, prs: {}, declined: held(), at }).declined, {});
  assert.deepEqual(boardClock({ tasks: [t], terms, prs: {}, declined: held(), at }).declined, held(), "a PR not read yet keeps its decline");
});

test("the desk adds a decline to the clock file under its lock, beside what the server wrote, for the server to take in", async () => {
  const { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmdirSync } = await import("node:fs"), { execFile } = await import("node:child_process");
  const { join } = await import("node:path"), f = join(mkdtempSync(join((await import("node:os")).tmpdir(), "dcl-")), ".waiting.json");
  const run = ([cmd, args]) => new Promise((res) => execFile(cmd, args, (e) => res(e ? 1 : 0)));
  assert.equal(await run(declineArgs(f, "t/c1", held()["t/c1"])), 0);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).adds, held(), "no file yet");
  writeFileSync(f, JSON.stringify({ at: "x", clock: { "t/c2": { why: "stalled" } }, declined: { "t/c3": held()["t/c1"] } }));
  mkdirSync(`${f}.lock`);
  const waiting = run(declineArgs(f, "t/c1", held()["t/c1"]));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(JSON.parse(readFileSync(f, "utf8")).adds, undefined, "it waits while the server holds the lock");
  rmdirSync(`${f}.lock`);
  assert.equal(await waiting, 0);
  const out = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([out.clock, out.declined, out.adds], [{ "t/c2": { why: "stalled" } }, { "t/c3": held()["t/c1"] }, held()]);
});

// review fixes (kuchbhi#1474): one PR per Land, told once per card/PR/head/reason, deadlines for CI, the desk when the server is down
const toldAt = (e, at) => ({ ...e, told: at, said: { ...e.said, [`${e.why}@${e.head}`]: at } });

test("Land on a card whose PR sits in the lead's batch raises its own one-PR ask and lands only that PR", async () => {
  const batch = { id: "a-1", epic: "o/r#18", title: "batch", state: "waiting", after_landing: [], prs: [
    { id: "a-1", repo: "o/r", pr: 5, head: H2, key: null, progress: null }, { id: "a-2", repo: "o/r", pr: 8, head: H, key: null, progress: null }] };
  const f = cardExec({ open: [batch] }), out = await landCard(LT, LC, OPEN({ who: "owner" }), lopts(f));
  const flat = f.calls.map((c) => c.join(" "));
  assert.ok(f.calls.some((c) => c[0] === "sh" && c.includes("ask")), "its own ask");
  assert.ok(!flat.some((c) => c.startsWith("work ask answer a-1")), "the lead's batch is left alone");
  assert.deepEqual(flat.filter((c) => c.startsWith("gh pr merge")), [`gh pr merge 8 --squash --match-head-commit ${H} -R o/r --delete-branch`]);
  assert.equal(out.ok, true);
});

test("Decline on a card whose landing ask the owner already answered Merge is refused, not reported held", async () => {
  const ok = { id: "a-5", epic: "o/r#18", title: "t", state: "approved", after_landing: [], prs: [{ id: "a-5", repo: "o/r", pr: 8, head: H, key: "a", by: "owner", progress: null }] };
  const f = cardExec({ open: [ok] }), out = await landCard(LT, LC, OPEN({ who: "owner" }), lopts(f, { hold: "wait" }));
  assert.equal(out.ok, false); assert.match(out.msg, /already approved/);
  assert.ok(!f.calls.some((c) => c.join(" ").includes("--key b")));
});

test("the lead is told once per card, PR, head and reason: a working turn in between keeps the mark and the clock", () => {
  const t = (s) => ({ ...T1(), cards: [prCard({ id: "c1", title: "Fuzz", terminal: "t-1" })] }), terms = (s) => ({ "t-lead": live("idle"), "t-1": live(s) });
  const a = boardClock({ tasks: [t()], terms: terms("idle"), prs: PRS(), at: "2026-12-04T10:00:00Z" });
  assert.equal(a.wake.length, 1);
  const told = { "e18/c1": toldAt(a.clock["e18/c1"], "2026-12-04T10:00:00Z") };
  const b = boardClock({ tasks: [t()], terms: terms("working"), prs: PRS(), prev: told, prevCols: a.cols, at: "2026-12-04T10:05:00Z" });
  assert.deepEqual(b.clock["e18/c1"], told["e18/c1"], "kept while the card works");
  const c = boardClock({ tasks: [t()], terms: terms("idle"), prs: PRS(), prev: b.clock, prevCols: b.cols, at: "2026-12-04T10:10:00Z" });
  assert.deepEqual(c.wake, [], "idle again: not told again");
  assert.equal(c.clock["e18/c1"].since, "2026-12-04T10:00:00Z", "the 30 minutes run from the first wait");
  const d = boardClock({ tasks: [t()], terms: terms("idle"), prs: PRS({ head: H2 }), prev: c.clock, prevCols: c.cols, at: "2026-12-04T10:20:00Z" });
  assert.equal(d.wake.length, 1, "a new head is a new wait"); assert.equal(d.clock["e18/c1"].since, "2026-12-04T10:20:00Z");
});

test("a card whose landing ask is open waits on the owner (the ask is in Needs you): no clock, no wake, never Stuck", () => {
  const pr = prCard().pr, asks = [{ id: "a-1", state: "waiting", prs: [{ repo: "o/r", pr: 7, head: H }] }];
  const [k, col, why, x] = one({ prs: { [pr]: OPEN({ who: "preview" }) }, asks, waits: { "t/c1": { why: "preview", head: H, since: "2026-12-04T09:00:00Z" } }, now: Date.parse("2026-12-04T10:00:00Z") });
  assert.deepEqual([k, col, why], ["working", "asked", "asked"]);
  assert.equal(waitLine(x), "Its landing ask waits on you in Needs you");
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1" })] };
  const r = boardClock({ tasks: [t], terms: { "t-lead": live("idle"), "t-9": live("idle") }, prs: { [pr]: OPEN({ who: "preview" }) }, asks, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual([r.clock, r.wake], [{}, []]);
  assert.equal(one({ prs: { [pr]: OPEN({ who: "preview", head: H2 }) }, asks })[1], "lead", "an ask for another head does not count");
});

test("CI that never finishes has a deadline: after 60 minutes it is Stuck, and the lead is told once then", () => {
  assert.equal(CI_MS, 60 * 60_000);
  const pr = prCard().pr, since = "2026-12-04T09:00:00Z", w = { "t/c1": { why: "ci", head: H, since } };
  const [k, col, , x] = one({ prs: { [pr]: OPEN({ checks: "running" }) }, waits: w, now: Date.parse("2026-12-04T10:00:00Z") });
  assert.deepEqual([k, col], ["needs", "stuck"]); assert.equal(waitLine(x, Date.parse("2026-12-04T10:00:00Z")), "CI hasn't finished in 60 min");
  assert.equal(one({ prs: { [pr]: OPEN({ checks: "running" }) }, waits: w, now: Date.parse("2026-12-04T09:59:00Z") })[1], "ci");
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1", title: "Race" })] }, terms = { "t-lead": live("idle"), "t-9": live("idle") };
  const prs = { [pr]: OPEN({ checks: "running" }) }, prev = { "t/c1": { why: "ci", pr, head: H, since, told: null, said: {} } };
  assert.deepEqual(boardClock({ tasks: [t], terms, prs, prev, at: "2026-12-04T09:59:00Z" }).wake, []);
  assert.deepEqual(boardClock({ tasks: [t], terms, prs, prev, at: "2026-12-04T10:00:00Z" }).wake.map((x) => x.text), ["Board: c1 (Race): its PR checks have run for over 60 min. Look at them."]);
});

test("the desk sees a clock file older than 2 minutes, or none, as the board server not running", () => {
  const now = Date.parse("2026-12-04T10:00:00Z");
  assert.equal(clockStale(null, now), true);
  assert.equal(clockStale({ at: "2026-12-04T09:57:59Z" }, now), true);
  assert.equal(clockStale({ at: "2026-12-04T09:58:30Z" }, now), false);
});

test("a lead that cannot be told is tried again after 30s, 2m, 10m, then every 30m", () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(wakeBackoff), [30_000, 120_000, 600_000, 1_800_000, 1_800_000]);
});

test("the desk reads only the PRs the clock file does not have fresh, never for done cards, and its own MERGED wins", () => {
  const u = (n) => `https://github.com/o/r/pull/${n}`, tasks = [{ cards: [{ state: "started", pr: u(1) }, { state: "started", pr: u(2) }, { state: "done", pr: u(3) }, { state: "parked", pr: u(4) }] }];
  const file = { prs: { [u(1)]: OPEN() } };
  assert.deepEqual(deskPrs(tasks, {}, file, true, 0).read, [u(2)]);
  assert.deepEqual(deskPrs(tasks, {}, file, false, 0).read, [u(1), u(2)], "a stale file: read them all");
  assert.deepEqual(deskPrs(tasks, { [u(2)]: { state: "OPEN", at: 0 } }, file, true, 30_000).read, [], "read less than a minute ago");
  const own = { [u(1)]: { state: "MERGED", at: 0 } };
  assert.equal(deskPrs(tasks, own, file, true, 0).prs[u(1)], "MERGED", "the desk's newer MERGED wins");
  assert.equal(deskPrs(tasks, {}, file, false, 0).prs[u(1)], undefined, "a stale file's facts are not used");
  assert.equal(deskPrs(tasks, {}, file, true, 0).prs[u(1)].checks, "green");
});

// re-review fixes: the desk keeps who may land from the file, old entries carry over, no wake for a card waiting on the owner
test("while the server is down the desk keeps who may land from the clock file for the same PR and head", () => {
  const u = "https://github.com/o/r/pull/1", tasks = [{ cards: [{ state: "started", pr: u }] }];
  const own = { [u]: { state: "OPEN", at: 0, f: { state: "OPEN", head: H, checks: "green", done: 1, total: 1 } } };
  assert.equal(deskPrs(tasks, own, { prs: { [u]: OPEN({ who: "owner" }) } }, false, 0).prs[u].who, "owner");
  assert.equal(deskPrs(tasks, own, { prs: { [u]: OPEN({ who: "owner", head: H2 }) } }, false, 0).prs[u].who, undefined, "another head: not known");
});

test("a green wait stays green when who may land is not known, so its clock and mark stay", () => {
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1" })] }, terms = { "t-lead": live("idle"), "t-9": live("idle") }, pr = prCard().pr;
  const e = { why: "green", pr, head: H, since: "2026-12-04T09:00:00Z", told: "2026-12-04T09:00:00Z", said: { [`green@${H}`]: "2026-12-04T09:00:00Z" } };
  const r = boardClock({ tasks: [t], terms, prs: { [pr]: OPEN({ who: undefined }) }, prev: { "t/c1": e }, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual([r.clock["t/c1"], r.wake], [e, []]);
});

test("an entry written before the clock kept PRs and heads carries over: same since and told, no new wake, PR and head filled in", () => {
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1" })] }, terms = { "t-lead": live("idle"), "t-9": live("idle") }, pr = prCard().pr;
  const r = boardClock({ tasks: [t], terms, prs: { [pr]: OPEN() }, prev: { "t/c1": { why: "green", since: "2026-12-03T00:00:00Z", told: "2026-12-03T00:00:00Z" } }, at: "2026-12-04T00:00:00Z" });
  assert.deepEqual(r.wake, []);
  assert.deepEqual(r.clock["t/c1"], { why: "green", pr, head: H, since: "2026-12-03T00:00:00Z", told: "2026-12-03T00:00:00Z", said: { [`green@${H}`]: "2026-12-03T00:00:00Z" } });
});

test("a card at a prompt or a gate is the owner's: its untold wait wakes nobody", () => {
  const pr = prCard().pr, prev = { "t/c1": { why: "green", pr, head: H, since: "2026-12-04T00:00:00Z", told: null, said: {} } };
  const t = (o) => ({ id: "t", lead: { terminal: "t-lead" }, cards: [prCard({ id: "c1", ...o })] });
  assert.deepEqual(boardClock({ tasks: [t()], terms: { "t-lead": live("idle"), "t-9": live("blocked") }, prs: { [pr]: OPEN() }, prev, at: "2026-12-04T00:01:00Z" }).wake, []);
  assert.deepEqual(boardClock({ tasks: [t({ gate: { kind: "publish", text: "x", at: "a" } })], terms: { "t-lead": live("idle"), "t-9": live("idle") }, prs: { [pr]: OPEN() }, prev, at: "2026-12-04T00:01:00Z" }).wake, []);
});

test("what the desk told while the server was down is taken into the server's clock, so the lead is not told again", () => {
  const pr = prCard().pr, base = { why: "green", pr, head: H, since: "2026-12-04T09:00:00Z", told: null, said: {} };
  const desk = { "t/c1": { ...base, told: "2026-12-04T09:05:00Z", said: { [`green@${H}`]: "2026-12-04T09:05:00Z" } }, "t/c2": { why: "stalled", pr: null, head: null, since: "x", told: "y", said: { "stalled@null": "y" } } };
  const clock = { "t/c1": base, "t/c3": { why: "failed", pr, head: H2, since: "z", told: null, said: {} } };
  assert.deepEqual(takeTold(clock, desk), { "t/c1": desk["t/c1"], "t/c2": desk["t/c2"], "t/c3": clock["t/c3"] });
  assert.deepEqual(takeTold({ "t/c1": { ...base, why: "failed" } }, desk)["t/c1"].told, null, "a mark for another wait does not count");
});

test("the desk adds its told entries to the clock file under the same lock", async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs"), { execFile } = await import("node:child_process");
  const { join } = await import("node:path"), f = join(mkdtempSync(join((await import("node:os")).tmpdir(), "tld-")), ".waiting.json");
  writeFileSync(f, JSON.stringify({ at: "x", toldAdds: { "t/c9": { why: "stalled" } } }));
  const [cmd, args] = fileAddArgs(f, "toldAdds", { "t/c1": { why: "green", told: "y" } });
  await new Promise((res) => execFile(cmd, args, res));
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).toldAdds, { "t/c9": { why: "stalled" }, "t/c1": { why: "green", told: "y" } });
});

test("a desk card whose green wait has nobody known to land it stays green and reaches Stuck after 30 minutes", () => {
  const pr = prCard().pr, prs = { [pr]: OPEN({ who: undefined }) }, w = { why: "green", pr, head: H, since: "2026-12-04T00:00:00Z", told: "2026-12-04T00:00:00Z", said: {} };
  const [k, col, why, x] = one({ prs, waits: { "t/c1": w }, now: Date.parse("2026-12-04T00:10:00Z") });
  assert.deepEqual([k, col, why], ["working", "lead", "green"]); assert.match(waitLine(x, Date.parse("2026-12-04T00:10:00Z")), /^Waiting on the lead to land/);
  assert.deepEqual(one({ prs, waits: { "t/c1": w }, now: Date.parse("2026-12-04T01:00:00Z") }).slice(0, 3), ["needs", "stuck", "green"]);
  assert.equal(one({ prs, waits: { "t/c1": { ...w, head: H2 } } })[2], "unknown", "a clock for another head does not count");
});

test("a landing ask with no epic sits with the task that holds its card, not above the lead", () => {
  const asks = [{ id: "a1", epic: null, card: "zakshahq/kuchbhi#1459" }, { id: "a2", epic: null, card: "zakshahq/kuchbhi#7" }];
  const tasks = [{ line: "Epic 18: Main green (zakshahq/kuchbhi#1132)", cards: [{ id: "c13", issue: "zakshahq/kuchbhi#1459" }] }];
  assert.deepEqual(orphanLands(tasks, asks).map((a) => a.id), ["a2"]);
  const g = columns({ ...tasks[0], cards: [{ id: "c13", issue: "zakshahq/kuchbhi#1459", state: "started" }] }, { terms: {}, prs: {} });
  assert.deepEqual(landFor(tasks[0].line, asks, Object.values(g).flat()).map((a) => a.id), ["a1"]);
  assert.deepEqual(landFor(tasks[0].line, asks).map((a) => a.id), []);
});

test("the phone's landing views keep the card, and an ask with an epic stays only with that epic's task", () => {
  const v = landView({ id: "a1", epic: null, card: "zakshahq/kuchbhi#1459", title: "t", prs: [] }, {});
  const tasks = [{ line: "Epic 18 (zakshahq/kuchbhi#1132)", cards: [{ issue: "zakshahq/kuchbhi#1459" }] }, { line: "Epic 11 (zakshahq/kuchbhi#222)", cards: [] }];
  assert.deepEqual(landFor(tasks[0].line, [v], tasks[0].cards).map((a) => a.id), ["a1"]);
  const both = { id: "a2", epic: "zakshahq/kuchbhi#222", card: "zakshahq/kuchbhi#1459" };
  assert.deepEqual(landFor(tasks[0].line, [both], tasks[0].cards), [], "the epic decides when the ask names one");
  assert.deepEqual(landFor(tasks[1].line, [both], tasks[1].cards).map((a) => a.id), ["a2"]);
});

// a card the lead keeps open for a run (task card wait, kuchbhi#1474): held in Working while the run runs, then the lead's again
const RUN = "https://github.com/o/r/actions/runs/99";
const waiting = (o = {}) => card({ wait: { url: RUN, what: "the prod roll", at: "2026-12-04T10:00:00Z", ...o } });
const ranAt = Date.parse("2026-12-04T10:30:00Z");
const atRun = (run, o = {}) => { const t = { id: "t", lead: {}, cards: [waiting(o.wait)] }, g = columns(t, { terms: { "t-9": live("idle") }, runs: run === undefined ? {} : { [RUN]: run }, now: o.now ?? ranAt, ...o });
  const [k, [x]] = Object.entries(g).find(([, v]) => v.length); return [k, x.col, x.why ?? null, x]; };

test("a card waiting on a run that is queued or in progress is in Working, with no clock: it waits on the run", () => {
  for (const status of ["queued", "in_progress", "waiting", "pending"]) {
    const [k, col, why, x] = atRun({ status, conclusion: "" });
    assert.deepEqual([k, col, why], ["working", "run", "run"], status);
    assert.equal(waitLine(x, ranAt), "Waiting on the prod roll · run in progress");
  }
  assert.equal(taskBadge(["run"]), "working");
});

test("a finished run ends the hold: the card waits on the lead with what finished and how", () => {
  const [k, col, why, x] = atRun({ status: "completed", conclusion: "success" });
  assert.deepEqual([k, col, why], ["working", "lead", "ran"]);
  assert.equal(waitLine(x, ranAt), "the prod roll finished: success, waiting on the lead");
  assert.match(waitLine(atRun({ status: "completed", conclusion: "failure" })[3], ranAt), /^the prod roll finished: failure/);
});

test("a wait older than 3 hours counts as finished, though the run still shows running", () => {
  const [, col, why, x] = atRun({ status: "in_progress", conclusion: "" }, { now: Date.parse("2026-12-04T13:00:01Z") });
  assert.deepEqual([col, why], ["lead", "ran"]);
  assert.equal(waitLine(x, Date.parse("2026-12-04T13:00:01Z")), "the prod roll finished: no result after 3 hours, waiting on the lead");
});

test("a run the board cannot read is treated like unknown checks: the lead's, with the clock", () => {
  const [k, col, why, x] = atRun(undefined);
  assert.deepEqual([k, col, why], ["working", "lead", "unread"]);
  assert.equal(waitLine(x, ranAt), "Cannot read the run for the prod roll, waiting on the lead");
});

test("a run hold wins over a merged PR: the card the lead keeps open for a roll is not Done until the roll ends", () => {
  const t = { id: "t", lead: {}, cards: [waiting({}), ].map((c) => ({ ...c, pr: "https://github.com/o/r/pull/7" })) };
  const g = columns(t, { terms: { "t-9": live("idle") }, prs: { "https://github.com/o/r/pull/7": { state: "MERGED" } }, runs: { [RUN]: { status: "in_progress" } }, now: ranAt });
  assert.deepEqual(g.working.map((c) => c.col), ["run"]);
});

test("the clock: no clock and no wake while the run runs; once it finishes, the lead is told once, and Stuck after 30 minutes", () => {
  const t = { id: "t", lead: { terminal: "t-lead" }, cards: [{ ...waiting(), title: "Fuzz" }] }, terms = { "t-lead": live("idle"), "t-9": live("idle") };
  const running = boardClock({ tasks: [t], terms, runs: { [RUN]: { status: "in_progress" } }, at: "2026-12-04T10:10:00Z" });
  assert.deepEqual([running.clock, running.wake], [{}, []]);
  const done = boardClock({ tasks: [t], terms, runs: { [RUN]: { status: "completed", conclusion: "success" } }, prev: running.clock, prevCols: running.cols, at: "2026-12-04T10:20:00Z" });
  assert.deepEqual(done.wake.map((w) => w.text), ["Board: c1 (Fuzz): the prod roll finished: success. Close the card or act on it."]);
  const told = { "t/c1": toldAt(done.clock["t/c1"], "2026-12-04T10:20:00Z") };
  const again = boardClock({ tasks: [t], terms, runs: { [RUN]: { status: "completed", conclusion: "success" } }, prev: told, prevCols: done.cols, at: "2026-12-04T10:25:00Z" });
  assert.deepEqual(again.wake, [], "told once");
  const g = columns(t, { terms, runs: { [RUN]: { status: "completed", conclusion: "success" } }, waits: told, now: Date.parse("2026-12-04T10:50:00Z") });
  assert.deepEqual(g.needs.map((c) => [c.col, waitLine(c, Date.parse("2026-12-04T10:50:00Z"))]), [["stuck", "The lead was told 30 min ago and the card is still open."]]);
  const unread = boardClock({ tasks: [t], terms, runs: {}, at: "2026-12-04T10:20:00Z" });
  assert.deepEqual(unread.wake.map((w) => w.text), ["Board: c1 (Fuzz): the board cannot read the run for the prod roll. Look at it."]);
});

test("a run link names its repo and run id, for gh run view", () => {
  assert.deepEqual(runRef(RUN), { repo: "o/r", id: "99" });
  assert.deepEqual(runRef("https://github.com/o/r/actions/runs/99/job/5"), { repo: "o/r", id: "99" });
  assert.equal(runRef("https://example.com/x"), null);
});

// review of the run wait: a turn of work keeps the told mark, a rerun is a new wait, reads stop when they can, a late result is told
const RT = () => ({ id: "t", lead: { terminal: "t-lead" }, cards: [{ ...waiting(), title: "Fuzz" }] });
const rterms = (s = "idle") => ({ "t-lead": live("idle"), "t-9": live(s) });
const DONE = { [RUN]: { status: "completed", conclusion: "success" } };
const tell = (r, at) => Object.fromEntries(Object.entries(r.clock).map(([k, e]) => [k, toldAt(e, at)]));

test("a turn of card work keeps the finished run's told mark: the lead hears it once", () => {
  const a = boardClock({ tasks: [RT()], terms: rterms(), runs: DONE, at: "2026-12-04T10:20:00Z" });
  assert.equal(a.wake.length, 1);
  const b = boardClock({ tasks: [RT()], terms: rterms("working"), runs: DONE, prev: tell(a, "2026-12-04T10:20:00Z"), prevCols: a.cols, at: "2026-12-04T10:25:00Z" });
  assert.ok(b.clock["t/c1"], "kept while the card works");
  const c = boardClock({ tasks: [RT()], terms: rterms(), runs: DONE, prev: b.clock, prevCols: b.cols, at: "2026-12-04T10:30:00Z" });
  assert.deepEqual(c.wake, []);
});

test("card wait again on the same run (a rerun) is a new wait: a new clock and a new wake", () => {
  const a = boardClock({ tasks: [RT()], terms: rterms(), runs: DONE, at: "2026-12-04T10:20:00Z" });
  const again = { ...RT(), cards: [{ ...waiting({ at: "2026-12-04T10:40:00Z" }), title: "Fuzz" }] };
  const b = boardClock({ tasks: [again], terms: rterms(), runs: DONE, prev: tell(a, "2026-12-04T10:20:00Z"), prevCols: a.cols, at: "2026-12-04T10:45:00Z" });
  assert.equal(b.clock["t/c1"].since, "2026-12-04T10:45:00Z"); assert.equal(b.wake.length, 1);
});

test("a run is read again when its last read is older than the wait, once a minute while it runs, every 30 minutes after 3 hours, never once done", () => {
  const w = { url: RUN, what: "x", at: "2026-12-04T10:00:00Z" }, t = (iso) => Date.parse(iso);
  assert.equal(runDue(undefined, w, t("2026-12-04T10:00:10Z")), true, "never read");
  assert.equal(runDue({ at: t("2026-12-04T09:00:00Z"), f: { status: "completed", conclusion: "success" } }, w, t("2026-12-04T10:00:10Z")), true, "read before this wait: a rerun");
  assert.equal(runDue({ at: t("2026-12-04T10:05:00Z"), f: { status: "completed", conclusion: "success" } }, w, t("2026-12-04T11:00:00Z")), false, "done");
  assert.equal(runDue({ at: t("2026-12-04T10:05:00Z"), f: { status: "in_progress" } }, w, t("2026-12-04T10:05:30Z")), false);
  assert.equal(runDue({ at: t("2026-12-04T10:05:00Z"), f: { status: "in_progress" } }, w, t("2026-12-04T10:06:01Z")), true);
  assert.equal(runDue({ at: t("2026-12-04T13:10:00Z"), f: { status: "in_progress" } }, w, t("2026-12-04T13:20:00Z")), false, "past 3 hours: not every minute");
  assert.equal(runDue({ at: t("2026-12-04T13:10:00Z"), f: { status: "in_progress" } }, w, t("2026-12-04T13:41:00Z")), true, "past 3 hours: every 30 minutes");
  assert.equal(runDue({ at: t("2026-12-05T09:00:00Z"), f: { status: "in_progress" } }, w, t("2026-12-05T11:00:00Z")), false, "past a day: never");
});

test("a run that finishes after the 3-hour mark is told once more, with its real result", () => {
  const late = { ...RT(), cards: [{ ...waiting({ at: "2026-12-04T06:00:00Z" }), title: "Fuzz" }] };
  const a = boardClock({ tasks: [late], terms: rterms(), runs: { [RUN]: { status: "in_progress" } }, at: "2026-12-04T09:10:00Z" });
  assert.match(a.wake[0].text, /no result after 3 hours/);
  const b = boardClock({ tasks: [late], terms: rterms(), runs: DONE, prev: tell(a, "2026-12-04T09:10:00Z"), prevCols: a.cols, at: "2026-12-04T09:40:00Z" });
  assert.deepEqual(b.wake.map((w) => w.text), ["Board: c1 (Fuzz): the prod roll finished: success. Close the card or act on it."]);
  const c = boardClock({ tasks: [late], terms: rterms(), runs: DONE, prev: tell(b, "2026-12-04T09:40:00Z"), prevCols: b.cols, at: "2026-12-04T09:50:00Z" });
  assert.deepEqual(c.wake, []);
});

test("a failed run read keeps the last good read and its time, and only times the retry", () => {
  const w = { url: RUN, what: "x", at: "2026-12-04T10:00:00Z" }, t = (iso) => Date.parse(iso);
  const old = { at: t("2026-12-04T09:00:00Z"), f: { status: "completed", conclusion: "success" } };
  const failed = runRecord(old, null, t("2026-12-04T10:00:30Z"));
  assert.deepEqual(failed, { ...old, tried: t("2026-12-04T10:00:30Z") }, "the old result keeps its old time, so it never answers the newer wait");
  assert.deepEqual(runRecord(old, { status: "in_progress", conclusion: "" }, t("2026-12-04T10:01:00Z")), { at: t("2026-12-04T10:01:00Z"), f: { status: "in_progress", conclusion: "", at: t("2026-12-04T10:01:00Z") } });
  assert.equal(runDue(failed, w, t("2026-12-04T10:01:00Z")), false, "tried 30 seconds ago");
  assert.equal(runDue(failed, w, t("2026-12-04T10:01:31Z")), true, "a minute after the failed try");
});

// a landing ask the owner approved, refused only for want of the lead's review record (Epic 11 #1496, 4 Dec): the owner's Merge
// stays, the lead is told once to write the record, and the board lands it itself once the record exists
const NOREC = `refused: no merge-ok record for PR #7 at ${H}. After verify, the fresh verifier and review pass on that commit, run, alone in its own Bash call: work merge-ok write o/r 7 --head ${H} --verify <line> --verifier met --review ok.`;
const hookExec = (why) => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "work") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "sh") return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: `merge-green: ${why}` } }), stderr: "" };
    if (args[1] === "view") return { code: 0, stdout: JSON.stringify({ headRefOid: H, state: "OPEN" }), stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { calls, exec };
};

test("the hook's refusal for want of a review record is told apart from any other refusal", () => {
  assert.deepEqual(recordRefusal(NOREC), { pr: 7, head: H });
  assert.equal(recordRefusal("refused: not every check has passed"), null);
});

test("Land refused only for the review record keeps the owner's Merge and records no failure; it says it waits on the lead", async () => {
  const f = hookExec(NOREC), out = await land(ask({ state: "approved" }), { "o/r#7": view() }, { exec: f.exec, hook: "/h.sh", cwd: "/home" });
  assert.ok(!f.calls.some((c) => c.includes("--state failed")), "no failure recorded");
  assert.ok(!f.calls.some((c) => c.includes("--key b")), "the owner's approval stays");
  assert.deepEqual([out.ok, out.record], [false, { ref: "o/r#7", repo: "o/r", pr: 7, head: H }]);
  assert.equal(out.msg, "o/r#7: waiting on the lead's review record");
  const other = hookExec("refused: not every check on x has passed"), o2 = await land(ask({ state: "approved" }), { "o/r#7": view() }, { exec: other.exec, hook: "/h.sh", cwd: "/home" });
  assert.ok(other.calls.some((c) => c.includes("--state failed --reason refused: not every check")), "any other refusal fails as before");
  assert.equal(o2.record, undefined);
});

test("an ask waiting on the review record shows that, not a failure, and is ⚠ Stuck after 30 minutes on the clock", () => {
  const rec = { "o/r#7": { ask: "a-1", repo: "o/r", pr: 7, head: H, at: "2026-12-04T10:00:00Z" } };
  const v = landView(ask({ state: "approved" }), { "o/r#7": view() }, { records: rec, clock: {}, now: Date.parse("2026-12-04T10:10:00Z") });
  assert.deepEqual([v.prs[0].status, v.prs[0].why, v.record, v.stuck, v.landable], ["record", "Waiting on the lead's review record", true, false, false]);
  const clock = { "land:o/r#7": { why: "record", head: H, since: "2026-12-04T10:00:00Z", told: "2026-12-04T10:00:00Z" } };
  const late = landView(ask({ state: "approved" }), { "o/r#7": view() }, { records: rec, clock, now: Date.parse("2026-12-04T10:30:00Z") });
  assert.deepEqual([late.record, late.stuck, late.prs[0].why], [true, true, "The lead was told 30 min ago and hasn't written the review record."]);
  const moved = landView(ask({ state: "approved" }), { "o/r#7": view() }, { records: { "o/r#7": { ...rec["o/r#7"], head: H2 } }, clock: {}, now: 0 });
  assert.equal(moved.prs[0].status, "ready", "a record wait for another head does not count");
});

test("the task's lead is told once to write the record, with the exact command, and not while it is busy", () => {
  const rec = { "o/r#7": { ask: "a-1", repo: "o/r", pr: 7, head: H, at: "2026-12-04T10:00:00Z" } };
  const asks = [ask({ epic: "o/r#11", state: "approved" })], tasks = [{ id: "e11", line: "Epic 11 (o/r#11)", lead: { terminal: "t-lead" }, cards: [] }];
  const r = recordClock({ records: rec, asks, tasks, terms: { "t-lead": live("idle") }, prev: {}, at: "2026-12-04T10:00:00Z" });
  assert.deepEqual(r.wake, [{ task: "e11", keys: ["land:o/r#7"], text: `Board: Write the review record for o/r#7 at ${H} after a fresh review: work merge-ok write o/r 7 --head ${H} --verify <line> --verifier met --review ok. The owner's Merge is already recorded; the board lands it once the record exists.` }]);
  assert.deepEqual(r.clock["land:o/r#7"], { why: "record", pr: "o/r#7", head: H, since: "2026-12-04T10:00:00Z", told: null, said: {} });
  const told = { "land:o/r#7": toldAt(r.clock["land:o/r#7"], "2026-12-04T10:00:00Z") };
  assert.deepEqual(recordClock({ records: rec, asks, tasks, terms: { "t-lead": live("idle") }, prev: told, at: "2026-12-04T10:05:00Z" }).wake, [], "told once");
  assert.deepEqual(recordClock({ records: rec, asks, tasks, terms: { "t-lead": live("working") }, prev: {}, at: "2026-12-04T10:00:00Z" }).wake, [], "a busy lead");
  assert.deepEqual(recordClock({ records: {}, asks, tasks, terms: {}, prev: told, at: "2026-12-04T10:05:00Z" }).clock, {}, "no record wait, no entry");
});

test("Status on a ⚠ Stuck card asks its lead about that card, in 3 short lines", () => {
  const s = stuckStatus({ id: "c7", title: "Classify shared hosts", line: "The lead was told 40 min ago and hasn't closed it." });
  assert.match(s, /^Status on c7 \(Classify shared hosts\)\?/);
  assert.match(s, /The board shows it ⚠ Stuck: The lead was told 40 min ago and hasn't closed it\./);
  assert.match(s, /at most 3 short lines/);
});

// owner presence (kuchbhi#1518): Available or Away, with an optional end time read on every read; leads keep working while Away
const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const six = iso(new Date(2099, 0, 1, 18, 0)); // 18:00 local on a far day

test("the mode is read from its file on every read: Away lapses at its end time with no timer", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  assert.deepEqual(presenceOf(null, now), { mode: "available", until: null, at: null, last_away: null });
  assert.equal(presenceOf({ mode: "away", until: null, at: "2026-12-05T10:00:00Z" }, now).mode, "away");
  assert.deepEqual(presenceOf({ mode: "away", until: "2026-12-05T18:00:00Z", at: "2026-12-05T10:00:00Z" }, now).until, "2026-12-05T18:00:00Z");
  assert.deepEqual(presenceOf({ mode: "away", until: "2026-12-05T11:00:00Z", at: "2026-12-05T10:00:00Z" }, now),
    { mode: "available", until: null, at: "2026-12-05T11:00:00Z", last_away: { from: "2026-12-05T10:00:00Z", to: "2026-12-05T11:00:00Z" } });
  assert.deepEqual(presenceOf({ mode: "available", at: "x", last_away: { from: "a", to: "b" } }, now).last_away, { from: "a", to: "b" });
});

test("every board message to a lead starts with the owner's mode", () => {
  assert.equal(ownerLine({ mode: "available" }), "Owner: Available");
  assert.equal(ownerLine({ mode: "away", until: null }), "Owner: Away");
  assert.equal(ownerLine({ mode: "away", until: six }), "Owner: Away until 18:00");
  assert.equal(withOwner("Board: c1 (Fuzz) is done.", { mode: "away", until: six }), "Owner: Away until 18:00. Board: c1 (Fuzz) is done.");
});

test("a mode change tells every open task's lead one line, once; the first look and a busy lead tell nobody", () => {
  const tasks = [{ id: "a", lead: { terminal: "L1" } }, { id: "b", lead: { terminal: "L2" } }], away = { mode: "away", until: six };
  const terms = { L1: live("idle"), L2: live("working") };
  const first = presenceTells({ tasks, terms, said: null, p: { mode: "available" } });
  assert.deepEqual([first.tell, first.said], [[], { a: "available@", b: "available@" }]);
  const r = presenceTells({ tasks, terms, said: first.said, p: away });
  assert.deepEqual(r.tell.map((x) => x.task), ["a"], "b's lead is busy: told on a later pass");
  assert.match(r.tell[0].text, /^Owner: Away until 18:00\. Keep working\. Take owner-gated work up to the owner's one step/);
  assert.match(r.tell[0].text, /task card guess/); assert.match(r.tell[0].text, /At most 3 items per task wait on the owner; at 3, start only work that finishes without them\./);
  assert.match(r.tell[0].text, /one step \(a single decision or action: Land, Approve or an answer\)/); assert.match(r.tell[0].text, /Ready cards run out, stop starting cards/);
  assert.match(r.tell[0].text, /Prod, money and anything customers see wait for the owner\.$/);
  assert.deepEqual(r.said, { a: `away@${six}`, b: "available@" }, "only a told lead is marked");
  assert.deepEqual(presenceTells({ tasks, terms, said: { a: `away@${six}`, b: `away@${six}` }, p: away }).tell, [], "told once");
  const back = presenceTells({ tasks, terms: { L1: live("idle"), L2: live("idle") }, said: { a: `away@${six}`, b: `away@${six}` }, p: { mode: "available" } });
  assert.deepEqual(back.tell.map((x) => x.text), ["Owner: Available. Ask as usual; what waits on you is on the board.", "Owner: Available. Ask as usual; what waits on you is on the board."]);
  assert.deepEqual(presenceTells({ tasks: [...tasks, { id: "c", lead: {} }], terms, said: first.said, p: { mode: "available" } }).said.c, "available@", "a new task's lead reads the mode itself");
  assert.deepEqual(presenceTells({ tasks: [{ id: "q", kind: "ask", lead: {} }], terms, said: { q: "available@" }, p: away }).tell, [], "an ask's session is not a lead");
});

test("owner items: open gates and landing asks; one ask counts once however many cards it unblocks", () => {
  const u = (n) => `https://github.com/o/r/pull/${n}`;
  const task = { id: "t", line: "Epic 11 (o/r#11)", lead: { gate: { kind: "approval", text: "Roll prod now?", at: "g" } }, cards: [
    card({ id: "c1", gate: { kind: "question", text: "?", at: "q" } }), card({ id: "c2", pr: u(1) }), card({ id: "c3", pr: u(2) }), card({ id: "c4", pr: u(3) }), card({ id: "c5" })] };
  const prs = { [u(1)]: OPEN({ who: "owner" }), [u(2)]: OPEN({ who: "owner" }), [u(3)]: OPEN({ who: "owner" }) };
  const asks = [{ id: "a-1", epic: "o/r#11", state: "waiting", prs: [{ repo: "o/r", pr: 1, head: H }, { repo: "o/r", pr: 2, head: H }] }];
  const g = columns(task, { terms: { "t-9": live("idle") }, prs });
  const items = ownerItems(task, g, asks);
  assert.deepEqual(items.map((x) => [x.kind, x.id, x.cards ?? []]), [["gate", "lead", []], ["gate", "c1", []], ["ask", "a-1", ["c2", "c3"]], ["land", "c4", []]]);
  const at = " · new work starts only if it finishes without you";
  assert.equal(capLine(items, { mode: "away" }), `Waiting on you: 4 of 3${at}`);
  assert.equal(capLine(items.slice(0, 3), { mode: "away" }), `Waiting on you: 3 of 3${at}`, "at the cap, only work that finishes without the owner");
  assert.equal(capLine(items.slice(0, 2), { mode: "away" }), "Waiting on you: 2 of 3", "under the cap: the count alone");
  assert.equal(capLine([], { mode: "away" }), null, "nothing waits: no line");
  assert.equal(capLine(items, { mode: "available" }), null, "no cap while Available");
});

test("a card whose PR an ask names counts once, as the ask, even with its own gate open", () => {
  const task = { id: "t", line: "Epic 11 (o/r#11)", lead: {}, cards: [card({ id: "c2", pr: "https://github.com/o/r/pull/1", gate: { kind: "pr", text: "Land #1?", at: "p" } })] };
  const g = columns(task, { terms: { "t-9": live("idle") }, prs: { "https://github.com/o/r/pull/1": OPEN({ who: "owner" }) } });
  const items = ownerItems(task, g, [{ id: "a-1", epic: "o/r#11", prs: [{ repo: "o/r", pr: 1, head: H }] }]);
  assert.deepEqual(items.map((x) => [x.kind, x.id, x.cards ?? []]), [["ask", "a-1", ["c2"]]]);
});

test("a send to the lead starts with the owner's mode; a card's message and an answer stay as typed", () => {
  const away = { mode: "away", until: six };
  assert.deepEqual(leadArgs(["send", "t", "lead", "Status?"], away), ["send", "t", "lead", "Owner: Away until 18:00. Status?"]);
  assert.deepEqual(leadArgs(["send", "t", "c2", "Status?"], away), ["send", "t", "c2", "Status?"]);
  assert.deepEqual(leadArgs(["answer", "t", "lead", "yes"], away), ["answer", "t", "lead", "yes"]);
  assert.deepEqual(leadArgs(["approve", "t", "lead", "--at", "g"], away), ["approve", "t", "lead", "--at", "g"]);
});

test("what each lead was told of the mode keeps open lead tasks only", () => {
  const r = presenceTells({ tasks: [{ id: "a", lead: { terminal: "L1" } }], terms: { L1: live("idle") }, said: { a: "available@", gone: "available@", q: "available@" }, p: { mode: "available" } });
  assert.deepEqual(r.said, { a: "available@" });
});

test("while Away the board keeps a log of cards that landed or were parked, from board facts", () => {
  const p = { mode: "away", at: "2026-12-05T10:00:00Z" };
  const a = awayLog(null, { "t/c1": "lead", "t/c2": "working" }, null, p, "2026-12-05T10:05:00Z");
  assert.deepEqual(a, { from: "2026-12-05T10:00:00Z", done: {}, parked: {} });
  const b = awayLog(a, { "t/c1": "done", "t/c2": "parked" }, { "t/c1": "lead", "t/c2": "working" }, p, "2026-12-05T11:00:00Z");
  assert.deepEqual(b, { from: "2026-12-05T10:00:00Z", done: { "t/c1": "2026-12-05T11:00:00Z" }, parked: { "t/c2": "2026-12-05T11:00:00Z" } });
  assert.deepEqual(awayLog(b, { "t/c1": "done" }, { "t/c1": "done" }, { mode: "available" }, "2026-12-05T12:00:00Z"), b, "back to Available: the log stays for the summary");
  assert.deepEqual(awayLog(b, {}, {}, { mode: "away", at: "2026-12-06T09:00:00Z" }, "2026-12-06T09:00:00Z").done, {}, "a new away period starts a new log");
});

test("the summary on the switch to Available is built from board facts: waits, the lead's stored guesses, what landed and what was parked", () => {
  const task = { id: "t", line: "Epic 11 (o/r#11)", lead: {}, cards: [
    card({ id: "c1", title: "Parent update", gate: { kind: "question", text: "2 questions", at: "q" } }),
    card({ id: "c2", title: "New-sites test", guesses: [{ text: "old guess", at: "2026-12-05T09:00:00Z" }, { text: "the window stays 14 days", at: "2026-12-05T11:00:00Z" }] }),
    card({ id: "c3", title: "Log cleanup", state: "done", pr: "https://github.com/o/r/pull/1502" }), card({ id: "c4", title: "Brand copy", state: "parked", note: "waits for your wording" })] };
  const g = columns(task, { terms: { "t-9": live("idle") } });
  const log = { from: "2026-12-05T10:00:00Z", done: { "t/c3": "2026-12-05T12:00:00Z" }, parked: { "t/c4": "2026-12-05T13:00:00Z" } };
  const s = awaySummary(task, g, [], log, { from: "2026-12-05T10:00:00Z", to: "2026-12-05T17:40:00Z" });
  assert.deepEqual(s.waits.map((x) => [x.kind, x.id]), [["gate", "c1"]]);
  assert.equal(s.checks, 1, "the summary counts the checks in Needs you; it no longer lists guesses (kuchbhi#1546)");
  assert.equal("decided" in s, false);
  assert.deepEqual(s.landed.map((x) => [x.card, x.title, x.pr]), [["c3", "Log cleanup", "#1502"]]);
  assert.deepEqual(s.parked.map((x) => [x.card, x.title, x.note]), [["c4", "Brand copy", "waits for your wording"]]);
  assert.deepEqual([s.from, s.to], ["2026-12-05T10:00:00Z", "2026-12-05T17:40:00Z"]);
});

test("the Until menu: no end time, in 2 hours, 18:00 today while it is ahead, tomorrow 09:00", () => {
  const morning = new Date(2026, 11, 5, 10, 0).getTime(), evening = new Date(2026, 11, 5, 19, 0).getTime();
  assert.deepEqual(untilOptions(morning).map((o) => [o.label, o.until]), [["No end time", null], ["In 2 hours", iso(new Date(2026, 11, 5, 12, 0))],
    ["Until 18:00", iso(new Date(2026, 11, 5, 18, 0))], ["Tomorrow 09:00", iso(new Date(2026, 11, 6, 9, 0))]]);
  assert.deepEqual(untilOptions(evening).map((o) => o.label), ["No end time", "In 2 hours", "Tomorrow 09:00"]);
});

test("a card's last open guess is its chip; an answered guess has none", () => {
  assert.equal(guessChip(card({ guesses: [{ text: "a", at: "1" }, { text: "b", at: "2" }] })), "guess: b");
  assert.equal(guessChip(card({ guesses: [{ text: "a", at: "1" }, { text: "b", at: "2", check: { by: "owner", ok: true } }] })), "guess: a");
  assert.equal(guessChip(card({ guesses: [{ text: "b", at: "2", check: { by: "owner", ok: false, reply: "no" } }] })), null);
  assert.equal(guessChip(card()), null);
});

test("a card with open guesses is one check for the owner, done or parked too, with its context (kuchbhi#1546)", () => {
  const task = { id: "t", line: "Epic 11", lead: {}, cards: [
    card({ id: "c4", title: "Character.AI", state: "parked", issue: "o/r#1260", note: "resume 15 Dec", guesses: [{ text: "not wound down", at: "2026-12-05T07:45:58Z" }] }),
    card({ id: "c12", title: "FB and IG", state: "done", pr: "https://github.com/o/r/pull/1530", guesses: [
      { text: "icon IF", at: "2026-12-05T07:49:14Z", check: { by: "owner", ok: true, at: "x" } }, { text: "note under the row", at: "2026-12-05T07:49:14Z" }, { text: "Business keeps two", at: "2026-12-05T07:49:15Z" }] }),
    card({ id: "c5", title: "No guesses" }), card({ id: "c6", title: "All answered", guesses: [{ text: "a", at: "1", check: { by: "owner", ok: false, reply: "no" } }] })] };
  assert.deepEqual(checkItems(task), [
    { kind: "check", id: "c4", title: "Character.AI", state: "parked", issue: "o/r#1260", pr: null, note: "resume 15 Dec", guesses: [{ n: 1, text: "not wound down", at: "2026-12-05T07:45:58Z" }], upto: "2026-12-05T07:45:58Z" },
    { kind: "check", id: "c12", title: "FB and IG", state: "done", issue: null, pr: "https://github.com/o/r/pull/1530", note: null,
      guesses: [{ n: 1, text: "note under the row", at: "2026-12-05T07:49:14Z" }, { n: 2, text: "Business keeps two", at: "2026-12-05T07:49:15Z" }],
      upto: "2026-12-05T07:49:15Z" }], "upto: the newest guess shown, so a guess added later is not answered unseen");
  const g = columns(task, {});
  assert.deepEqual(ownerItems(task, g, []), [], "checks never count toward the Away cap");
});
