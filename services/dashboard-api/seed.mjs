// Dev only: loads sample scans and reports. Usage: node seed.mjs <scans-table> <reports-bucket>
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID, randomBytes } from 'node:crypto';

const [table, bucket] = process.argv.slice(2);
if (!table || !bucket) {
  console.error('Usage: node seed.mjs <scans-table> <reports-bucket>');
  process.exit(1);
}
const REPO = 'safemerge-cs6620/safemerge-demo-api';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));
const s3 = new S3Client({ region: 'us-east-1' });
const now = Date.now();
const items = [];

for (let i = 0; i < 40; i++) {
  const scanTime = new Date(now - Math.floor((i / 40) * 29 * 86400000) - 3600000).toISOString();
  const scanId = randomUUID();
  const type = i % 5 === 0 ? 'PENTEST' : 'SAST';
  const high = i % 4 === 0 ? 0 : (i % 3) + 1;
  const medium = (i * 3) % 5;
  const low = i % 2;
  const item = {
    repo: REPO, scanKey: `${scanTime}#${scanId}`, scanTime, scanId, type,
    sha: randomBytes(20).toString('hex'),
    status: high > 0 ? 'fail' : 'pass',
    counts: { HIGH: high, MEDIUM: medium, LOW: low },
    ttl: Math.floor(now / 1000) + 90 * 86400,
  };
  if (type === 'SAST') {
    item.pr = (i % 6) + 1;
    item.repoPr = `${REPO}#${item.pr}`;
  }
  if (i < 3) {
    item.reportKey = `reports/${REPO}/${scanId}.json`;
    await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: item.reportKey, ContentType: 'application/json',
      Body: JSON.stringify({ scanId, repo: REPO, summary: { HIGH: high, MEDIUM: medium, LOW: low }, note: 'sample report' }, null, 2),
    }));
    console.log('report for scanId', scanId);
  }
  items.push(item);
}

for (let i = 0; i < items.length; i += 25) {
  await ddb.send(new BatchWriteCommand({
    RequestItems: { [table]: items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } })) },
  }));
}
console.log(`Loaded ${items.length} sample scans into ${table}`);
