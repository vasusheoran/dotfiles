// The task board's pure logic (kuchbhi#1410), tested with node --test. main.js only reads, polls and draws.
// A card's column is worked out from facts (its task file entry, its terminal's status, its PR), never reported by an agent.

// Nothing waits unseen (kuchbhi#1474): Working only while something runs (the session, its CI for up to 60 minutes, or the lead,
// told and given 30 minutes); Needs you holds gates, prompts, PRs only the owner may land (land) and anything past its deadline (stuck).
const URGENCY = ["needs", "land", "stuck", "working", "ci", "run", "lead", "asked", "queued", "done", "parked"];
export const COLUMNS = [["queued", "Queued"], ["working", "Working"], ["needs", "Needs you"], ["done", "Done"]];
const INTO = { ci: "working", run: "working", lead: "working", asked: "working", land: "needs", stuck: "needs", parked: "done" };
export const STUCK_MS = 30 * 60_000, CI_MS = 60 * 60_000, RUN_MS = 3 * 3600_000;
const WAITS = ["ci", "run", "lead", "asked", "land", "stuck"];

// A card the lead keeps open for a run (`task card wait`: card.wait = {url, what, at}): held while the run is queued or in
// progress (run), then the lead's with what finished and how (ran); a run it cannot read is the lead's with the clock (unread).
// A wait older than 3 hours counts as finished. run = gh run view's {status, conclusion}, undefined when unread.
export const runRef = (url) => { const m = String(url ?? "").match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)/); return m ? { repo: m[1], id: m[2] } : null; };
export function runWait(c, run, now = Date.now()) {
  if (!c.wait) return null;
  const at = { what: c.wait.what, url: c.wait.url };
  if (run?.status === "completed") return { why: "ran", ...at, conclusion: run.conclusion || "no conclusion" };
  if (now - Date.parse(c.wait.at) > RUN_MS) return { why: "ran", ...at, conclusion: "no result after 3 hours" };
  return { why: run?.status ? "run" : "unread", ...at };
}

// a run read into the cache: a good read with its time (kept in the fact too, so a restart knows how old it is); a failed one keeps
// the last good read and its time, and only notes when it tried
export const runRecord = (prev, v, now = Date.now()) => v?.status ? { at: now, f: { status: v.status, conclusion: v.conclusion ?? "", at: now } }
  : { ...prev, tried: now };

// a run wait's identity in the clock: the run and when the lead set the wait (a rerun set again is a new wait), and for a finished
// run its result (one that finishes after the 3-hour mark is told again, with what really happened)
export const runHead = (c, r) => `${c.wait.url}@${c.wait.at}${r?.why === "ran" ? `#${r.conclusion}` : ""}`;

// whether to read a run (cache = {at, f}): first for each wait (a cache from before it is a rerun's), then once a minute while it
// runs, every 30 minutes after its 3 hours, never once it has finished or a day has passed
export function runDue(cache, wait, now = Date.now()) {
  const set = Date.parse(wait.at), age = now - set;
  // a failed try times only the retry: once a minute
  if (cache?.tried && now - cache.tried < 60_000) return false;
  if (!cache || !(cache.at >= set)) return true;
  if (cache.f?.status === "completed" || age > 24 * 3600_000) return false;
  return now - cache.at >= (age > RUN_MS ? 30 * 60_000 : 60_000);
}

// what a card with nothing running waits on: its CI (ci), the owner (owner; asked: its landing ask is open), or the lead (failed,
// green, unknown, stalled, declined: the owner held this head; preview: customers see it, so the lead's ask needs a preview link).
// pr = the PR's facts from the web server ({state, head, checks, who}), or a bare state string when only that was read;
// held = the card's decline from the clock file ({pr, head, reason, at}); asked = an open landing ask names this PR and head
export function waitOn(c, pr, held, asked) {
  const p = typeof pr === "string" ? { state: pr } : pr;
  if (!c.pr || p?.state !== "OPEN") return "stalled";
  if (p.checks === "running") return "ci";
  if (p.checks === "failed") return "failed";
  // a decline holds until the PR gets a new head: the card pushed a fix
  if (held && held.pr === c.pr && held.head === p.head) return "declined";
  if (p.checks !== "green") return "unknown";
  if (p.who === "owner") return "owner";
  return asked ? "asked" : { lead: "green", preview: "preview" }[p.who] ?? "unknown";
}

// green checks with nobody known to land them (the desk, while the server is down) leave a green wait on the same PR and head as it is
const keepGreen = (w, p, e) => (w === "unknown" && typeof p === "object" && p?.checks === "green" && !p.who && e?.why === "green"
  && (e.head ?? null) === (p.head ?? null) ? "green" : w);

// an open landing ask (waiting, or approved and not landed) for this card's PR at this head
const askedFor = (c, pr, asks) => !!pr?.head && asks.some((a) => ["waiting", "approved"].includes(a.state)
  && a.prs?.some((p) => `${p.repo}#${p.pr}` === prRef(c.pr) && p.head === pr.head));

// column(card, {term, pr, wait, held, asked, now}): term = the card's terminal from terminals() (null when gone), pr, held and asked
// as waitOn, wait = its clock entry
export function column(c, { term, pr, wait, held, asked, run, now = Date.now() } = {}) {
  if (c.gate) return "needs";
  if (c.state === "done") return "done";
  if (c.state === "parked") return "parked";
  if (c.state === "queued" || (!c.terminal && !c.session)) return "queued";
  const alive = term && term.state === "live";
  if (alive && term.status === "blocked") return "needs";
  // a run the lead keeps the card open for comes before its PR: a merged PR is not the end while the roll runs
  const r = !(alive && term.status === "working") && runWait(c, run, now);
  if (r) return r.why === "run" ? "run" : wait?.why === r.why && wait.head === runHead(c, r) && now - Date.parse(wait.since) >= STUCK_MS ? "stuck" : "lead";
  // a merged PR finishes the card only once its session stops working: a card can land one PR and start the next
  if ((typeof pr === "string" ? pr : pr?.state) === "MERGED" && !(alive && term.status === "working")) return "done";
  if (alive && term.status === "working") return "working";
  const w = keepGreen(waitOn(c, pr, held, asked), pr, wait);
  if (w === "owner") return "land";
  if (w === "asked") return "asked";
  // only the clock of this same wait on this same head counts: a card that moved on starts again
  const head = typeof pr === "object" ? pr?.head ?? null : null;
  const late = wait?.why === w && (wait.head ?? null) === head && now - Date.parse(wait.since) >= (w === "ci" ? CI_MS : STUCK_MS);
  return late ? "stuck" : w === "ci" ? "ci" : "lead";
}

export function taskBadge(cols) {
  if (!cols.length) return "empty";
  if (cols.some((c) => ["needs", "land", "stuck"].includes(c))) return "needs";
  return cols.some((c) => ["working", "ci", "run", "lead", "asked", "queued"].includes(c)) ? "working" : "done";
}

// columns(task, {terms, prs, waits, declined, asks, now}): cards grouped by column, each with its col, and for a waiting card why,
// its clock entry (waits: the web server's clock, keyed "<task>/<card>") and its checks. asks = the open landing asks.
// The lead's own gate shows as a Needs-you card with id "lead".
export function columns(task, { terms = {}, prs = {}, waits = {}, declined = {}, asks = [], runs = {}, now = Date.now() } = {}) {
  const g = Object.fromEntries(COLUMNS.map(([k]) => [k, []]));
  for (const c of task.cards ?? []) {
    const pr = c.pr ? prs[c.pr] : undefined, wait = waits[`${task.id}/${c.id}`], held = declined[`${task.id}/${c.id}`];
    const asked = c.pr && typeof pr === "object" ? askedFor(c, pr, asks) : false;
    const term = c.terminal ? terms[c.terminal] ?? null : null, run = c.wait ? runs[c.wait.url] : undefined;
    const col = column(c, { term, pr, wait, held, asked, run, now });
    const r = WAITS.includes(col) ? runWait(c, run, now) : null, why = r?.why ?? keepGreen(waitOn(c, pr, held, asked), pr, wait);
    const extra = WAITS.includes(col) ? { why, ...(wait ? { wait } : {}), ...(why === "declined" ? { held } : {}), ...(r ? { run: r } : {}),
      ...(pr?.total !== undefined ? { checks: { done: pr.done, total: pr.total } } : {}) } : {};
    g[INTO[col] ?? col].push({ ...c, col, ...extra });
  }
  // an ask's answer is titled by what the owner typed (kuchbhi#1452)
  if (task.lead?.gate) g.needs.unshift({ id: "lead", title: task.kind === "ask" ? task.line : "Lead", gate: task.lead.gate, terminal: task.lead.terminal, col: "needs" });
  g.needs.sort((a, b) => URGENCY.indexOf(a.col) - URGENCY.indexOf(b.col));
  return g;
}

// the last assistant text block in a Claude Code JSONL tail; a cut first line and tool calls are skipped
export function lastAssistantText(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o?.type !== "assistant") continue;
    const parts = (o.message?.content ?? []).filter((p) => p?.type === "text" && p.text?.trim());
    if (parts.length) return parts.map((p) => p.text).join(" ");
  }
  return null;
}

// one line of at most 140 characters: the log's text, else the last non-blank screen line
export function whyText(logText, screen) {
  const src = logText ?? String(screen ?? "").split("\n").map((l) => l.trim()).filter((l) => l && l !== "❯").pop() ?? "";
  return src.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 140);
}

// Claude Code keeps a session's log in ~/.claude/projects/<cwd with every / and . turned into ->/<session>.jsonl
export function logPath(home, cwd, session) {
  return `${home}/.claude/projects/${String(cwd).replace(/[/.]/g, "-")}/${session}.jsonl`;
}

// the line a lead gets for one card, by what the card waits on
const WAKE = { green: ": its PR is green and yours to land. Land it.", failed: ": its PR checks failed. Get them fixed.",
  stalled: " is idle with nothing to show. Check on it.", unknown: ": the board cannot read its PR checks. Look at the PR.", done: " is done.",
  preview: ": its PR is customer-facing. Raise its landing ask with a preview link.", declined: ": the owner declined its PR. See that the card acts on the reason.",
  ci: ": its PR checks have run for over 60 min. Look at them." };
// note: for a run, what finished and how (ran), or what the run is for (unread)
export const wakeLine = (id, title, why, note) => `${id} (${title})${why === "ran" ? `: ${note}. Close the card or act on it.`
  : why === "unread" ? `: the board cannot read the run for ${note}. Look at it.` : WAKE[why] ?? ` is ${why}.`}`;

// The one clock (kuchbhi#1474), kept by the web server in a file next to the task files: per card that waits on the lead or on its
// CI, why, its PR and head, since when, and which waits (why@head) the lead was told of (said). The lead hears of each once: a turn
// of work or a prompt keeps the entry, its marks and its 30 minutes; a new reason or head starts a new clock; leaving for good drops it.
// CI wakes the lead only once it passes its 60 minutes. A card that turns done is told once too (prevCols: the last look, from the file).
// declined (the owner's Declines, keyed like the clock) is kept while its card's PR still has the declined head, or is not read yet.
export function boardClock({ tasks, terms = {}, prs = {}, prev = {}, prevCols = null, declined = {}, asks = [], runs = {}, at }) {
  const cols = {}, clock = {}, wake = [], kept = {};
  for (const [k, d] of Object.entries(declined)) {
    const [tid, cid] = k.split("/"), c = tasks.find((t) => t.id === tid)?.cards.find((x) => x.id === cid);
    if (c?.pr === d.pr && (!prs[d.pr]?.head || prs[d.pr].head === d.head)) kept[k] = d;
  }
  for (const t of tasks) for (const c of Object.values(columns(t, { terms, prs, declined: kept, asks, runs, now: Date.parse(at) })).flat()) {
    if (c.id === "lead") continue;
    // a run's wait is that run's, whatever the card's column now (a turn of work keeps it): see runHead
    const rw = c.wait?.url ? runWait(c, runs[c.wait.url], Date.parse(at)) : null;
    const k = `${t.id}/${c.id}`, pr = c.pr ?? null, head = rw ? runHead(c, rw) : (c.pr && prs[c.pr]?.head) || null, f = c.pr ? prs[c.pr] : undefined;
    // an entry written before entries kept a PR and head is this card's: it keeps its since and told, and gets them now
    const old = prev[k], e = old && !("pr" in old) ? { ...old, pr, head, said: old.said ?? (old.told ? { [`${old.why}@${head}`]: old.told } : {}) } : old;
    const same = e && e.pr === pr && e.head === head;
    cols[k] = c.col;
    if (c.col === "lead" || c.col === "ci") {
      const why = same ? keepGreen(c.why, f, e) : c.why;
      const said = same ? e.said ?? {} : {};
      const note = why === "ran" ? `${c.run.what} finished: ${c.run.conclusion}` : why === "unread" ? c.run.what : null;
      clock[k] = same && e.why === why ? e : { why, pr, head, since: at, told: said[`${why}@${head}`] ?? null, said, ...(note ? { note } : {}) };
    } else if ((c.col === "working" || (c.col === "needs" && !c.gate)) && same && e.why !== "done") clock[k] = e;
    else if (c.col === "done" && (e?.why === "done" || (prevCols && k in prevCols && prevCols[k] !== "done")))
      clock[k] = e?.why === "done" ? e : { why: "done", pr, head, since: at, told: null, said: {} };
  }
  // a card that works, waits at a prompt or holds a gate wakes nobody now
  const due = (e) => !e.told && (e.why !== "ci" || Date.parse(at) - Date.parse(e.since) >= CI_MS) && !["working", "needs", "run"].includes(cols[e.k]);
  for (const t of tasks) {
    const keys = Object.keys(clock).filter((k) => k.startsWith(`${t.id}/`) && due({ ...clock[k], k }));
    if (!keys.length || !leadCanTake(terms[t.lead?.terminal])) continue;
    const line = (k) => { const id = k.slice(t.id.length + 1); return wakeLine(id, t.cards.find((c) => c.id === id)?.title ?? id, clock[k].why, clock[k].note); };
    wake.push({ task: t.id, keys, text: `Board: ${keys.map(line).join(" ")}` });
  }
  return { clock, cols, wake, declined: kept };
}

// what the desk told while the server was down, taken into the server's clock: an entry it lacks, or the told and marks of the
// same wait on the same PR and head
export function takeTold(clock, desk) {
  const out = { ...clock };
  for (const [k, d] of Object.entries(desk ?? {})) {
    const e = out[k];
    if (!e) out[k] = d;
    else if (e.why === d.why && e.pr === d.pr && e.head === d.head) out[k] = { ...e, told: e.told ?? d.told, said: { ...d.said, ...e.said } };
  }
  return out;
}

// mark the lead told of these entries' waits at `at`
export const markTold = (clock, keys, at) => { for (const k of keys) clock[k] = { ...clock[k], told: at, said: { ...clock[k].said, [`${clock[k].why}@${clock[k].head}`]: at } }; };

// a wake that did not reach the lead is tried again after 30s, 2m, 10m, then every 30m
export const wakeBackoff = (n) => [30_000, 120_000, 600_000][n - 1] ?? 1_800_000;

// the desk takes the clock file as the web server's only while it is fresh: written in the last 2 minutes
export const clockStale = (file, now = Date.now()) => !file?.at || now - Date.parse(file.at) > 120_000;

// the desk's PR reads: only open cards' PRs the fresh clock file does not have, at most once a minute each; and what it draws with:
// its own MERGED or CLOSED (newer than any file), else the fresh file's facts, else its own state
export function deskPrs(tasks, own, file, fresh, now = Date.now()) {
  const urls = [...new Set(tasks.flatMap((t) => t.cards ?? []).filter((c) => c.pr && c.state !== "done" && c.state !== "parked").map((c) => c.pr))];
  const facts = fresh ? file?.prs ?? {} : {}, prs = {};
  for (const u of new Set([...Object.keys(own), ...Object.keys(facts)])) {
    const s = own[u]?.state;
    // the desk's own read does not ask the landing hook: who may land stays what the file last said for this PR and head
    const mine = own[u]?.f, known = file?.prs?.[u];
    prs[u] = s && s !== "OPEN" ? s : facts[u] ?? (mine && known?.who && known.head === mine.head ? { ...mine, who: known.who } : mine) ?? s;
  }
  return { read: urls.filter((u) => !facts[u] && now - (own[u]?.at ?? -Infinity) >= 60_000), prs };
}

// the command that adds entries to one field of the clock file (adds: Declines; toldAdds: what the desk told), for the web server
// to take in, under the file's lock (a directory next to it, which the server holds while it reads, merges and writes)
const ADD_SH = `i=0; while ! mkdir "$1.lock" 2>/dev/null; do i=$((i+1)); [ $i -ge 50 ] && { echo "the clock file stays locked" >&2; exit 1; }; sleep 0.1; done
trap 'rmdir "$1.lock"' EXIT
[ -f "$1" ] || echo "{}" > "$1"
jq --arg f "$2" --argjson d "$3" '.[$f] = ((.[$f] // {}) + $d)' "$1" > "$1.d$$" && mv "$1.d$$" "$1"`;
export const fileAddArgs = (file, field, obj) => ["sh", ["-c", ADD_SH, "sh", file, field, JSON.stringify(obj)]];
export const declineArgs = (file, key, d) => fileAddArgs(file, "adds", { [key]: d });

// a waiting card's line: what runs, or who it waits on and when they were told
const mins = (iso, now) => Math.floor((now - Date.parse(iso)) / 60000);
const LEAD_WAIT = { green: "Waiting on the lead to land", failed: "Checks failed, waiting on the lead", stalled: "Idle, waiting on the lead", unknown: "Checks unclear, waiting on the lead" };
const STUCK_END = { ran: "the card is still open.", green: "hasn't landed it.", failed: "the checks still fail.", stalled: "the card is still idle.", unknown: "nothing moved.",
  declined: "the card has not acted on it.", preview: "hasn't raised the landing ask." };
export function waitLine(c, now = Date.now()) {
  if (c.col === "run") return `Waiting on ${c.run?.what} · run in progress`;
  if (c.col === "ci") return c.checks?.total ? `CI running · ${c.checks.done} of ${c.checks.total} checks done` : "CI running";
  if (c.col === "land") return "Only you may land it: the landing hook protects it";
  if (c.col === "asked") return "Its landing ask waits on you in Needs you";
  if (c.col === "stuck") return c.why === "ci" ? "CI hasn't finished in 60 min"
    : `The lead was told ${mins(c.wait?.told ?? c.wait?.since, now)} min ago and ${STUCK_END[c.why] ?? "nothing moved."}`;
  if (c.col !== "lead") return "";
  if (c.why === "declined") return `Declined: ${c.held?.reason ?? "no reason given"}, waiting on the card`;
  if (c.why === "preview") return "Needs a preview link: the lead raises the landing ask";
  // c.wait is the clock entry when it has a since; a card's own run wait (task card wait) has none
  const e = c.wait?.since ? c.wait : null, told = e?.told, m = told ? mins(told, now) : null;
  const lead = c.why === "ran" ? `${c.run?.what} finished: ${c.run?.conclusion}, waiting on the lead`
    : c.why === "unread" ? `Cannot read the run for ${c.run?.what}, waiting on the lead` : LEAD_WAIT[c.why] ?? "Waiting on the lead";
  return `${lead}${!e ? "" : !told ? ", not told yet: it is busy" : m < 1 ? ", told just now" : `, told ${m} min ago`}`;
}

export function cliArgv(args) { return ["work", ["task", ...args]]; }

export const COL_TEXT = { needs: "needs you", parked: "parked", working: "working", queued: "queued", done: "done" };

// the board's one line reaches the lead only between turns: typed into a prompt it could pick that prompt's answer.
// A lead whose terminal is gone takes it too: `task send` resumes the session.
export function leadCanTake(term) { return !term || term.state !== "live" || term.status === "idle" || term.status === "done"; }

// The toggle key: open the Tasks tab, switch to it, or from it go back to where you were.
export function toggleTab({ spaces, panes, focused, from, mod }) {
  const tab = panes.find((p) => p.mod === mod)?.tab;
  const space = tab && spaces.find((s) => s.tabs.some((t) => t.id === tab));
  const go = (s, t) => [...(s !== focused?.space ? [["space.select", { id: s }]] : []), ["tab.select", { id: t }]];
  if (space && focused?.tab === tab) {
    const back = from && spaces.find((s) => s.id === from.space && s.tabs.some((t) => t.id === from.tab));
    return { steps: back ? go(back.id, from.tab) : [], from };
  }
  const here = focused ? at(focused) : from;
  return { steps: space ? go(space.id, tab) : [["tab.new", { mod, name: "Tasks" }]], from: here };
}
const at = (f) => ({ space: f.space, tab: f.tab });

// the newest step in a Claude Code JSONL tail: its words, else the tool it is running and what for
export function lastActivity(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o?.type !== "assistant") continue;
    const parts = o.message?.content ?? [];
    const words = parts.filter((p) => p?.type === "text" && p.text?.trim()).map((p) => p.text).join(" ");
    if (words) return words;
    const tool = parts.filter((p) => p?.type === "tool_use").pop();
    if (tool) {
      const a = tool.input ?? {}, name = String(tool.name).split("__").pop(), what = a.description ?? a.command ?? a.file_path ?? a.pattern ?? a.prompt ?? a.url ?? "";
      return what ? `${name}: ${what}` : name;
    }
  }
  return null;
}

// leads that run with no pane show nowhere in the sidebar; each gets a tab once (asked: terminals already sent)
export function leadsToKeep(tasks, terms, panes, asked) {
  return tasks.map((t) => ({ task: t.id, terminal: t.lead?.terminal })).filter(({ terminal }) =>
    terminal && terms[terminal]?.state === "live" && !panes.some((p) => p.terminal === terminal) && !asked.has(terminal));
}

export function ago(iso, now) {
  if (!iso) return "";
  const m = Math.floor((now - Date.parse(iso)) / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// links in a gate's text, in order, once each: markdown links, URLs, absolute file paths, owner/repo#N
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s)'"<>]+)|(?<![\w/])(\/(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]+)|\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;
const trim = (u) => u.replace(/[.,;:]+$/, "");
function linkLabel(url) {
  const gh = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(#issuecomment)?/);
  if (gh) return `${gh[1]}#${gh[2]}${gh[3] ? " comment" : ""}`;
  return url.replace(/[?#].*$/, "").replace(/\/$/, "").split("/").pop() || url;
}
export function gateLinks(text) {
  const out = [], seen = new Set();
  for (const m of String(text ?? "").matchAll(LINK)) {
    const l = m[1] ? { label: m[1], url: m[2] } : m[3] || m[4] ? { label: null, url: trim(m[3] ?? m[4]) }
      : { label: `${m[5]}#${m[6]}`, url: `https://github.com/${m[5]}/issues/${m[6]}` };
    if (seen.has(l.url)) continue;
    seen.add(l.url); out.push({ label: l.label ?? linkLabel(l.url), url: l.url });
  }
  return out;
}

// a gate's first sentence with its links taken out: what the card asks, in one line
export function headline(text) {
  const plain = String(text ?? "").replace(LINK, (m, label) => label ?? "").replace(/\s+/g, " ").replace(/\s+([.,;:?!])/g, "$1").trim();
  return plain.match(/^.*?[.?!](?=\s|$)/)?.[0] ?? plain;
}

// open gates keyed "<task>/<card>" with the gate's `at`: the ones that are new or replaced since the last look
export function newlyWaiting(prev, now) {
  if (!prev) return [];
  return Object.keys(now).filter((k) => prev[k] !== now[k]);
}

// what to lead next, from the Zaksha board's items: open epics, and Ready P0/P1 cards; none an open task already names.
// subs (epicSubs) keys each epic's sub-issues by repo#N; with it, an epic counts only when one of its cards is Ready or In progress.
const STATUS_RANK = { "In progress": 0, Ready: 1, "Needs answer": 2 };
const prio = (p) => (/^P\d$/.test(p ?? "") ? Number(p[1]) : 9);
const keyOf = (c) => `${c.repository}#${c.number}`;
const isEpic = (i) => /^Epic \d+:/.test(i.content?.title ?? "");
const hasKey = (line, key) => !!key && line.split(key).slice(1).some((after) => !/^\d/.test(after));
const named = (tasks, c) => tasks.some((t) => hasKey(t.line, keyOf(c)) || hasKey(t.line, c.url));
const rank = (i) => (isEpic(i) ? 1 : prio(i.priority) === 0 ? 0 : 2);
const COUNT_ORDER = ["Ready", "In progress", "Blocked", "Backlog", "Needs answer"];
function tally(items, list) {
  const status = Object.fromEntries(items.filter((i) => i.content?.number).map((i) => [keyOf(i.content), i.status]));
  const open = list.filter((x) => !x.closed).map((x) => status[x.key] ?? "not on board");
  const n = (s) => open.filter((x) => x === s).length;
  const words = [...COUNT_ORDER, "not on board"].filter(n).map((s) => `${n(s)} ${s.toLowerCase()}`).join(" · ");
  return { open, words, live: n("Ready") + n("In progress") };
}
export function nextLeads(items, tasks, subs = null, max = 10) {
  return items.filter((i) => i.content?.number && i.status in STATUS_RANK && !named(tasks, i.content)
      && (isEpic(i) ? !subs?.[keyOf(i.content)] || tally(items, subs[keyOf(i.content)]).live > 0 : i.status === "Ready" && prio(i.priority) <= 1))
    // P0 cards, then epics (by status, then priority), then the other cards
    .sort((a, b) => rank(a) - rank(b) || STATUS_RANK[a.status] - STATUS_RANK[b.status] || prio(a.priority) - prio(b.priority))
    .slice(0, max)
    .map((i) => {
      const list = isEpic(i) ? subs?.[keyOf(i.content)] : null, t = list ? tally(items, list) : null;
      const counts = t ? COUNT_ORDER.slice(0, 2).map((s) => [t.open.filter((x) => x === s).length, s]).filter(([n]) => n).map(([n, s]) => `${n} ${s.toLowerCase()}`).join(" · ") : "";
      return { key: keyOf(i.content), number: i.content.number, title: i.content.title, status: i.status, priority: i.priority ?? "", counts,
        line: `${i.content.title} (${i.content.repository}#${i.content.number})` };
    });
}

// open epics with nothing to lead (every card closed, only blocked or backlog cards left, or the epic parked), and why
export function stuckEpics(items, tasks, subs) {
  return items.filter((i) => isEpic(i) && i.status && i.status !== "Done" && !named(tasks, i.content) && subs?.[keyOf(i.content)])
    .map((i) => ({ i, list: subs[keyOf(i.content)] }))
    .filter(({ i, list }) => !(i.status in STATUS_RANK) || tally(items, list).live === 0)
    .map(({ i, list }) => {
      const t = tally(items, list);
      const why = !t.open.length ? `all ${list.length} cards closed`
        : !(i.status in STATUS_RANK) ? `epic in ${i.status}${t.words ? ` · ${t.words}` : ""}`
        : t.open.length === 1 ? `1 card left, ${t.open[0]}` : t.words;
      return { number: i.content.number, title: i.content.title, why, line: `${i.content.title} (${keyOf(i.content)})` };
    });
}

// Next lead overview (kuchbhi#1444): what an epic (or a plain card) holds, from the board's items and the epic's sub-issues.
// Waiting on you = cards in Needs answer plus open asks (`work ask pending <epic>`), never free-text notes. subs null = not loaded.
const OV_GROUPS = ["Ready", "Next", "In progress", "Blocked", "Backlog", "Inbox"];
export function leadOverview(key, items, subs, { asks = [] } = {}) {
  const byKey = Object.fromEntries((items ?? []).filter((i) => i.content?.number).map((i) => [keyOf(i.content), i]));
  const i = byKey[key]; if (!i) return null;
  const epic = isEpic(i), list = epic ? subs?.[key] ?? null : null, open = (list ?? []).filter((x) => !x.closed && byKey[x.key]?.status !== "Done");
  const card = (k, it) => ({ key: k, number: Number(k.split("#").pop()), title: it?.content.title ?? `#${k.split("#").pop()}`, priority: it?.priority ?? "",
    ...(it?.status === "Blocked" && it.note ? { note: it.note } : {}) });
  const waiting = open.filter((x) => byKey[x.key]?.status === "Needs answer").map((x) => card(x.key, byKey[x.key]));
  const mine = new Set([key, ...open.map((x) => x.key)]);
  for (const a of asks) {
    const k = a.card ?? a.epic;
    if (a.open && mine.has(k) && !waiting.some((w) => w.key === k)) waiting.push({ ...card(k, byKey[k]), title: a.title });
  }
  const statusOf = (x) => byKey[x.key]?.status ?? "Not on the board", asked = new Set(waiting.map((w) => w.key));
  const rest = open.filter((x) => statusOf(x) !== "Needs answer" && !asked.has(x.key)), seen = [...new Set(rest.map(statusOf))];
  const groups = [...OV_GROUPS.filter((g) => seen.includes(g)), ...seen.filter((g) => !OV_GROUPS.includes(g))]
    .map((status) => ({ status, cards: rest.filter((x) => statusOf(x) === status).map((x) => card(x.key, byKey[x.key])) }));
  const live = open.filter((x) => ["Ready", "In progress"].includes(statusOf(x))).length;
  const nothing = !list ? null : !open.length ? `all ${list.length} cards closed` : live ? null : "only blocked, backlog or waiting cards left";
  return { key, number: i.content.number, title: i.content.title, url: i.content.url, status: i.status ?? "", priority: i.priority ?? "", epic,
    line: `${i.content.title} (${key})`, count: list?.length ?? 0, done: (list ?? []).length - open.length, waiting, groups, nothing,
    partial: epic && !list ? "The card list did not load" : null };
}

// an issue body's goal (first paragraph that is not the finish line, headings dropped, at most 300 characters) and its
// finish line ("Ends when" / "Done when"), copied as written
const FINISH = /^\W*(ends|done) when\b/i;
export function bodyParts(body) {
  const paras = String(body ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const flat = (p) => p.split("\n").map((l) => l.trim()).filter((l) => l && !/^#{1,6}\s/.test(l)).join(" ");
  const finish = paras.find((p) => FINISH.test(p));
  const goal = paras.filter((p) => p !== finish).map(flat).find(Boolean);
  return { goal: goal ? goal.slice(0, 300) : null, finish: finish ? flat(finish) : null };
}

// the parked Next lead ({key, title}) while it is still worth showing: no task names it and the board does not show it Done
export function parkedLive(parked, tasks, items) {
  if (!parked || tasks.some((t) => hasKey(t.line, parked.key))) return null;
  return items?.find((i) => i.content?.number && keyOf(i.content) === parked.key)?.status === "Done" ? null : parked;
}

// the epics GitHub search returned, each with its sub-issues keyed by repo#N
// open epics and their sub-issues; epicSubs reads the answer
export const EPICS_QUERY = 'query { search(query: "repo:zakshahq/kuchbhi is:issue is:open in:title Epic", type: ISSUE, first: 100) { nodes { ... on Issue { number title subIssues(first: 100) { nodes { number state repository { nameWithOwner } } } } } } }';

export function epicSubs(json, repo) {
  const out = {};
  for (const e of json?.data?.search?.nodes ?? []) {
    if (!/^Epic \d+:/.test(e?.title ?? "")) continue;
    out[`${repo}#${e.number}`] = (e.subIssues?.nodes ?? []).map((x) => ({ key: `${x.repository.nameWithOwner}#${x.number}`, closed: x.state === "CLOSED" }));
  }
  return out;
}

// the lead strip's word for its terminal: Herdr's "done" means a finished turn, not a finished task
export function leadState(term) {
  if (term?.state !== "live") return "not running: Tell resumes it";
  return { working: "working", done: "waiting on its cards", idle: "waiting on its cards", blocked: "stuck at a prompt: Peek" }[term.status]
    ?? "no status: a prompt may be waiting, Peek";
}

// the owner's last decision on a card, in one line
export function lastAnswer(card) {
  const d = card?.decisions?.at(-1); if (!d) return "";
  const m = String(d.answer).match(/^(approved|declined)(?:: (.*))?$/);
  if (!m) return `You answered: ${d.answer}`;
  return `You ${m[1]} the last ${d.kind}${m[2] ? `: ${m[2]}` : ""}`;
}

// `claude mcp list` lines ("name: command - ✔ Connected"): the servers that are not fully up, and what to do
export function mcpProblems(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/^([\w.-]+): .* - (✔|!|✗) (.*)$/);
    if (!m || m[2] === "✔") continue;
    const why = /aws login/.test(m[3]) ? "session expired: run aws login" : m[3].replace(/^Connected · /, "").split(" — ")[0].trim().toLowerCase();
    out.push({ name: m[1], why });
  }
  return out;
}

// commands a gate asks for, in order, once each: `code spans` with a space in them, and what follows "Run:" up to "(", ". " or the end
export function gateCommands(text) {
  const out = [], s = String(text ?? "");
  for (const m of s.matchAll(/`([^`]+)`|\bRun: (.+?)(?= \(|\. |\.?$)/gm)) {
    const c = (m[1] ?? m[2]).trim();
    if (/^[a-z][\w.-]*\s+\S/.test(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

// a message to read in full: its lines kept, link targets and markdown marks dropped, blank lines folded, at most 600 characters
export function fullText(text) {
  return String(text ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "")
    .split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(l))
    .map((l) => (/^\s*\|.*\|\s*$/.test(l) ? l.trim().slice(1, -1).split("|").map((c) => c.trim()).join(" · ") : l))
    .join("\n").slice(0, 600);
}

// the board's keys; the bare-key ones act only while no text box has the keyboard
const KEYS = { j: "down", down: "down", k: "up", up: "up", h: "left", left: "left", l: "right", right: "right",
  "]": "next-task", "[": "prev-task", enter: "peek", p: "peek", a: "approve", d: "decline", r: "reply", s: "status",
  o: "open", n: "new", "shift-n": "next-lead", 0: "lead", f: "fold", "shift-r": "recheck", "shift-/": "help", "?": "help", escape: "escape",
  "shift-l": "land" };
export const keyAction = (keystroke) => KEYS[keystroke] ?? null;

// Ready to land (kuchbhi#1429): PRs only the owner may land wait as landing asks (`work ask open`). The board shows them,
// and Land asks the landing hook itself before it lands each one, so the hook's rules stay the only rules.
const PASSED = ["SUCCESS", "SKIPPED", "NEUTRAL"];
export const checksPass = (rollup) => Array.isArray(rollup) && rollup.every((c) => PASSED.includes(String(c.conclusion ?? c.state ?? "").toUpperCase()));
const WAITING = ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS"];
const running = (rollup) => Array.isArray(rollup) && rollup.some((c) => !c.conclusion && (!c.state || WAITING.includes(String(c.state).toUpperCase())));
const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];

// a PR's checks as the board waits on them (kuchbhi#1474): none = green, any still going = running, any failure = failed, else unknown
export function checksState(rollup) {
  if (!Array.isArray(rollup)) return { checks: "unknown", done: 0, total: 0 };
  const failed = rollup.some((c) => FAILED.includes(String(c.conclusion || c.state || "").toUpperCase()));
  return { checks: running(rollup) ? "running" : failed ? "failed" : checksPass(rollup) ? "green" : "unknown",
    done: rollup.filter((c) => !running([c])).length, total: rollup.length };
}

// who may land a green PR, by the landing hook's own answer: "owner" when it says only the owner lands it, null when it could
// not decide (GitHub unreadable, no verdict), else "lead" (it lands once it writes its record, or lands it now)
export function landWho(v) {
  if (!v || (!v.ok && (!v.why || /retry|no verdict/.test(v.why)))) return null;
  return !v.ok && /only the owner lands it/.test(v.why) ? "owner" : "lead";
}

// one PR of an ask, as GitHub shows it now (views: "<repo>#<n>" -> gh pr view state, headRefOid, statusCheckRollup)
function prStatus(p, v) {
  if (p.progress === "landed" || v?.state === "MERGED") return ["landed", "landed"];
  if (p.key === "b") return ["held", "held by you"];
  if (p.key === "a" && p.by && p.by !== "owner") return ["not-yours", "answered by the lead; the hook needs the owner's answer"];
  if (!v) return ["reading", "reading GitHub…"];
  if (v.state === "CLOSED") return ["closed", "the PR was closed"];
  if (running(v.statusCheckRollup)) return ["running", "checks still running"];
  if (!checksPass(v.statusCheckRollup)) return ["red", "checks did not pass"];
  // the ask records the head it approved and its progress refuses another, so new commits need a new ask
  if (v.headRefOid !== p.head) return ["moved", "new commits since the ask; the lead has to ask again"];
  if (p.progress === "failed") return ["failed", p.reason || "the last try failed"];
  return ["ready", "checks passed"];
}

// records: PRs of approved asks that wait on the lead's review record ({ref: {ask, repo, pr, head, at}}); clock: the clock file's
// entries, whose "land:<ref>" entry runs that wait's 30 minutes
export function landView(ask, views, { records = {}, clock = {}, now = Date.now() } = {}) {
  const prs = ask.prs.map((p) => {
    const ref = `${p.repo}#${p.pr}`, base = prStatus(p, views[ref]), r = records[ref], e = clock[`land:${ref}`];
    const waits = r?.head === p.head && !["landed", "held"].includes(base[0]);
    const stuck = waits && e?.head === p.head && now - Date.parse(e.since) >= STUCK_MS;
    const [status, why] = !waits ? base : ["record", stuck ? `The lead was told ${mins(e.told ?? e.since, now)} min ago and hasn't written the review record.` : "Waiting on the lead's review record"];
    return { ref, repo: p.repo, pr: p.pr, url: `https://github.com/${p.repo}/pull/${p.pr}`, status, why, ...(stuck ? { stuck } : {}) }; });
  const left = prs.filter((p) => p.status !== "landed" && p.status !== "held");
  return { id: ask.id, epic: ask.epic ?? null, card: ask.card ?? null, title: ask.title, why: ask.why_you ?? "", ts: ask.ts, state: ask.state, after: ask.after_landing ?? [], prs,
    landable: left.length > 0 && left.every((p) => ["ready", "failed"].includes(p.status)),
    // the board lands it itself once the lead's record exists: Working until its 30 minutes are up, then ⚠ Stuck in Needs you
    record: left.length > 0 && left.some((p) => p.status === "record"), stuck: left.some((p) => p.stuck),
    // nothing left to land: the tick closes it within minutes, and the board stops showing it now
    settled: left.length === 0 };
}

// a card's own landing gate (kinds pr and hooks): Approve tells the card, and its lead lands the PR
const LAND_KINDS = ["pr", "hooks"];

// what a Needs-you card asks of the owner (kuchbhi#1451): land a PR, answer a prompt in its terminal (no gate: column() put it in
// Needs because the terminal is blocked, often a command to approve), answer a question, or approve anything else
export function askKind(c) {
  if (c.col === "land" || c.col === "stuck") return c.col;
  if (c.col !== "needs") return null;
  if (!c.gate) return "command";
  if (c.gate.kind === "answer") return "answer";
  return LAND_KINDS.includes(c.gate.kind) ? "land" : c.gate.kind === "question" ? "question" : "approve";
}
export const KIND_LABEL = { answer: "💬 Answer", land: "⇡ Land", command: "⌘ Command", question: "? Question", approve: "✓ Approve", stuck: "⚠ Stuck", check: "◇ Check" };

// an ask's answer gate (kuchbhi#1452): the answer, then a "Recommend:" route, then "Details:" evidence
// Only a line that starts with the word splits, so "click Details: …" in the answer stays whole; **Recommend:** counts too.
const part = (word) => new RegExp(`(^|\\n)[ \\t*_]*${word}:[*_]*[ \\t]*`);
export function answerParts(text) {
  const s = String(text ?? "").trim(), dm = s.match(part("Details")), body = dm ? s.slice(0, dm.index) : s, rm = body.match(part("Recommend"));
  return { answer: (rm ? body.slice(0, rm.index) : body).trim(), recommend: rm ? body.slice(rm.index + rm[0].length).trim() : null,
    details: dm ? s.slice(dm.index + dm[0].length).trim() : "" };
}

// Status on a ⚠ Stuck card goes to its lead, about that card: the lead is the one who left it
export const stuckStatus = (c) => `Status on ${c.id} (${c.title})? The board shows it ⚠ Stuck: ${c.line ?? waitLine(c)} Reply in at most 3 short lines: why it is still open, what you are doing about it, what is next.`;

// an ask whose answer has waited a day with no follow-up: the board closes it, and its answer stays in the archive.
// A session still working (on a follow-up typed late) is left alone.
export const askExpired = (t, now, term) => t?.kind === "ask" && t.lead?.gate?.kind === "answer" && term?.status !== "working"
  && now - Date.parse(String(t.lead.gate.at).split("#")[0]) > 86_400_000;

// a PR link as owner/repo#N; the task's epic is the first owner/repo#N in its line
export const prRef = (url) => { const m = String(url ?? "").match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/); return m ? `${m[1]}#${m[2]}` : null; };
export const taskEpic = (line) => String(line ?? "").match(/\b[\w.-]+\/[\w.-]+#\d+\b/)?.[0] ?? null;

// an ask belongs to the task whose line names its epic, or (an ask raised with no epic) the task that holds its card
const askOf = (line, cards, a) => (a.epic ? hasKey(String(line ?? ""), a.epic) : !!a.card && (cards ?? []).some((c) => c.issue === a.card));

// the landing asks that show in a task's Needs you: those askOf gives the task, less those whose every PR
// a Land card of the task already shows
export const landFor = (line, asks, cards = []) => {
  const shown = new Set(cards.filter((c) => c.col === "land").map((c) => prRef(c.pr)));
  return asks.filter((a) => askOf(line, cards, a) && !(a.prs?.length && a.prs.every((p) => shown.has(`${p.repo}#${p.pr}`))));
};

// a landing ask shows in its task's Needs you; only one no open task holds stays apart
export const orphanLands = (tasks, asks) => asks.filter((a) => !tasks.some((t) => askOf(t.line, t.cards, a)));

// the PRs Land lands, in the batch's order: not landed, not held
export const landSteps = (ask, views) => ask.prs.filter((p) => !["landed", "held"].includes(prStatus(p, views[`${p.repo}#${p.pr}`])[0]));

// the landing hook's refusal for want of the lead's review record (rule 7), as {pr, head}; null for any other refusal
export function recordRefusal(why) {
  const m = String(why ?? "").match(/no merge-ok record for PR #(\d+) at ([0-9a-f]{40})/);
  return m ? { pr: Number(m[1]), head: m[2] } : null;
}

// the clock for PRs that wait on the lead's review record: one entry each ("land:<ref>"), kept while the record wait is for the same
// head; the lead of the task that holds the ask is told once, when it can take a line
export function recordClock({ records = {}, asks = [], tasks = [], terms = {}, prev = {}, at }) {
  const clock = {}, wake = [], by = {};
  for (const [ref, r] of Object.entries(records)) {
    const k = `land:${ref}`, e = prev[k];
    clock[k] = e?.head === r.head ? e : { why: "record", pr: ref, head: r.head, since: at, told: null, said: {} };
    const a = asks.find((x) => x.id === r.ask), t = a && tasks.find((x) => askOf(x.line, x.cards, a));
    if (t && !clock[k].told) (by[t.id] ??= { t, keys: [] }).keys.push(k);
  }
  for (const { t, keys } of Object.values(by)) {
    if (!leadCanTake(terms[t.lead?.terminal])) continue;
    const line = (k) => { const r = records[k.slice(5)], ref = k.slice(5);
      return `Write the review record for ${ref} at ${r.head} after a fresh review: work merge-ok write ${r.repo} ${r.pr} --head ${r.head} --verify <line> --verifier met --review ok. The owner's Merge is already recorded; the board lands it once the record exists.`; };
    wake.push({ task: t.id, keys, text: `Board: ${keys.map(line).join(" ")}` });
  }
  return { clock, wake };
}

// what the landing hook reads on stdin, for the one command the board will run
export const hookInput = (repo, n, head, cwd) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd,
  tool_input: { command: `gh pr merge ${n} --squash --match-head-commit ${head} -R ${repo} --delete-branch` } });

export function hookVerdict(stdout) {
  let o; try { o = JSON.parse(stdout)?.hookSpecificOutput; } catch {}
  if (!o) return { ok: false, why: "the landing hook gave no verdict" };
  return { ok: o.permissionDecision === "allow", why: String(o.permissionDecisionReason ?? "").replace(/^merge-green: /, "") };
}

// Land, for the desk board and the phone page (kuchbhi#1435): record the owner's Merge answer (if not yet), then each PR in the
// batch's order: read it from GitHub again, ask the landing hook, land, record. The first refusal or failure stops the chain;
// the ask stays, so Land tries again. exec(cmd, args) -> {code, stdout, stderr}; say(msg) reports each step.
const LAND_NOTE = "The task board lands these PRs now, in order; do not land them yourself. Do the after-landing steps once they have landed.";
export async function land(a, views, { exec, hook, cwd, say = () => {} }) {
  const ask = (args) => exec("work", ["ask", ...args]).catch((e) => ({ code: 1, stderr: String(e) }));
  const last = (r) => String(r?.stderr ?? "").trim().split("\n").pop();
  const done = (ok, msg) => { say(msg); return { ok, msg }; };
  if (a.state === "waiting") {
    const r = await ask(["answer", a.id, "--key", "a", "--by", "owner", "--via", "screen", "--note", LAND_NOTE]);
    if (r?.code !== 0) return done(false, `not landed: ${last(r)}`);
  }
  for (const p of landSteps(a, views)) {
    const ref = `${p.repo}#${p.pr}`, now = async () => { const v = await exec("gh", ["pr", "view", String(p.pr), "-R", p.repo, "--json", "headRefOid,state"]).catch(() => null);
      try { return JSON.parse(v.stdout); } catch { return null; } };
    const record = async () => { const r = await ask(["progress", a.id, "--pr", ref, "--state", "landed"]);
      if (r?.code !== 0) { done(false, `${ref} landed, but the ask did not record it: ${last(r)}`); return false; } say(`landed ${ref}`); return true; };
    const fail = async (why) => { await ask(["progress", a.id, "--pr", ref, "--state", "failed", "--reason", why]); return done(false, `${ref} not landed: ${why}`); };
    const pr = await now();
    if (!pr?.headRefOid) return done(false, `not landed: could not read ${ref} from GitHub`);
    if (pr.state === "MERGED") { if (!(await record())) return { ok: false, msg: `${ref} landed, but the ask did not record it` }; continue; } // landed elsewhere since the last read
    // the hook may accept a new head with the same diff; the owner approved this head only
    if (pr.headRefOid !== p.head) return fail("new commits since the ask; the lead has to ask again");
    const h = await exec("sh", ["-c", 'printf %s "$1" | bash "$2"', "sh", hookInput(p.repo, p.pr, pr.headRefOid, cwd), hook]).catch(() => null);
    const verdict = hookVerdict(h?.stdout ?? "");
    // only the lead's review record is missing: the owner's Merge stays and nothing failed; the board lands it once the record exists
    const rr = !verdict.ok && recordRefusal(verdict.why);
    if (rr && rr.pr === Number(p.pr) && rr.head === pr.headRefOid)
      return { ...done(false, `${ref}: waiting on the lead's review record`), record: { ref, repo: p.repo, pr: Number(p.pr), head: pr.headRefOid } };
    if (!verdict.ok) return fail(verdict.why);
    const m = await exec("gh", ["pr", "merge", String(p.pr), "--squash", "--match-head-commit", pr.headRefOid, "-R", p.repo, "--delete-branch"]).catch((e) => ({ code: 1, stderr: String(e) }));
    // a failed call whose PR GitHub shows merged anyway (someone else landed it) is a landing, not a failure
    if (m?.code !== 0 && (await now())?.state !== "MERGED") return fail(last(m) || "gh did not land it");
    if (!(await record())) return { ok: false, msg: `${ref} landed, but the ask did not record it` };
  }
  return done(true, a.after_landing?.length ? `landed. Next: ${a.after_landing.join("; ")}` : "landed");
}

// Land on a card only the owner may land (kuchbhi#1474): the landing ask the lead would raise for this PR and head (or the open
// one), answered Merge by the owner, then the same chain as a landing ask. hold = the owner's reason: Hold instead, and the card
// is told why. f = the PR's facts from the web server.
const ASK_SH = 'f=$(mktemp) || exit 1; printf "%s\\n" "$1" > "$f"; shift; work "$@" --file "$f"; r=$?; rm -f "$f"; exit $r';
export async function landCard(t, c, f, { exec, hook, cwd, say = () => {}, hold = null }) {
  const ref = prRef(c.pr), epic = taskEpic(t.line), last = (r) => String(r?.stderr ?? "").trim().split("\n").pop();
  if (!ref || !f?.head) return { ok: false, msg: "not landed: the board has not read this PR yet" };
  if (!epic) return { ok: false, msg: "not landed: the task's line names no epic (owner/repo#N)" };
  const [repo, n] = ref.split("#");
  let open = []; try { open = JSON.parse((await exec("work", ["ask", "open", "--kind", "merge"])).stdout); } catch {}
  // only an ask for this one PR: answering the lead's batch would approve and land its other PRs too
  let a = (Array.isArray(open) ? open : []).find((x) => ["waiting", "approved"].includes(x.state) && x.prs.length === 1 && x.prs.some((p) => `${p.repo}#${p.pr}` === ref && p.head === f.head));
  if (!a) {
    const q = `1. Land ${ref} (${c.title})?\n   a) Merge => The board lands it now\n   b) Hold => It stays open and the card is told why`;
    const r = await exec("sh", ["-c", ASK_SH, "sh", q, "ask", "ask", c.issue ?? epic, "--role", "lead", "--kind", "merge", "--epic", epic, "--pr", ref, "--head", f.head,
      "--title", `Land ${c.title} (${ref})`, "--today", `${ref} is green and only you may land it.`, "--after", "The board lands it through the landing hook.",
      "--checked", `Checks passed on ${f.head.slice(0, 7)}; the landing hook says only the owner lands it.`, "--why-you", f.ownerWhy ? `${f.ownerWhy}.` : "The landing hook says only the owner lands it.",
      "--batch-key", `merge:${epic}`]).catch((e) => ({ code: 1, stderr: String(e) }));
    const id = String(r?.stdout ?? "").trim().split("\n").pop();
    if (r?.code !== 0 || !id) return { ok: false, msg: `not landed: the landing ask was not raised: ${last(r)}` };
    a = { id, title: `Land ${c.title} (${ref})`, state: "waiting", after_landing: [], prs: [{ id, repo, pr: Number(n), head: f.head, key: null, progress: null }] };
  }
  if (hold) {
    // the owner's Merge is recorded already and the hook honours it, so a Hold here would not hold anything
    if (a.state !== "waiting") return { ok: false, msg: `not held: you already approved ${ref}; it lands as approved` };
    hold = String(hold).slice(0, 4000);
    const r = await exec("work", ["ask", "answer", a.id, "--key", "b", "--by", "owner", "--via", "screen", "--note", hold]).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r?.code !== 0) return { ok: false, msg: `not held: ${last(r)}` };
    await exec("work", ["task", "send", t.id, c.id, `The owner held PR ${ref}: ${hold}`]).catch(() => null);
    say(`held ${ref}`); return { ok: true, msg: `held ${ref}` };
  }
  return land(a, { [ref]: { state: "OPEN", headRefOid: f.head } }, { exec, hook, cwd, say });
}

// the selected card as {col, row} over the columns' card counts; col -1 is the lead strip
export function moveSel(counts, cur, dir) {
  const filled = counts.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0);
  if (!cur) return counts[2] > 0 ? { col: 2, row: 0 } : filled.length ? { col: filled[0], row: 0 } : { col: -1, row: 0 };
  if (cur.col === -1) return dir === "down" && filled.length ? { col: filled[0], row: 0 } : cur;
  if (!counts[cur.col]) return moveSel(counts, null, dir);
  const row = Math.min(cur.row, counts[cur.col] - 1);
  if (dir === "down") return { col: cur.col, row: Math.min(row + 1, counts[cur.col] - 1) };
  if (dir === "up") return row === 0 ? { col: -1, row: 0 } : { col: cur.col, row: row - 1 };
  const next = dir === "right" ? filled.find((i) => i > cur.col) : [...filled].reverse().find((i) => i < cur.col);
  return next === undefined ? { col: cur.col, row } : { col: next, row: Math.min(row, counts[next] - 1) };
}

// where the card with this id sits now, as {col, row} over each column's card ids; null when it is gone
export function findSel(ids, id) {
  if (!id) return null;
  for (let col = 0; col < ids.length; col++) { const row = ids[col].indexOf(id); if (row >= 0) return { col, row }; }
  return null;
}

// clicking the board itself: the card selected last on this task while it is still there, else the lead
export const clickSel = (last, ids) => (last && last !== "@lead" && findSel(ids, last) ? last : "@lead");

// a button label split as [before, the key's letter, after, key shown apart]: the letter is marked, or the key is added
export function keyMark(label, key) {
  const i = key ? label.toLowerCase().indexOf(key.toLowerCase()) : -1;
  if (!key) return [label, "", "", ""];
  return i < 0 ? [label, "", "", key] : [label.slice(0, i), label[i], label.slice(i + 1), ""];
}

// archived and stopped tasks, newest first; closedAt is when task.sh closed it, else the last decision, else when it started
export function closedTasks(list) {
  const last = (t) => [...(t.lead?.decisions ?? []), ...(t.cards ?? []).flatMap((c) => c.decisions ?? [])].map((d) => d.at).sort().pop() ?? "";
  return (list ?? []).filter((t) => t.state === "closed" || t.state === "stopped").map((t) => ({ ...t, closedAt: t.closed ?? (last(t) || t.created) ?? "" }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt));
}

// what the owner decided on a card, one line each, oldest first
export function decisionLines(card) {
  return (card?.decisions ?? []).map((d) => {
    const m = String(d.answer).match(/^(approved|declined)(?:: (.*))?$/);
    return m ? `${d.kind}: ${m[1]}${m[2] ? `, ${m[2]}` : ""}` : `Q: ${headline(d.text)} → ${d.answer}`;
  });
}

// a question gate's questions (kuchbhi#1469): how many wait, of how many, and the index of the first that waits;
// null for a gate without questions
export function questionsLeft(g) {
  const qs = g?.questions;
  if (!Array.isArray(qs) || !qs.length) return null;
  const open = qs.map((q, i) => (q.pick == null ? i : -1)).filter((i) => i >= 0);
  return { left: open.length, total: qs.length, next: open.length ? open[0] : -1 };
}

// the task command that answers a gate: one question by its index (typed text goes to the first that waits), or the
// whole gate when it has no questions. --at names the gate the owner saw, so a stale tap never answers a newer one
export function answerArgs(task, card, g, text, i) {
  const ql = questionsLeft(g);
  if (!ql) return ["answer", task, card, text];
  return ["answer", task, card, "--q", String((i ?? ql.next) + 1), "--at", g.at, text];
}

// Owner presence (kuchbhi#1518): the owner sets Available or Away, with an optional end time, in one file next to the task files
// (task presence). Away holds only while its end time is ahead, worked out on every read, so it lapses with no timer and with no
// server; an Away that lapsed is the last away period, which the summary on the return covers.
export function presenceOf(f, now = Date.now()) {
  if (!f?.mode) return { mode: "available", until: null, at: null, last_away: null };
  const u = f.until ?? null;
  if (f.mode === "away" && (!u || Date.parse(u) > now)) return { mode: "away", until: u, at: f.at ?? null, last_away: f.last_away ?? null };
  if (f.mode === "away") return { mode: "available", until: null, at: u, last_away: { from: f.at, to: u } };
  return { mode: "available", until: null, at: f.at ?? null, last_away: f.last_away ?? null };
}
const hhmm = (s) => { const d = new Date(s); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
export const ownerLine = (p) => (p?.mode === "away" ? `Owner: Away${p.until ? ` until ${hhmm(p.until)}` : ""}` : "Owner: Available");
// every board message to a lead starts with the mode, so a lead never relies on the one line that told it of a change
export const withOwner = (text, p) => `${ownerLine(p)}. ${text}`;
// the same for a message the owner sends the lead from the desk or the phone; an answer and a card's message go as typed
export const leadArgs = (args, p) => (args?.[0] === "send" && args[2] === "lead" ? [...args.slice(0, 3), withOwner(args[3], p), ...args.slice(4)] : args);

const AWAY_RULES = "Keep working. Take owner-gated work up to the owner's one step (a single decision or action: Land, Approve or an answer), then do work that finishes without them. Guess only where it is cheap to undo, and store the guess with task card guess. At most 3 items per task wait on the owner; at 3, start only work that finishes without them. When the epic's Ready cards run out, stop starting cards; the owner's summary covers the rest. Prod, money and anything customers see wait for the owner.";
const presenceKey = (p) => `${p.mode}@${p.until ?? ""}`;
// one line to each open task's lead when the mode changes (said: what each task's lead was last told). The first look, and a task
// first seen later, tell nobody: a lead reads the mode with task mine when it starts. A busy lead is told on a later pass.
export function presenceTells({ tasks, terms = {}, said, p }) {
  // out keeps open lead tasks only, so a closed task's entry leaves the file
  const key = presenceKey(p), out = {}, tell = [];
  // an ask's session answers one question; it leads nothing, so it is not told
  for (const t of tasks.filter((x) => x.kind !== "ask")) {
    if (!said || !(t.id in said)) { out[t.id] = key; continue; }
    out[t.id] = said[t.id];
    if (said[t.id] === key || !leadCanTake(terms[t.lead?.terminal])) continue;
    tell.push({ task: t.id, text: p.mode === "away" ? `${ownerLine(p)}. ${AWAY_RULES}` : `${ownerLine(p)}. Ask as usual; what waits on you is on the board.` });
    out[t.id] = key;
  }
  return { tell, said: out };
}

// what waits on the owner in a task: open gates (a card's or the lead's) and landing asks; an ask counts once, with the cards it
// unblocks under it, and a Land card counts on its own only when no ask names its PR
export function ownerItems(task, g, asks = []) {
  const all = Object.values(g).flat(), items = [];
  const mine = asks.filter((a) => askOf(task.line, task.cards, a)), named = new Set(mine.flatMap((a) => (a.prs ?? []).map((p) => `${p.repo}#${p.pr}`)));
  if (task.lead?.gate) items.push({ kind: "gate", id: "lead", title: task.kind === "ask" ? task.line : "Lead", gate: task.lead.gate });
  // a card whose PR an ask names waits on that ask: it counts there, not again for its own gate
  for (const c of all) if (c.id !== "lead" && c.gate && !named.has(prRef(c.pr))) items.push({ kind: "gate", id: c.id, title: c.title, gate: c.gate });
  for (const a of mine) items.push({ kind: "ask", id: a.id, title: a.title, cards: all.filter((c) => c.pr && (a.prs ?? []).some((p) => `${p.repo}#${p.pr}` === prRef(c.pr))).map((c) => c.id) });
  for (const c of all) if (c.col === "land" && !named.has(prRef(c.pr))) items.push({ kind: "land", id: c.id, title: c.title });
  return items;
}
export const OWNER_CAP = 3;
export const capLine = (items, p) => (p?.mode !== "away" || !items.length ? null
  : `Waiting on you: ${items.length} of ${OWNER_CAP}${items.length >= OWNER_CAP ? " · new work starts only if it finishes without you" : ""}`);

// while Away, the cards the board saw land (turn done) or parked, by their column change; a new away period starts a new log
export function awayLog(prev, cols, prevCols, p, at) {
  if (p?.mode !== "away") return prev ?? null;
  const log = prev?.from === p.at ? { from: prev.from, done: { ...prev.done }, parked: { ...prev.parked } } : { from: p.at, done: {}, parked: {} };
  for (const [k, col] of Object.entries(cols)) {
    if (!prevCols || prevCols[k] === col) continue;
    if (col === "done" && !log.done[k]) log.done[k] = at;
    if (col === "parked" && !log.parked[k]) log.parked[k] = at;
  }
  return log;
}

// the summary on the return, per task, from board facts only: what waits on the owner, how many checks wait in Needs you,
// what landed and what was parked (the away log)
export function awaySummary(task, g, asks, log, period) {
  const from = period?.from ?? "", to = period?.to ?? "￿", by = (k) => task.cards.find((c) => `${task.id}/${c.id}` === k);
  const mineOf = (m) => Object.keys(m ?? {}).filter((k) => k.startsWith(`${task.id}/`)).map(by).filter(Boolean);
  return { from: period?.from ?? null, to: period?.to ?? null, waits: ownerItems(task, g, asks),
    checks: checkItems(task).length,
    landed: log?.from === period?.from ? mineOf(log.done).map((c) => ({ card: c.id, title: c.title, pr: c.pr ? `#${c.pr.split("/").pop()}` : null })) : [],
    parked: log?.from === period?.from ? mineOf(log.parked).map((c) => ({ card: c.id, title: c.title, note: c.note ?? null })) : [] };
}

// the Until menu, in local time; each until is a UTC time to the second, as task presence takes it
const isoS = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
export function untilOptions(now = Date.now()) {
  const d = new Date(now), at = (day, h) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, h, 0, 0);
  const six = at(0, 18), two = new Date(Math.floor((now + 2 * 3600_000) / 60_000) * 60_000);
  return [{ label: "No end time", until: null }, { label: "In 2 hours", until: isoS(two) },
    ...(six.getTime() > now ? [{ label: "Until 18:00", until: isoS(six) }] : []), { label: "Tomorrow 09:00", until: isoS(at(1, 9)) }];
}

const openGuesses = (c) => (c?.guesses ?? []).filter((x) => !x.check);
export const guessChip = (c) => { const g = openGuesses(c).at(-1); return g ? `guess: ${g.text}` : null; };

// a card's guesses the owner has not answered are one check in Needs you, whatever the card's state (kuchbhi#1546); numbered
// as task card check quotes them to the lead. Checks never block work and never count toward the Away cap (ownerItems).
export const checkItems = (task) => (task.cards ?? []).filter((c) => openGuesses(c).length).map((c) => ({ kind: "check", id: c.id, title: c.title,
  state: c.state ?? null, issue: c.issue ?? null, pr: c.pr ?? null, note: c.note ?? null, guesses: openGuesses(c).map((x, i) => ({ n: i + 1, text: x.text, at: x.at })),
  upto: openGuesses(c).map((x) => x.at).sort().at(-1) }));
