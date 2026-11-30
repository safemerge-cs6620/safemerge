// S2-4: reads and writes the Findings table.
// Keys: repo (partition) + findingKey = "<file>#<fingerprint>" (sort).
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const DAY = 86400;
// status, file, line, and ttl are DynamoDB reserved words, so they go through #names
const NAMES = { "#status": "status", "#file": "file", "#line": "line", "#ttl": "ttl" };

export function makeFindingsStore({ table, ddb }) {
  ddb = ddb || DynamoDBDocumentClient.from(new DynamoDBClient({}));

  return {
    // Open findings for these files, one query per file using the sort key prefix "<file>#"
    async openFor(repo, files) {
      const out = [];
      for (const file of new Set(files)) {
        let ExclusiveStartKey;
        do {
          const r = await ddb.send(new QueryCommand({
            TableName: table,
            KeyConditionExpression: "repo = :repo AND begins_with(findingKey, :prefix)",
            FilterExpression: "#status = :open",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: { ":repo": repo, ":prefix": `${file}#`, ":open": "open" },
            ExclusiveStartKey,
          }));
          // The prefix match is exact on "<file>#", but a "#" in a file name could still overlap
          out.push(...(r.Items || []).filter((i) => i.file === file));
          ExclusiveStartKey = r.LastEvaluatedKey;
        } while (ExclusiveStartKey);
      }
      return out;
    },

    // Every finding in this scan is open. firstSeenSha is kept from the first time it was seen.
    async markOpen(repo, findings, sha, now) {
      for (const f of findings) {
        await ddb.send(new UpdateCommand({
          TableName: table,
          Key: { repo, findingKey: f.findingKey },
          UpdateExpression:
            "SET #status = :open, #file = :file, ruleId = :rule, severity = :sev, #line = :line, " +
            "codeLine = :code, lastSeenSha = :sha, firstSeenSha = if_not_exists(firstSeenSha, :sha), " +
            "#ttl = :ttl REMOVE fixedAt, fixedSha",
          ExpressionAttributeNames: NAMES,
          ExpressionAttributeValues: {
            ":open": "open", ":file": f.file, ":rule": f.ruleId, ":sev": f.severity,
            ":line": f.line ?? 0, ":code": f.codeLine, ":sha": sha, ":ttl": now + 90 * DAY,
          },
        }));
      }
    },

    // Findings that were open but are gone from this scan
    async markFixed(repo, findings, sha, now) {
      for (const f of findings) {
        await ddb.send(new UpdateCommand({
          TableName: table,
          Key: { repo, findingKey: f.findingKey },
          UpdateExpression: "SET #status = :fixed, fixedAt = :at, fixedSha = :sha, #ttl = :ttl",
          ExpressionAttributeNames: { "#status": "status", "#ttl": "ttl" },
          ExpressionAttributeValues: {
            ":fixed": "fixed", ":at": new Date(now * 1000).toISOString(), ":sha": sha, ":ttl": now + 90 * DAY,
          },
        }));
      }
    },
  };
}
