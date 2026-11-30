import { randomUUID } from "node:crypto";
import { addFingerprints, compareFindings, describe, hasOpenHigh } from "./fingerprints.js";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const JS_RE = /\.(js|jsx|mjs|cjs)$/i;
const MAX_FILES = 100;
const MAX_COMMENTS = 50;
const DAY = 86400;
const SEVERITY_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 };

export function validateJob(job) {
  if (!job || typeof job !== "object") throw new Error("job must be an object");
  if (!REPO_RE.test(job.repo || "")) throw new Error("bad repo");
  if (!Number.isInteger(job.pr)) throw new Error("bad pr");
  if (!SHA_RE.test(job.headSha || "")) throw new Error("bad headSha");
  if (!job.deliveryId || typeof job.deliveryId !== "string") throw new Error("bad deliveryId");
}

export function toFindings(path, vulnerabilities) {
  const seen = new Set();
  const out = [];
  for (const v of vulnerabilities || []) {
    const key = `${path}|${v.id}|${v.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ruleId: v.id, name: v.name, severity: String(v.severity || "").toUpperCase(),
      file: path, line: v.line, column: v.column, evidence: v.evidence, message: v.message,
    });
  }
  return out;
}

// S2-4: files whose findings are all gone: deleted files, and the old path of renamed files
function goneFiles(changed) {
  return changed
    .flatMap((f) => (f.status === "removed" ? [f.filename] : f.status === "renamed" && f.previous_filename ? [f.previous_filename] : []))
    .filter((p) => JS_RE.test(p));
}

export async function processJob(job, deps) {
  validateJob(job);
  const { store, github, scanner, notifier } = deps;
  // S2-4: optional, so older tests without a Findings store still run (every finding is then new)
  const findingsStore = deps.findings;
  const now = deps.now ? deps.now() : Math.floor(Date.now() / 1000);

  const claim = await store.claimDelivery(job.deliveryId, now);
  if (!claim.claimed) return { skipped: true };
  const scanId = claim.scanId;
  const scanTime = claim.scanTime;

  const changed = await github.listChangedFiles(job.repo, job.pr);
  const files = changed
    .filter((f) => f.status !== "removed" && JS_RE.test(f.filename))
    .slice(0, MAX_FILES);

  const findings = [];
  const contents = {};
  for (const f of files) {
    const code = await github.getFile(job.repo, f.filename, job.headSha);
    contents[f.filename] = code;
    const res = await scanner.scanCode(code);
    findings.push(...toFindings(f.filename, res.vulnerabilities));
  }

  // S2-4: compare with the findings that were open before, for the scanned and removed files
  const current = addFingerprints(findings, contents);
  const previous = findingsStore
    ? await findingsStore.openFor(job.repo, [...files.map((f) => f.filename), ...goneFiles(changed)])
    : [];
  const changes = compareFindings(current, previous);
  const summary = { new: changes.newFindings.length, existing: changes.existing.length, fixed: changes.fixed.length };

  const count = (s) => current.filter((x) => x.severity === s).length;
  const counts = { HIGH: count("HIGH"), MEDIUM: count("MEDIUM"), LOW: count("LOW") };
  const status = hasOpenHigh(changes) ? "fail" : "pass";
  const reportKey = `reports/${job.repo}/${scanId}.json`;

  await store.putReport(reportKey, {
    scanId, repo: job.repo, pr: job.pr, sha: job.headSha, status, counts, summary,
    filesScanned: files.map((f) => f.filename), findings: current,
    newKeys: changes.newFindings.map((f) => f.findingKey),
    fixed: changes.fixed.map((f) => ({ findingKey: f.findingKey, ruleId: f.ruleId, severity: f.severity, file: f.file })),
  });
  await store.putScan({
    repo: job.repo, scanKey: `${scanTime}#${scanId}`, scanId, scanTime,
    repoPr: `${job.repo}#${job.pr}`, type: "SAST", pr: job.pr, sha: job.headSha,
    status, counts, summary, reportKey, deliveryId: job.deliveryId, ttl: now + 90 * DAY,
  });

  // S2-4: comment only on new findings, HIGH first. Existing ones were commented on before.
  const comments = [...changes.newFindings]
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3))
    .slice(0, MAX_COMMENTS)
    .map((x) => ({ path: x.file, line: x.line, body: `**${x.name}** (${x.severity}): ${x.message}` }));
  await notifier.notify({
    repo: job.repo, pr: job.pr, sha: job.headSha, context: "safemerge/sast",
    state: status === "fail" ? "failure" : "success",
    description: describe(changes),
    targetUrl: deps.dashboardUrl || undefined, comments,
  });

  // S2-4: record the new state only after the status is posted. If the notifier fails and the
  // job is retried, the retry still sees these findings as new and posts the comments again.
  if (findingsStore) {
    await findingsStore.markOpen(job.repo, current, job.headSha, now);
    await findingsStore.markFixed(job.repo, changes.fixed, job.headSha, now);
  }

  await store.markDone(job.deliveryId);
  return { skipped: false, scanId, status, counts, summary };
}
