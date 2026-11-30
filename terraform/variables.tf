variable "env" {
  type        = string
  description = "prod or dev"
}

variable "owner" {
  type        = string
  description = "Person who owns this deployment"
}

variable "demo_image_tag" {
  type        = string
  default     = "630b539"
  description = "demo-api image tag for the first staging task definition"
}

variable "pentest_image_tag" {
  type        = string
  default     = "dab5b9d"
  description = "safemerge-pentest image tag, printed by the scanner image workflow"
}

variable "sast_image_tag" {
  type        = string
  default     = "9f3e80b"
  description = "safemerge-sast image tag, printed by the scanner image workflow"
}
