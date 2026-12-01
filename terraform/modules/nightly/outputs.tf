output "nightly_function_name" {
  value = aws_lambda_function.nightly.function_name
}

output "cleanup_function_name" {
  value = aws_lambda_function.cleanup.function_name
}
