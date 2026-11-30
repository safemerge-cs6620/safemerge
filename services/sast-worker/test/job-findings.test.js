// S2-4: processJob with a Findings store: new vs existing vs fixed
import { test } from "node:test";
import assert from "node:assert/strict";
import { processJob } from "../src/job.js";
import { addFingerprints } from "../src/fingerprints.js";

const SHA = "b".repeat(40);
const job = () => ({ repo: "o/r", pr: 9, headSha: SHA, deliveryId: "d9" });
const V = (id, sev, line = 1) => ({ id, name: id, severity: sev, line, column: 1, evidence: "x", message: "m" });

// The fake GitHub returns each file's path as its content, like job.test.js does
const openItem = (ruleId, file, severity = "HIGH") =>
  addFingerprints([{ ruleId, file, line: 1, severity }], { [file]: file })[0];

function setup({ changed, vulns = {}, open = [], notifyFails = false }) {
  const log = { notified: [], scans: [], openFor: [], markedOpen: [], markedFixed: [], done: [] };
  const deps = {
    now: () => 2000,
    store: {
      async claimDelivery() { return { claimed: true, scanId: "s1", scanTime: "T1" }; },
      async markDone(id) { log.done.push(id); },
      async putScan(i) { log.scans.push(i); },
      async putReport() {},
    },
    github: {
      async listChangedFiles() { return changed; },
      async getFile(_r, p) { return p; },
    },
    scanner: { async scanCode(code) { return { vulnerabilities: vulns[code] || [] }; } },
    notifier: { async notify(p) { if (notifyFails) throw new Error("boom"); log.notified.push(p); } },
    findings: {
      async openFor(_repo, files) { log.openFor.push(files); return open.filter((o) => files.includes(o.file)); },
      async markOpen(_repo, list) { log.markedOpen.push(...list); },
      async markFixed(_repo, list) { log.markedFixed.push(...list); },
    },
  };
  return { deps, log };
}

test("an existing finding is not commented again; only the new one is", async () => {
  const { deps, log } = setup({
    changed: [{ filename: "a.js", status: "modified" }],
    vulns: { "a.js": [V("OLD", "HIGH"), V("NEW", "HIGH")] },
    open: [openItem("OLD", "a.js")],
  });
  const r = await processJob(job(), deps);
  const n = log.notified[0];
  assert.equal(n.state, "failure");
  assert.equal(n.description, "1 new HIGH, 1 existing HIGH");
  assert.deepEqual(n.comments.map((c) => c.body.split("**")[1]), ["NEW"]);
  assert.deepEqual(r.summary, { new: 1, existing: 1, fixed: 0 });
  assert.equal(log.markedOpen.length, 2);
  assert.deepEqual(log.scans[0].summary, { new: 1, existing: 1, fixed: 0 });
});

test("a fixed HIGH is reported and the scan passes", async () => {
  const { deps, log } = setup({
    changed: [{ filename: "a.js", status: "modified" }],
    open: [openItem("GONE", "a.js")],
  });
  const r = await processJob(job(), deps);
  assert.equal(log.notified[0].state, "success");
  assert.equal(log.notified[0].description, "1 fixed");
  assert.equal(r.status, "pass");
  assert.deepEqual(log.markedFixed.map((f) => f.ruleId), ["GONE"]);
});

test("findings in deleted files and the old path of renamed files are fixed", async () => {
  const { deps, log } = setup({
    changed: [
      { filename: "c.js", status: "removed" },
      { filename: "new.js", status: "renamed", previous_filename: "old.js" },
    ],
    open: [openItem("R1", "c.js"), openItem("R2", "old.js")],
  });
  await processJob(job(), deps);
  assert.deepEqual([...log.openFor[0]].sort(), ["c.js", "new.js", "old.js"]);
  assert.deepEqual(log.markedFixed.map((f) => f.file).sort(), ["c.js", "old.js"]);
  assert.equal(log.notified[0].description, "2 fixed");
});

test("a new MEDIUM gets a comment but does not fail the scan", async () => {
  const { deps, log } = setup({
    changed: [{ filename: "a.js", status: "added" }],
    vulns: { "a.js": [V("WEAK", "MEDIUM")] },
  });
  await processJob(job(), deps);
  assert.equal(log.notified[0].state, "success");
  assert.equal(log.notified[0].comments.length, 1);
  assert.equal(log.notified[0].description, "1 new MEDIUM/LOW");
});

test("if the notifier fails, the Findings table is not updated, so a retry still sees new findings", async () => {
  const { deps, log } = setup({
    changed: [{ filename: "a.js", status: "added" }],
    vulns: { "a.js": [V("NEW", "HIGH")] },
    notifyFails: true,
  });
  await assert.rejects(processJob(job(), deps));
  assert.equal(log.markedOpen.length, 0);
  assert.equal(log.markedFixed.length, 0);
  assert.deepEqual(log.done, []);
});
