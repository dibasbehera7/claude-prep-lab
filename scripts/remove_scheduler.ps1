# Removes all Claude Certification Prep Windows Task Scheduler reminders
$ErrorActionPreference = "SilentlyContinue"

$TaskNames = @(
    "ClaudeCertPrep_Morning",
    "ClaudeCertPrep_Afternoon",
    "ClaudeCertPrep_Evening",
    "ClaudeCertPrep_Night",
    "ClaudeCertPrep_DailySummary"
)

foreach ($TaskName in $TaskNames) {
    $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($existing) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "Removed scheduled task: $TaskName"
    } else {
        Write-Host "Not found (skipping): $TaskName"
    }
}

Write-Host "All Claude Cert Prep scheduled tasks cleaned up."
