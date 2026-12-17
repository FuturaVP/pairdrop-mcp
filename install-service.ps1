# Installs or updates the PairDrop background service for the current user (Windows).
# It runs at logon as a hidden scheduled task. Settings such as PAIRDROP_RECEIVE=paired
# go in %APPDATA%\pairdrop-mcp\env, one NAME=value per line.
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node).Source
if (-not (Test-Path "$here\dist\daemon.js")) { throw "Run 'npm install' and 'npm run build' first." }
$cfg = Join-Path $env:APPDATA "pairdrop-mcp"
New-Item -ItemType Directory -Force $cfg | Out-Null
$runner = Join-Path $cfg "run-service.ps1"
@"
Get-Content "$cfg\env" -ErrorAction SilentlyContinue | ForEach-Object {
  if (`$_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { Set-Item "env:`$(`$Matches[1])" `$Matches[2].Trim() }
}
& "$node" "$here\dist\daemon.js"
"@ | Set-Content -Encoding utf8 $runner
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "pairdrop-mcp" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Stop-ScheduledTask -TaskName "pairdrop-mcp" -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName "pairdrop-mcp"
Write-Host "pairdrop-mcp service installed and started."
