# Bundles index.mjs with its node_modules (the S3 pre-signer is not in the Lambda runtime).
# Run "npm install" in services/dashboard-api before terraform apply.
data "archive_file" "dashboard_api" {
  type        = "zip"
  source_dir  = "${path.module}/../../../services/dashboard-api"
  output_path = "${path.root}/.build/dashboard-api.zip"
  excludes    = ["seed.mjs", "package-lock.json"]
}

resource "aws_cloudwatch_log_group" "dashboard_api" {
  name              = "/aws/lambda/${var.prefix}-dashboard-api"
  retention_in_days = 14
}

resource "aws_lambda_function" "dashboard_api" {
  function_name    = "${var.prefix}-dashboard-api"
  role             = var.lab_role_arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = data.archive_file.dashboard_api.output_path
  source_code_hash = data.archive_file.dashboard_api.output_base64sha256
  timeout          = 10
  memory_size      = 512

  environment {
    variables = {
      SCANS_TABLE    = var.scans_table
      REPORTS_BUCKET = var.reports_bucket
    }
  }

  depends_on = [aws_cloudwatch_log_group.dashboard_api]
}

resource "aws_apigatewayv2_integration" "dashboard_api" {
  api_id                 = var.api_id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.dashboard_api.invoke_arn
  payload_format_version = "2.0"
}

# All read-only data routes: /api/repos/...
resource "aws_apigatewayv2_route" "api" {
  api_id             = var.api_id
  route_key          = "GET /api/{proxy+}"
  target             = "integrations/${aws_apigatewayv2_integration.dashboard_api.id}"
  authorization_type = var.authorizer_id == null ? "NONE" : "CUSTOM"
  authorizer_id      = var.authorizer_id
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowDashboardApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.dashboard_api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${var.api_execution_arn}/*/*"
}
