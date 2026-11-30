# S3-5: Alerts, tags and cost review

Owner: Aniket Nandi. Date: 2026-11-30. Test environment: `terraform/envs/dev-aniket` (Learner Lab account 439576851058, us-east-1).

## 1. Alert latency

**Target:** an email alert within 2 minutes of a deploy gate failure.

**Path under test:** Step Functions execution fails, the `AWS/States ExecutionsFailed` metric records it, the CloudWatch alarm `sm-dev-deploy-gate-failed` (period 60 s, 1 evaluation period, threshold 1) goes to ALARM, SNS topic `sm-dev-alerts` sends an email to a confirmed subscriber.

**Method:** started the state machine `sm-dev-deploy-gate` with an empty input (`{}`), which fails the execution immediately. Waited for the alarm to return to OK between runs. Times are UTC. The email client shows the received time to the minute only, so the "received" column is a range.

| Run | Execution started | Execution FAILED | Alarm entered ALARM (email `Timestamp`) | Email received | Start to alarm | Start to email (worst case) |
|---|---|---|---|---|---|---|
| alert-test-1 | 12:29:23 | 12:29:24.7 | 12:30:39 | 07:30 local (12:30:39 to 12:30:59) | 76 s | 96 s |
| alert-test-2 | 12:39:19 | 12:39:20.8 | 12:40:39 | 07:40 local (12:40:39 to 12:40:59) | 80 s | 100 s |

**Result:** both alerts arrived in at most 100 s, under the 2-minute target. The recovery email (ALARM to OK) for run 1 arrived at 12:36:39, 6 minutes after the alarm.

**Notes**
- The margin in the worst case is about 20 s. CloudWatch alarm evaluation delay varies. If a future run goes over 2 minutes, the fallback is an EventBridge rule on Step Functions "Execution Status Change" (FAILED, TIMED_OUT, ABORTED) publishing to the same SNS topic, which delivers in seconds. This needs an SNS topic policy for `events.amazonaws.com` and would go in the monitoring module.
- The test used the monitoring module from branch `monitoring-alarms`, copied locally into the dev-aniket environment. Only the deploy gate alarm was timed here. The Lambda error and queue alarms were not tested in this story.

Evidence: screenshots `01` to `06` in the S3-5 evidence folder (subscription and alarms, both terminal runs, both ALARM emails, the OK email).

## 2. Tag audit

**Requirement:** every resource carries the `project`, `env` and `owner` tags.

**How tags are applied:** each provider block sets `default_tags` (project, env, owner), so every taggable resource gets them without per-resource code.

**How it was checked:** `scripts/audit-tags.mjs` reads `terraform show -json` output, looks at `tags_all` on every managed resource, and exits non-zero if any taggable resource is missing a required tag. Run it with:

```
terraform -chdir=terraform/envs/dev-aniket show -json | Out-File -Encoding utf8 state.json
node scripts/audit-tags.mjs state.json
```

**Result for dev-aniket (19 managed resources):**

```
Required tags: project, env, owner
Taggable resources with all tags: 18
Taggable resources MISSING tags:  0
Resource types with no tag support (1): aws_sns_topic_subscription
```

`aws_sns_topic_subscription` cannot carry tags in AWS, so it is exempt.

**Not covered**
- The prod stack has not been audited yet. Run the same script against its state once it is applied.
- Things created at runtime are not Terraform resources, so `default_tags` does not apply to them directly. The Fargate tasks started by the deploy gate are set up to inherit tags: both `RunTask` calls in the state machine use `PropagateTags = TASK_DEFINITION`, the staging task definition is registered with the three tags, and the pentest task definition carries them from Terraform. This was checked in the configuration, not by inspecting a running task. DynamoDB items and S3 objects are data, not taggable resources in this sense.

## 3. Cost review

**Target:** spend matches the $5 to $10 per month estimate in the proposal.

**Estimate** (C3X 0.3.20 plus hand-applied usage, from the Topic 11 cost estimate dated 2026-11-21):

| Scenario | Monthly cost |
|---|---|
| C3X on prod Terraform, no usage supplied (fixed charges only: 2 Secrets Manager secrets) | $0.80 |
| C3X on dev-aniket, no usage supplied | $0 |
| Terraform resources with usage assumptions, small team (400 PR scans, 60 gate runs a month) | $1.18 |
| Whole architecture, small team (adds Lambda, API Gateway, alarms) | $1.97 |
| Whole architecture, 10x usage | $4.49 |

The estimate is at or below the proposal's $5 to $10 range.

**Always-on check (prod Terraform, 2026-11-30):** searched `terraform/*.tf` and `terraform/modules/*/*.tf` for NAT gateways, load balancers, ECS services, RDS instances, VPC endpoints and Elastic IPs. None exist. The only matching resources are 3 DynamoDB tables, 1 ECS cluster and 4 Lambda functions, all billed by use. The main cost risks are a NAT Gateway (about $33 a month) or a Fargate task left running. The gate stops staging on every path, and the nightly cleanup Lambda (S3-4) stops tasks older than 1 hour.

**Observed spend:** the Learner Lab budget showed **$10.7 of $50 used** on 2026-11-30. This is the total for the whole course account since the start of the term, covering every lab exercise as well as SafeMerge, so it cannot be attributed to SafeMerge or compared to a monthly figure.

**What is not verified yet:** the estimate rests on assumed usage, and prod is not fully deployed. To measure real SafeMerge spend, record the budget figure again after prod is live and the S3-6 test run is finished. The difference from $10.7 is the measured cost of the test. Learner Lab only refreshes the figure every few hours, so read it the next day.

**Assumptions to revisit:** the estimate counted 6 CloudWatch alarms at $0.10 each and a 15-minute canary Lambda. Neither was in Terraform at the time of the estimate. Update the figure if the final alarm count or canary interval changes.
