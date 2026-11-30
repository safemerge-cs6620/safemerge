// S2-4: fingerprints for SAST findings, so each scan can report what is new and what was fixed.
// A fingerprint is a hash of the rule, the file path, and the normalized code line.
// The line number is left out on purpose: code that only moves up or down is not reported as new.
import { createHash } from 'node:crypto';

// Trim, and collapse runs of whitespace, so re-indenting a line keeps its fingerprint
export function normalizeLine(line) {
  return String(line ?? '').trim().replace(/\s+/g, ' ');
}

export function fingerprint(ruleId, file, codeLine) {
  return createHash('sha256')
    .update(`${ruleId}\n${file}\n${normalizeLine(codeLine)}`)
    .digest('hex')
    .slice(0, 32);
}

// Adds codeLine, fingerprint, and findingKey (the Findings table sort key) to each finding,
// using the scanned file contents. If one rule matches identical lines in the same file,
// they share a fingerprint and count once.
export function addFingerprints(findings, contents) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    const lines = String(contents[f.file] ?? '').split('\n');
    const codeLine = lines[(Number(f.line) || 1) - 1] ?? f.evidence ?? '';
    const fp = fingerprint(f.ruleId, f.file, codeLine);
    const findingKey = `${f.file}#${fp}`;
    if (seen.has(findingKey)) continue;
    seen.add(findingKey);
    out.push({ ...f, codeLine: normalizeLine(codeLine), fingerprint: fp, findingKey });
  }
  return out;
}

// Compares this scan with the findings that were open before, for the same files.
//   current:  this scan's findings (with findingKey)
//   previous: Findings items with status "open" for the scanned and removed files
// A previous finding that is not in this scan is fixed (including every finding in a removed file).
export function compareFindings(current, previous) {
  const openKeys = new Set(previous.map((p) => p.findingKey));
  const currentKeys = new Set(current.map((c) => c.findingKey));
  return {
    newFindings: current.filter((c) => !openKeys.has(c.findingKey)),
    existing: current.filter((c) => openKeys.has(c.findingKey)),
    fixed: previous.filter((p) => !currentKeys.has(p.findingKey)),
  };
}

// The commit status description, for example "2 new HIGH, 1 existing HIGH, 3 fixed"
export function describe({ newFindings, existing, fixed }) {
  const high = (list) => list.filter((f) => f.severity === 'HIGH').length;
  const newHigh = high(newFindings);
  const existingHigh = high(existing);
  const newOther = newFindings.length - newHigh;
  const parts = [];
  if (newHigh) parts.push(`${newHigh} new HIGH`);
  if (existingHigh) parts.push(`${existingHigh} existing HIGH`);
  if (newOther) parts.push(`${newOther} new MEDIUM/LOW`);
  if (fixed.length) parts.push(`${fixed.length} fixed`);
  return parts.length ? parts.join(', ') : 'No findings in the changed files';
}

// The scan fails while any HIGH finding is open in the changed files, new or existing
export function hasOpenHigh({ newFindings, existing }) {
  return [...newFindings, ...existing].some((f) => f.severity === 'HIGH');
}
