variable "prefix" {
  type        = string
  description = "Name prefix, for example sm-dev or sm-prod"
}

variable "alert_email" {
  type        = string
  description = "Address that receives alarm emails (must confirm the SNS subscription once)"
}

variable "lambda_functions" {
  type        = map(string)
  description = "Lambda functions to watch for errors, as label = function name"
}

variable "scan_queue_name" {
  type = string
}

variable "dlq_name" {
  type = string
}

variable "max_queue_age_seconds" {
  type        = number
  default     = 600
  description = "Alarm when the oldest waiting scan job is older than this"
}

variable "state_machine_arn" {
  type        = string
  default     = null
  description = "Deploy gate state machine. When set, failed gate runs send an alert."
}

variable "enable_deploy_gate_alarm" {
  type        = bool
  default     = false
  description = "Create the deploy-gate-failed alarm. Set to true together with state_machine_arn. A bool, because count must be known at plan time, and the ARN is not known when the gate is created in the same apply."
}
