# Registers a daily Windows Task Scheduler job for Gmail Visa debit import.
# Run once, AFTER manual preview/import succeeds.
# Example: powershell -ExecutionPolicy Bypass -File .\scripts\register-gmo-debit-gmail-task.ps1 -At "21:30"
param([string]$At = "21:30")
$project = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $project "scripts\import-gmo-debit-gmail.mjs"
if (-not (Test-Path $script)) { throw "Importer not found" }
if (-not (Test-Path (Join-Path $project ".env.local"))) { throw ".env.local not found" }
$argument = '--env-file=".env.local" "scripts/import-gmo-debit-gmail.mjs" --execute --from=2026-11-01'
$action = New-ScheduledTaskAction -Execute $node -Argument $argument -WorkingDirectory $project
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName "akmic-GMO-VisaDebit-Gmail-Import" -Action $action -Trigger $trigger -Settings $settings -Description "GMO Visa debit Gmail notification PDF archive to Supabase" -Force
Write-Host "Scheduled daily at $At. Requires this PC to be running and Gmail OAuth / Supabase credentials to remain valid."
