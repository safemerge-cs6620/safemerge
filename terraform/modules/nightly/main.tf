# S3-4: nightly deploy-gate run and hourly cleanup of leftover staging tasks.
# Uses EventBridge rules (not EventBridge Scheduler): Scheduler needs an IAM role it can
# assume, and Learner Lab only provides LabRole. Rules only need a Lambda permission.

locals {
  cluster  = coalesce(var.cluster_name, "${var.prefix}-cluster")
  families = var.cleanup_families != null ? var.cleanup_families : ["${var.prefix}-staging", "${var.prefix}-pentest"]
}

# ---------- Nightly trigger ----------

data "archive_file" "nightly" {
  type        = "zip"
  source_file = "${path.module}/../../../services/nightly/index.mjs"
  output_path = "${path.root}/.build/nightly.zip"
}

resource "aws_cloudwatch_log_group" "nightly" {
  name              = "/aws/lambda/${var.prefix}-nightly"
  retention_in_days = 14
}

resource "aws_lambda_function" "nightly" {
  function_name    = "${var.prefix}-nightly"
  role             = var.lab_role_arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = data.archive_file.nightly.output_path
  source_code_hash = data.archive_file.nightly.output_base64sha256
  timeout          = 60
  memory_size      = 256

  environment {
    variables = {
      REPO              = var.demo_repo
      ECR_REPOSITORY    = var.ecr_repository
      STATE_MACHINE_ARN = var.state_machine_arn
      GITHUB_TOKEN_ARN  = var.github_token_arn
    }
  }

  depends_on = [aws_cloudwatch_log_group.nightly]
}

resource "aws_cloudwatch_event_rule" "nightly" {
  name                = "${var.prefix}-nightly-gate"
  description         = "Pentest the newest demo-api build every night"
  schedule_expression = var.nightly_schedule
}

resource "aws_cloudwatch_event_target" "nightly" {
  rule = aws_cloudwatch_event_rule.nightly.name
  arn  = aws_lambda_function.nightly.arn
}

resource "aws_lambda_permission" "nightly" {
  statement_id  = "AllowEventBridgeNightly"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.nightly.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.nightly.arn
}

# ---------- Cleanup ----------

data "archive_file" "cleanup" {
  type        = "zip"
  source_file = "${path.module}/../../../services/cleanup/index.mjs"
  output_path = "${path.root}/.build/cleanup.zip"
}

resource "aws_cloudwatch_log_group" "cleanup" {
  name              = "/aws/lambda/${var.prefix}-cleanup"
  retention_in_days = 14
}

resource "aws_lambda_function" "cleanup" {
  function_name    = "${var.prefix}-cleanup"
  role             = var.lab_role_arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = data.archive_file.cleanup.output_path
  source_code_hash = data.archive_file.cleanup.output_base64sha256
  timeout          = 120
  memory_size      = 256

  environment {
    variables = {
      CLUSTER         = local.cluster
      FAMILIES        = join(",", local.families)
      MAX_AGE_MINUTES = tostring(var.cleanup_max_age_minutes)
    }
  }

  depends_on = [aws_cloudwatch_log_group.cleanup]
}

resource "aws_cloudwatch_event_rule" "cleanup" {
  name                = "${var.prefix}-cleanup"
  description         = "Stop staging and pentest tasks left running too long"
  schedule_expression = var.cleanup_schedule
}

resource "aws_cloudwatch_event_target" "cleanup" {
  rule = aws_cloudwatch_event_rule.cleanup.name
  arn  = aws_lambda_function.cleanup.arn
}

resource "aws_lambda_permission" "cleanup" {
  statement_id  = "AllowEventBridgeCleanup"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.cleanup.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.cleanup.arn
}
