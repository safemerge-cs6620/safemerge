import { ECSClient, ListTasksCommand, DescribeTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs';

const ecs = new ECSClient({});
const { CLUSTER, FAMILIES = '', MAX_AGE_MINUTES = '60' } = process.env;

// A gate run takes about 12 minutes at most, so a task older than MAX_AGE_MINUTES was left behind
export function tooOld(task, now, maxAgeMs) {
  const started = new Date(task.startedAt || task.createdAt).getTime();
  return Number.isFinite(started) && now - started > maxAgeMs;
}

export const handler = async () => {
  const maxAgeMs = Number(MAX_AGE_MINUTES) * 60000;
  const now = Date.now();
  const stopped = [];
  let checked = 0;

  for (const family of FAMILIES.split(',').map((f) => f.trim()).filter(Boolean)) {
    const arns = [];
    let nextToken;
    do {
      const res = await ecs.send(new ListTasksCommand({ cluster: CLUSTER, family, desiredStatus: 'RUNNING', nextToken }));
      arns.push(...res.taskArns);
      nextToken = res.nextToken;
    } while (nextToken);

    for (let i = 0; i < arns.length; i += 100) {
      const { tasks } = await ecs.send(new DescribeTasksCommand({ cluster: CLUSTER, tasks: arns.slice(i, i + 100) }));
      for (const task of tasks) {
        checked += 1;
        if (!tooOld(task, now, maxAgeMs)) continue;
        await ecs.send(new StopTaskCommand({
          cluster: CLUSTER,
          task: task.taskArn,
          reason: `SafeMerge cleanup: running longer than ${MAX_AGE_MINUTES} minutes`,
        }));
        stopped.push(task.taskArn);
        console.log('stopped leftover task', family, task.taskArn, 'started', task.startedAt);
      }
    }
  }

  console.log(`cleanup checked ${checked} running tasks, stopped ${stopped.length}`);
  return { checked, stopped };
};
