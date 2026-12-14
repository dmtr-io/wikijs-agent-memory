[CmdletBinding()]
param(
  [string]$TaskName = 'wikijs-agent-memory-http',
  [switch]$StartNow,
  [switch]$Unregister,
  [string]$EnvFile = ''
)

$ErrorActionPreference = 'Stop'

if ($Unregister) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($null -eq $existing) {
    Write-Output "Task $TaskName is not registered."
    return
  }
  if ($existing.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $TaskName
    for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
      if ((Get-ScheduledTask -TaskName $TaskName).State -ne 'Running') { break }
      Start-Sleep -Milliseconds 250
    }
  }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Output "Task $TaskName removed."
  return
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$entry = Join-Path $root 'dist\http-service.js'
if (-not (Test-Path -LiteralPath $entry)) {
  throw "Service entry not found: $entry. Build first: npm run build"
}
$launcherSource = Join-Path $PSScriptRoot 'http-launcher.cs'
$launcherExe = Join-Path $root 'dist\wikijs-agent-memory-http.exe'
if (-not (Test-Path -LiteralPath $launcherSource)) {
  throw "Launcher source not found: $launcherSource"
}
if (-not (Test-Path -LiteralPath $launcherExe) -or (Get-Item -LiteralPath $launcherSource).LastWriteTimeUtc -gt (Get-Item -LiteralPath $launcherExe).LastWriteTimeUtc) {
  $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  if (-not (Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
  }
  if (-not (Test-Path -LiteralPath $csc)) {
    throw 'C# compiler csc.exe (.NET Framework 4) not found; cannot build the windowless launcher.'
  }
  & $csc /nologo /target:winexe /optimize+ "/out:$launcherExe" $launcherSource
  if ($LASTEXITCODE -ne 0) { throw "Failed to compile windowless launcher: $launcherSource" }
  Write-Output "Compiled windowless launcher: $launcherExe"
}
$nodeExe = Join-Path $env:ProgramFiles 'nodejs\node.exe'
if (-not (Test-Path -LiteralPath $nodeExe)) {
  $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
}
$user = "$env:USERDOMAIN\$env:USERNAME"

$arguments = '"' + $nodeExe + '" "' + $entry + '"'
if ($EnvFile -ne '') {
  $envPath = (Resolve-Path -LiteralPath $EnvFile).Path
  foreach ($rawLine in Get-Content -LiteralPath $envPath -Encoding UTF8) {
    $line = $rawLine.Trim()
    if ($line -eq '' -or $line.StartsWith('#')) { continue }
    $match = [regex]::Match($line, '^(WIKIJS_[A-Z0-9_]+)=(.*)$')
    if (-not $match.Success) { throw "EnvFile lines must have the form WIKIJS_NAME=value: $envPath" }
    $name = $match.Groups[1].Value
    $value = $match.Groups[2].Value
    if ($value.Contains('"')) { throw "Environment value for $name must not contain double quotes." }
    $arguments += ' "' + $name + '=' + $value + '"'
    Write-Output "Environment override from EnvFile: $name"
  }
}

$action = New-ScheduledTaskAction -Execute $launcherExe -Argument $arguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description 'Wiki.js MCP over Streamable HTTP for local DSH and trusted LAN clients (write mode, port 8790).' `
  -Force | Out-Null

$task = Get-ScheduledTask -TaskName $TaskName
Write-Output ("Registered task {0}: state={1}, user={2}, logon={3}, runlevel={4}" -f $task.TaskName, $task.State, $task.Principal.UserId, $task.Principal.LogonType, $task.Principal.RunLevel)
Write-Output ("Action: {0} {1}" -f $task.Actions[0].Execute, $task.Actions[0].Arguments)
if ($StartNow) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Output "Task $TaskName started."
}
