import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const TABLE = process.env.SCANS_TABLE;
const BUCKET = process.env.REPORTS_BUCKET;
const URL_TTL_SECONDS = 900; // 15-minute pre-signed report links
const DAY_MS = 86400000;
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const SCAN_ID = /^[A-Za-z0-9-]{1,64}$/;

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

export function parseDays(value) {
  const days = Number(value ?? 30);
  return Number.isInteger(days) && days >= 1 && days <= 90 ? days : null;
}

export function sinceIso(days, now = Date.now()) {
  return new Date(now - days * DAY_MS).toISOString();
}

// Severity counts HIGH/MEDIUM/LOW (the scan record format), top-level or under counts or summary.
// Lowercase is still read, for older records.
export function counts(item) {
  const src = item.counts || item.summary || item;
  const n = (upper, lower) => Number(src[upper] ?? src[lower] ?? 0);
  return { HIGH: n('HIGH', 'high'), MEDIUM: n('MEDIUM', 'medium'), LOW: n('LOW', 'low') };
}

// Hide table keys from the response, and say whether a report exists.
function publicScan(item) {
  const { repo, scanKey, repoPr, ttl, reportKey, deliveryId, ...rest } = item;
  const [timeFromKey, idFromKey] = (scanKey || '').split('#');
  return {
    ...rest,
    scanId: item.scanId || idFromKey,
    scanTime: item.scanTime || timeFromKey,
    counts: counts(item),
    hasReport: Boolean(reportKey),
  };
}

// One row per day, oldest first, for the trend chart.
export function dailyTrends(items) {
  const byDay = new Map();
  for (const item of items) {
    const day = (item.scanTime || item.scanKey || '').slice(0, 10);
    const row = byDay.get(day) || { day, scans: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    const c = counts(item);
    row.scans += 1;
    row.HIGH += c.HIGH;
    row.MEDIUM += c.MEDIUM;
    row.LOW += c.LOW;
    byDay.set(day, row);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

async function queryAll(params, max) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await ddb.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    items.push(...res.Items);
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey && items.length < max);
  return items.slice(0, max);
}

async function recentScans(repo, days, type) {
  const items = await queryAll({
    TableName: TABLE,
    // Sort key is scanTime#scanId, so ">= since" returns exactly the last N days.
    KeyConditionExpression: 'repo = :r AND scanKey >= :since',
    ExpressionAttributeValues: { ':r': repo, ':since': sinceIso(days) },
    ScanIndexForward: false,
  }, 1000);
  return type ? items.filter((i) => String(i.type || '').toLowerCase() === type) : items;
}

export const handler = async (event) => {
  try {
    const parts = (event.rawPath || '').split('/').filter(Boolean);
    const q = event.queryStringParameters || {};
    if (parts[0] !== 'api' || parts[1] !== 'repos' || parts.length < 5) return json(404, { error: 'not found' });

    const [, , owner, name, ...rest] = parts;
    if (!NAME.test(owner) || !NAME.test(name)) return json(400, { error: 'invalid repo' });
    const repo = `${owner}/${name}`;

    // GET /api/repos/{owner}/{repo}/scans?days=30&type=sast
    // GET /api/repos/{owner}/{repo}/trends?days=30&type=sast
    if (rest.length === 1 && (rest[0] === 'scans' || rest[0] === 'trends')) {
      const days = parseDays(q.days);
      if (!days) return json(400, { error: 'days must be a whole number from 1 to 90' });
      if (q.type && !['sast', 'pentest'].includes(q.type.toLowerCase())) return json(400, { error: 'type must be sast or pentest' });
      const items = await recentScans(repo, days, q.type?.toLowerCase());
      if (rest[0] === 'scans') return json(200, { repo, days, count: items.length, scans: items.map(publicScan) });
      return json(200, { repo, days, trends: dailyTrends(items) });
    }

    // GET /api/repos/{owner}/{repo}/prs/{pr}/scans
    if (rest.length === 3 && rest[0] === 'prs' && rest[2] === 'scans') {
      const pr = Number(rest[1]);
      if (!Number.isInteger(pr) || pr < 1) return json(400, { error: 'invalid pr' });
      const items = await queryAll({
        TableName: TABLE,
        IndexName: 'byPr',
        KeyConditionExpression: 'repoPr = :p',
        ExpressionAttributeValues: { ':p': `${repo}#${pr}` },
        ScanIndexForward: false,
      }, 200);
      return json(200, { repo, pr, count: items.length, scans: items.map(publicScan) });
    }

    // GET /api/repos/{owner}/{repo}/scans/{scanId}/report
    if (rest.length === 3 && rest[0] === 'scans' && rest[2] === 'report') {
      const scanId = rest[1];
      if (!SCAN_ID.test(scanId)) return json(400, { error: 'invalid scanId' });
      const key = `reports/${repo}/${scanId}.json`; // path agreed in docs/DESIGN.md
      try {
        await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
      } catch (err) {
        if (err.$metadata?.httpStatusCode === 404 || err.name === 'NotFound') return json(404, { error: 'report not found' });
        throw err;
      }
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: URL_TTL_SECONDS });
      return json(200, { scanId, url, expiresInSeconds: URL_TTL_SECONDS });
    }

    return json(404, { error: 'not found' });
  } catch (err) {
    console.error('dashboard api error', err);
    return json(500, { error: 'internal error' });
  }
};
