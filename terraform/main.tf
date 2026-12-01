provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = { project = "safemerge", env = var.env, owner = var.owner }
  }
}

locals {
  prefix = "sm-${var.env}"
}

# Learner Lab gives us one role. Everything uses it. Never create IAM roles here.
data "aws_iam_role" "lab" {
  name = "LabRole"
}

data "aws_caller_identity" "me" {}

module "queues" {
  source = "./modules/queues"
  prefix = local.prefix
}

module "data" {
  source = "./modules/data"
  prefix = local.prefix
}

module "reports" {
  source     = "./modules/reports"
  prefix     = local.prefix
  account_id = data.aws_caller_identity.me.account_id
}

module "secrets" {
  source = "./modules/secrets"
}

module "ecr" {
  source       = "./modules/ecr"
  repositories = ["demo-api", "safemerge-sast", "safemerge-pentest"]
}

module "ecs" {
  source        = "./modules/ecs"
  prefix        = local.prefix
  lab_role_arn  = data.aws_iam_role.lab.arn
  demo_image    = "${module.ecr.repository_urls["demo-api"]}:${var.demo_image_tag}"
  pentest_image = "${module.ecr.repository_urls["safemerge-pentest"]}:${var.pentest_image_tag}"
}

# --- Stage 1: webhook -> SQS -> SAST worker -> notifier ---

# Posts commit statuses and PR comments. Also turns DLQ messages into "error" statuses.
module "notifier" {
  source           = "./modules/notifier"
  prefix           = local.prefix
  lab_role_arn     = data.aws_iam_role.lab.arn
  github_token_arn = module.secrets.github_token_arn
  dlq_arn          = module.queues.scan_jobs_dlq_arn
}

# Public HTTPS endpoint for GitHub webhooks. Verifies the signature and queues scan jobs.
module "webhook" {
  source             = "./modules/webhook"
  prefix             = local.prefix
  lab_role_arn       = data.aws_iam_role.lab.arn
  queue_url          = module.queues.scan_jobs_url
  webhook_secret_arn = module.secrets.webhook_secret_arn
  github_token_arn   = module.secrets.github_token_arn
}

# Runs the provided SAST scanner on each queued PR, saves results, calls the notifier.
module "sast_worker" {
  source                 = "./modules/sast-worker"
  prefix                 = local.prefix
  lab_role_arn           = data.aws_iam_role.lab.arn
  queue_arn              = module.queues.scan_jobs_arn
  ecr_repository_url     = module.ecr.repository_urls["safemerge-sast"]
  image_tag              = var.sast_image_tag
  scans_table_name       = module.data.scans_table
  findings_table_name    = module.data.findings_table
  reports_bucket_name    = module.reports.bucket_name
  github_token_secret_id = module.secrets.github_token_arn
  notifier_function_name = module.notifier.function_name
  dashboard_url          = module.dashboard.dashboard_url
}

# --- Stage 2: deploy gate ---

module "deploy_gate" {
  source                 = "./modules/deploy-gate"
  prefix                 = local.prefix
  lab_role_arn           = data.aws_iam_role.lab.arn
  notifier_function_name = module.notifier.function_name
  scans_table            = module.data.scans_table
  reports_bucket         = module.reports.bucket_name
  task_tags = {
    project = "safemerge"
    env     = var.env
    owner   = var.owner
  }

  # The gate looks up the cluster, security groups, and pentest task definition by name
  depends_on = [module.ecs]
}

# --- Dashboard ---

module "dashboard" {
  source             = "./modules/dashboard"
  prefix             = local.prefix
  lab_role_arn       = data.aws_iam_role.lab.arn
  oauth_secret_arn   = module.secrets.github_oauth_arn
  session_secret_arn = module.secrets.session_secret_arn
  allowed_users      = "srujan-codes,shahana-neu,aniketnandi"
}

# Scan data for the dashboard: /api/repos/... routes on the dashboard's API, behind the login authorizer
module "dashboard_api" {
  source            = "./modules/dashboard-api"
  prefix            = local.prefix
  lab_role_arn      = data.aws_iam_role.lab.arn
  api_id            = module.dashboard.api_id
  api_execution_arn = module.dashboard.api_execution_arn
  scans_table       = module.data.scans_table
  reports_bucket    = module.reports.bucket_name
  authorizer_id     = module.dashboard.authorizer_id
}
