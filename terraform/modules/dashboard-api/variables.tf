variable "prefix" {
  type        = string
  description = "Name prefix, for example sm-dev or sm-prod"
}

variable "lab_role_arn" {
  type = string
}

variable "api_id" {
  type        = string
  description = "The dashboard HTTP API (from modules/dashboard). The /api routes are added to it."
}

variable "api_execution_arn" {
  type = string
}

variable "scans_table" {
  type = string
}

variable "reports_bucket" {
  type = string
}

variable "authorizer_id" {
  type        = string
  default     = null
  description = "Dashboard login authorizer. When set, every /api route requires a signed-in user."
}
