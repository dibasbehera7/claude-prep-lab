# Registers 5 daily Windows Task Scheduler reminders from data/config.json
# (Morning Learn, Afternoon Build, Evening Drill, Night Lock + Daily Progress Email Digest)
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptDir
$ConfigPath = Join-Path $ProjectRoot "data\config.json"
$NotifyScript = Join-Path $ProjectRoot "scripts\notify.py"

$VenvPython = Join-Path $ProjectRoot ".venv\Scripts\pythonw.exe"
if (-not (Test-Path $VenvPython)) {
    $VenvPython = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
}
if (-not (Test-Path $VenvPython)) {
    $VenvPython = "python"
}

if (-not (Test-Path $ConfigPath)) {
    Write-Error "Config file not found at $ConfigPath"
    exit 1
}

$Config = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$Slots = $Config.notifications.slots

$Jobs = @(
    @{ Key = "morning";       Task = "ClaudeCertPrep_Morning";       Args = "`"$NotifyScript`" --slot morning" },
    @{ Key = "afternoon";     Task = "ClaudeCertPrep_Afternoon";     Args = "`"$NotifyScript`" --slot afternoon" },
    @{ Key = "evening";       Task = "ClaudeCertPrep_Evening";       Args = "`"$NotifyScript`" --slot evening" },
    @{ Key = "night";         Task = "ClaudeCertPrep_Night";         Args = "`"$NotifyScript`" --slot night" },
    @{ Key = "daily_summary"; Task = "ClaudeCertPrep_DailySummary";  Args = "`"$NotifyScript`" --daily-summary" }
)

foreach ($job in $Jobs) {
    $slot = $Slots.($job.Key)
    if ($null -eq $slot) { continue }

    $TaskName = $job.Task
    if (-not $slot.enabled) {
        Write-Host "Skipping disabled slot: $TaskName"
        continue
    }

    $TimeStr = [string]$slot.time
    $ActionArgs = $job.Args
    $Trigger = New-ScheduledTaskTrigger -Daily -At $TimeStr
    $TaskAction = New-ScheduledTaskAction -Execute $VenvPython -Argument $ActionArgs -WorkingDirectory $ProjectRoot
    $Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

    Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger $Trigger -Settings $Settings -Description "Claude Certification Study Reminder ($($slot.label))" -Force | Out-Null
    Write-Host "Registered $TaskName at $TimeStr daily -> $VenvPython $ActionArgs"
}

Write-Host "Done! Edit times inside the web app Settings or data/config.json and re-run this script anytime."
