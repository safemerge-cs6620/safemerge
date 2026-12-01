import { ECRClient, DescribeImagesCommand } from '@aws-sdk/client-ecr';
import { SFNClient, StartExecutionCommand, ListExecutionsCommand } from '@aws-sdk/client-sfn';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const ecr = new ECRClient({});
const sfn = new SFNClient({});
const sm = new SecretsManagerClient({});
const { REPO, ECR_REPOSITORY, STATE_MACHINE_ARN, GITHUB_TOKEN_ARN, AWS_REGION } = process.env;
const SHORT_SHA = /^[0-9a-f]{7,40}$/;

// The newest image that has a commit-SHA tag (images are tagged with the 7-character short SHA)
export function newestTag(images) {
  const tagged = images
    .filter((i) => i.imagePushedAt && (i.imageTags || []).some((t) => SHORT_SHA.test(t)))
    .sort((a, b) => new Date(b.imagePushedAt) - new Date(a.imagePushedAt));
  if (!tagged.length) return null;
  return { tag: tagged[0].imageTags.find((t) => SHORT_SHA.test(t)), registryId: tagged[0].registryId };
}

async function listImages() {
  const images = [];
  let nextToken;
  do {
    const res = await ecr.send(new DescribeImagesCommand({ repositoryName: ECR_REPOSITORY, filter: { tagStatus: 'TAGGED' }, nextToken }));
    images.push(...res.imageDetails);
    nextToken = res.nextToken;
  } while (nextToken);
  return images;
}

// The gate input needs the full 40-character SHA (the status API requires it), so expand the tag
async function fullSha(shortSha) {
  const token = (await sm.send(new GetSecretValueCommand({ SecretId: GITHUB_TOKEN_ARN }))).SecretString;
  const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${shortSha}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'safemerge',
    },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} looking up commit ${shortSha}`);
  const { sha } = await res.json();
  if (!/^[0-9a-f]{40}$/.test(sha) || !sha.startsWith(shortSha)) throw new Error(`unexpected commit SHA for ${shortSha}`);
  return sha;
}

export const handler = async () => {
  // Never run two gates at once: two staging tasks would compete for the same pentest
  const running = await sfn.send(new ListExecutionsCommand({ stateMachineArn: STATE_MACHINE_ARN, statusFilter: 'RUNNING', maxResults: 1 }));
  if (running.executions?.length) {
    console.log('a gate run is already in progress, skipping tonight', running.executions[0].executionArn);
    return { skipped: true };
  }

  const newest = newestTag(await listImages());
  if (!newest) throw new Error(`no SHA-tagged image in ECR repository ${ECR_REPOSITORY}`);

  const input = {
    repo: REPO,
    commitSha: await fullSha(newest.tag),
    image: `${newest.registryId}.dkr.ecr.${AWS_REGION}.amazonaws.com/${ECR_REPOSITORY}:${newest.tag}`,
    mode: 'nightly',
  };
  const name = `nightly-${new Date().toISOString().replace(/[:.]/g, '-')}-${newest.tag}`;
  const res = await sfn.send(new StartExecutionCommand({ stateMachineArn: STATE_MACHINE_ARN, name, input: JSON.stringify(input) }));
  console.log('started nightly gate', name, JSON.stringify(input));
  return { skipped: false, executionArn: res.executionArn, input };
};
