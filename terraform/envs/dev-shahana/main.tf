# LabRole is the only role we have. Read it, never create roles.
data "aws_iam_role" "lab" {
  name = "LabRole"
}

module "queues" {
  source = "../../modules/queues"
  prefix = "sm-dev"
}

module "secrets" {
  source = "../../modules/secrets"
}

module "webhook" {
  source             = "../../modules/webhook"
  prefix             = "sm-dev"
  lab_role_arn       = data.aws_iam_role.lab.arn
  queue_url          = module.queues.scan_jobs_url
  webhook_secret_arn = module.secrets.webhook_secret_arn
  github_token_arn   = module.secrets.github_token_arn
}

module "notifier" {
  source           = "../../modules/notifier"
  prefix           = "sm-dev"
  lab_role_arn     = data.aws_iam_role.lab.arn
  github_token_arn = module.secrets.github_token_arn
  dlq_arn          = module.queues.scan_jobs_dlq_arn
}

data "aws_caller_identity" "me" {}

module "data" {
  source = "../../modules/data"
  prefix = "sm-dev"
}

module "reports" {
  source     = "../../modules/reports"
  prefix     = "sm-dev"
  account_id = data.aws_caller_identity.me.account_id
}

module "dashboard" {
  source             = "../../modules/dashboard"
  prefix             = "sm-dev"
  lab_role_arn       = data.aws_iam_role.lab.arn
  oauth_secret_arn   = module.secrets.github_oauth_arn
  session_secret_arn = module.secrets.session_secret_arn
  allowed_users      = "shahana-neu"
}

module "dashboard_api" {
  source            = "../../modules/dashboard-api"
  prefix            = "sm-dev"
  lab_role_arn      = data.aws_iam_role.lab.arn
  api_id            = module.dashboard.api_id
  api_execution_arn = module.dashboard.api_execution_arn
  scans_table       = module.data.scans_table
  reports_bucket    = module.reports.bucket_name
  authorizer_id     = null # dev only: my test stack has no login
}

module "monitoring" {
  source      = "../../modules/monitoring"
  prefix      = "sm-dev"
  alert_email = var.alert_email
  lambda_functions = {
    webhook       = module.webhook.function_name
    notifier      = module.notifier.function_name
    dashboard_api = module.dashboard_api.function_name
    nightly       = module.nightly.nightly_function_name
    cleanup       = module.nightly.cleanup_function_name
  }
  scan_queue_name = element(split(":", module.queues.scan_jobs_arn), 5)
  dlq_name        = element(split(":", module.queues.scan_jobs_dlq_arn), 5)
}

# ---------- Dev only (S3-4 testing): stand-ins for the real gate's resources ----------

resource "aws_ecs_cluster" "dev" {
  name = "sm-dev-cluster"
}

resource "aws_ecr_repository" "demo_api" {
  name         = "demo-api"
  force_delete = true
}

# Stub gate: records the nightly input and succeeds, so the trigger can be tested without staging
resource "aws_sfn_state_machine" "gate_stub" {
  name     = "sm-dev-deploy-gate-stub"
  role_arn = data.aws_iam_role.lab.arn
  definition = jsonencode({
    Comment = "Dev stub of the deploy gate: records its input, then succeeds"
    StartAt = "Done"
    States  = { Done = { Type = "Pass", End = true } }
  })
}

# A long-running task in the staging family, to test the cleanup
resource "aws_ecs_task_definition" "leftover" {
  family                   = "sm-dev-staging"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = data.aws_iam_role.lab.arn
  task_role_arn            = data.aws_iam_role.lab.arn
  container_definitions = jsonencode([{
    name      = "staging"
    image     = "public.ecr.aws/docker/library/busybox:latest"
    command   = ["sleep", "3600"]
    essential = true
  }])
}

module "nightly" {
  source            = "../../modules/nightly"
  prefix            = "sm-dev"
  lab_role_arn      = data.aws_iam_role.lab.arn
  demo_repo         = "safemerge-cs6620/safemerge-demo-api"
  state_machine_arn = aws_sfn_state_machine.gate_stub.arn
  github_token_arn  = module.secrets.github_token_arn
  # Dev only: short age so the cleanup test does not take an hour
  cleanup_max_age_minutes = 2
}
