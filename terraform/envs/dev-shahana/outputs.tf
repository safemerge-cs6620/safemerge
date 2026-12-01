output "webhook_url" { value = module.webhook.webhook_url }
output "queue_url" { value = module.queues.scan_jobs_url }
output "dlq_url" { value = module.queues.scan_jobs_dlq_url }
output "notifier_function_name" { value = module.notifier.function_name }
output "scans_table" { value = module.data.scans_table }
output "reports_bucket" { value = module.reports.bucket_name }
output "dashboard_url" { value = module.dashboard.dashboard_url }
output "alerts_topic_arn" { value = module.monitoring.topic_arn }
