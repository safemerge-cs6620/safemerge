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
  }
  scan_queue_name = element(split(":", module.queues.scan_jobs_arn), 5)
  dlq_name        = element(split(":", module.queues.scan_jobs_dlq_arn), 5)
}
