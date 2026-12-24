<#
.SYNOPSIS
  Register or remove the Windows task that keeps the platform running (ticket H03).

.DESCRIPTION
  The task runs one command for as long as Windows is up:

      wsl.exe -d <Distro> --exec <Installation>/platform.sh <OperatorFile> run

  While it runs, WSL stays up, and `run` starts the app, its worker and the daily backup again when they end.
  It starts when Windows boots with nobody signed in, at your sign-in, and every few minutes, which does
  nothing while it runs already. docs/platform/operations.md has the steps.

.PARAMETER Installation
  STOCKPOT_HOME of the operator file. The command starts from there, so no checkout is needed.

.PARAMETER ShowCommand
  Print the command and change nothing.

.EXAMPLE
  .\register-platform-task.ps1 -Distro Ubuntu -Installation /home/you/.local/share/stockpot-household `
    -OperatorFile /home/you/.config/stockpot/household.env
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [string] $Distro,
  [Parameter(Mandatory = $true)] [ValidatePattern('^/[\w./-]+$')] [string] $Installation,
  [Parameter(Mandatory = $true)] [ValidatePattern('^/[\w./-]+$')] [string] $OperatorFile,
  [string] $TaskName = "StockpotPlatform",
  [int] $RepetitionMinutes = 5,
  [ValidateSet("S4U", "Password")] [string] $LogonType = "S4U",
  [switch] $Unregister,
  [switch] $ShowCommand
)

$ErrorActionPreference = "Stop"
$arguments = "-d $Distro --exec $Installation/platform.sh $OperatorFile run"

if ($ShowCommand) {
  Write-Output "wsl.exe $arguments"
  return
}

if ($Unregister) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Output "removed the task '$TaskName'"
  return
}

$user = "$env:USERDOMAIN\$env:USERNAME"
$triggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -AtLogOn -User $user),
  (New-ScheduledTaskTrigger -Once -At (Get-Date) `
      -RepetitionInterval (New-TimeSpan -Minutes $RepetitionMinutes) `
      -RepetitionDuration (New-TimeSpan -Days 3650))
)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
  -MultipleInstances IgnoreNew

$task = @{
  TaskName = $TaskName; Trigger = $triggers; Settings = $settings; Force = $true
  Action = New-ScheduledTaskAction -Execute "wsl.exe" -Argument $arguments
  Description = "Keeps WSL and the Stockpot platform running."
}
if ($LogonType -eq "Password") {
  # Windows keeps it for the task. It is not the PIN.
  $login = Get-Credential -UserName $user -Message "The Windows password of $user, for the task '$TaskName'"
  Register-ScheduledTask @task -User $user -Password $login.GetNetworkCredential().Password -RunLevel Limited | Out-Null
}
else {
  Register-ScheduledTask @task `
    -Principal (New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited) | Out-Null
}

# Windows versions differ in what they keep of a trigger, so look at what is there.
$found = Get-ScheduledTask -TaskName $TaskName
if (-not ($found.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' })) {
  Write-Warning "the task does not start at boot. Add the trigger 'At startup' in Task Scheduler"
}
if (-not ($found.Triggers | Where-Object { $_.Repetition.Interval })) {
  Write-Warning "the task does not repeat, so after 'wsl --shutdown' it waits for the next sign-in"
}
Write-Output "registered the task '$TaskName' for: wsl.exe $arguments"
