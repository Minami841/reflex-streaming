$ErrorActionPreference = 'Stop'

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$wsl = (Get-Command wsl.exe -ErrorAction Stop).Source
$proxyConfigPath = '/run/systemd/system/docker.service.d/90-reflex-local-proxy.conf'
$dockerStatus = & $wsl --distribution Ubuntu --user root --exec systemctl is-active docker.service

if ($LASTEXITCODE -eq 0 -and $dockerStatus -eq 'active') {
    & $wsl --distribution Ubuntu --user root --cd $projectRoot --exec docker compose --file docker-compose.local.yml down
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop the Reflex Compose project.' }
}

& $wsl --distribution Ubuntu --user root --exec systemctl stop docker.socket docker.service containerd.service
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the on-demand Docker Engine services.' }

& $wsl --distribution Ubuntu --user root --exec rm --force $proxyConfigPath
if ($LASTEXITCODE -ne 0) { throw 'Could not remove the temporary Docker proxy configuration.' }

& $wsl --distribution Ubuntu --user root --exec systemctl daemon-reload
if ($LASTEXITCODE -ne 0) { throw 'Could not reload the Docker service configuration.' }

& $wsl --shutdown
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the idle WSL virtual machine.' }

Write-Output 'Reflex containers, Docker Engine, containerd, and the WSL virtual machine are stopped.'
Write-Output 'The Reflex data volume remains available for the next test run.'
