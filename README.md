# SafeMerge

Security gates from pull request to production, on AWS. A semester project for CS6620 Fundamentals of Cloud Computing, Northeastern University (Group 21).

SafeMerge is for development teams that use AI coding assistants. It checks code twice: before it merges, and before it reaches production.

## Live
| What | Where |
|---|---|
| Dashboard (sign in with GitHub, team members only) | https://zfhzkpr8p1.execute-api.us-east-1.amazonaws.com |
| Demo "customer" app that SafeMerge protects | https://github.com/safemerge-cs6620/safemerge-demo-api |

The production stack runs in AWS Academy Learner Lab, so it only responds while a lab session is active.

## How it works
**Stage 1: every pull request (SAST)**
1. GitHub sends a signed webhook to API Gateway. The webhook Lambda checks the HMAC signature and puts a scan job on SQS.
2. The SAST worker (a Lambda container image running the course-provided scanner, unchanged) scans the changed files.
3. Each finding gets a fingerprint, so the PR is told what is new, what was already there, and what was fixed.
4. The notifier posts the `safemerge/sast` commit status and inline comments on new findings. Branch protection blocks the merge while any HIGH finding is open.
5. A job that fails 3 times goes to a dead-letter queue, and the PR gets an `error` status. A broken scan never counts as a pass.

**Stage 2: every merge (deploy gate)**
1. GitHub Actions builds the demo app's image, pushes it to ECR tagged with the commit SHA, and starts the deploy gate.
2. The Step Functions gate starts the app in a temporary ECS Fargate staging task and waits for its health check.
3. The course-provided pentest runs from a second Fargate task, against staging's private IP. Staging only accepts traffic from the pentest task.
4. Staging is always stopped, and the gate posts `safemerge/deploy-gate`. The production deploy job runs only on `success`.

**Dashboard**
Scan history, daily trends, and 15-minute links to full reports, behind GitHub login. Results are stored in DynamoDB (scans, findings) and a private S3 bucket (reports).

**AWS services:** API Gateway, Lambda (zip and container image), SQS, Step Functions, ECS Fargate, ECR, DynamoDB, S3, Secrets Manager, CloudWatch, SNS, EventBridge. All infrastructure is Terraform, with state in S3 and locking.

## Repo layout
```
.github/        CODEOWNERS, and the workflow that builds the scanner images
docs/           DESIGN.md (design, interfaces, conventions, runbook) and the S3-5 alerts, tags and cost review
scanners/       Course-provided SAST and pentest tools with their Dockerfiles, plus the pentest allowlist and result saving
scripts/        audit-tags.mjs, which checks that every resource has the project tags
services/       Lambda functions: webhook, sast-worker, notifier, dashboard, dashboard-api
terraform/      Production root, plus bootstrap/ (bucket scripts), modules/, and envs/ (each teammate's dev setup)
```

## Running the tests
Requires Node.js 22.
```bash
cd services/sast-worker && node --test test/*.test.js
cd scanners/pentest && node --test test/*.test.mjs
```

## How a change reaches production
1. Open a pull request. The area steward reviews it, and `terraform/` also needs Srujan's review (`.github/CODEOWNERS`).
2. Merging builds new scanner images, tagged with the commit SHA (never `latest`). CI never runs `terraform apply`.
3. A small pull request updates the image tag in `terraform/variables.tf`.
4. Srujan runs `terraform plan`, commits and pushes, then applies.

The routine for each new lab session (credentials, GitHub secrets, checking the SQS triggers) is in the Conventions section of [docs/DESIGN.md](docs/DESIGN.md).

## Team
| Area | Steward |
|---|---|
| SAST pipeline | Shahana Yasmeen Shaik |
| Deploy gate | Aniket Nandi |
| Platform and dashboard (production account owner) | Srujan Vooturi |

Stories rotate, so anyone can work in any folder. The area steward reviews.

## Rules
- Never commit secrets, `*.tfstate`, `.tfvars` files, or `.terraform/`.
- Test in your own Learner Lab account before opening a pull request.
- Every change goes through a pull request reviewed by the area steward.
- Terraform never creates IAM roles. Everything uses LabRole.
- Only Srujan applies Terraform to production.
