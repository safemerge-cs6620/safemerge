variable "prefix" {
  type = string
}

variable "lab_role_arn" {
  type = string
}

variable "demo_repo" {
  type        = string
  description = "GitHub repository of the demo app, for example safemerge-cs6620/safemerge-demo-api"
}

variable "ecr_repository" {
  type    = string
  default = "demo-api"
}

variable "state_machine_arn" {
  type        = string
  description = "Deploy gate state machine started every night"
}

variable "github_token_arn" {
  type = string
}

variable "cluster_name" {
  type        = string
  default     = null
  description = "ECS cluster to clean up (defaults to <prefix>-cluster, the gate's cluster)"
}

variable "cleanup_families" {
  type        = list(string)
  default     = null
  description = "Task families the cleanup may stop (defaults to <prefix>-staging and <prefix>-pentest)"
}

variable "cleanup_max_age_minutes" {
  type    = number
  default = 60
}

variable "nightly_schedule" {
  type        = string
  default     = "cron(0 6 * * ? *)"
  description = "06:00 UTC, which is 1 AM in Boston"
}

variable "cleanup_schedule" {
  type    = string
  default = "rate(1 hour)"
}
