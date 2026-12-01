# One topic for every SafeMerge alert. Alarms email the team when they fire and when they recover.
resource "aws_sns_topic" "alerts" {
  name = "${var.prefix}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  actions = [aws_sns_topic.alerts.arn]
}

# A Lambda threw an error (unhandled exception or timeout)
resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each            = var.lambda_functions
  alarm_name          = "${each.value}-errors"
  alarm_description   = "Lambda ${each.value} threw an error. Check its CloudWatch logs."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = each.value }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
}

# A scan job failed 3 times and reached the dead-letter queue.
# The notifier reads the DLQ straight away, so "messages received" is the signal, not "messages waiting".
resource "aws_cloudwatch_metric_alarm" "scan_jobs_failing" {
  alarm_name          = "${var.prefix}-scan-jobs-failing"
  alarm_description   = "A scan job failed 3 times and reached the dead-letter queue. The PR got an error status and stays blocked."
  namespace           = "AWS/SQS"
  metric_name         = "NumberOfMessagesReceived"
  dimensions          = { QueueName = var.dlq_name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
}

# Scan jobs are waiting too long: the SAST worker is probably down
resource "aws_cloudwatch_metric_alarm" "scan_jobs_waiting" {
  alarm_name          = "${var.prefix}-scan-jobs-waiting"
  alarm_description   = "The oldest scan job has waited more than ${var.max_queue_age_seconds} seconds. The SAST worker may be down."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = var.scan_queue_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = var.max_queue_age_seconds
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
}

# A deploy gate run failed: high pentest findings, or staging did not start.
# The production deploy did not run.
resource "aws_cloudwatch_metric_alarm" "deploy_gate_failed" {
  count               = var.enable_deploy_gate_alarm ? 1 : 0

  lifecycle {
    precondition {
      condition     = var.state_machine_arn != null
      error_message = "enable_deploy_gate_alarm is true, so state_machine_arn must be set."
    }
  }
  alarm_name          = "${var.prefix}-deploy-gate-failed"
  alarm_description   = "A deploy gate run failed, so the production deploy did not run. Check the Step Functions execution."
  namespace           = "AWS/States"
  metric_name         = "ExecutionsFailed"
  dimensions          = { StateMachineArn = var.state_machine_arn }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
}

# Failed scan jobs are sitting unread in the dead-letter queue, for example when the
# notifier's DLQ trigger is disabled. PRs then stay pending instead of showing an error.
# scan_jobs_failing covers the opposite case: the trigger is on and removes messages within
# seconds, so this metric may never see them. Together they cover both.
resource "aws_cloudwatch_metric_alarm" "dlq_backlog" {
  alarm_name          = "${var.prefix}-scan-jobs-dlq-backlog"
  alarm_description   = "Failed scan jobs are waiting unread in the dead-letter queue. Check that the notifier's DLQ trigger is enabled."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = var.dlq_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
}
