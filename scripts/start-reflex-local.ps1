$ErrorActionPreference = 'Stop'

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$environmentFile = Join-Path $projectRoot '.env'
$wsl = (Get-Command wsl.exe -ErrorAction Stop).Source
$proxyConfigPath = '/run/systemd/system/docker.service.d/90-reflex-local-proxy.conf'

try {
    if (-not (Test-Path $environmentFile)) {
        throw 'Create .env from .env.example and set REFLEX_ADMIN_PASSWORD before starting Reflex.'
    }

    $defaultRoute = & $wsl --distribution Ubuntu --user root --exec ip -4 route show default
    $proxyUrl = $null
    if ($LASTEXITCODE -eq 0 -and $defaultRoute -match '^default via ([0-9.]+)') {
        $proxyUrl = 'http://' + $Matches[1] + ':7898'
    }

    if ($proxyUrl) {
        $proxyStatus = & $wsl --distribution Ubuntu --user root --exec curl --connect-timeout 2 --max-time 4 --proxy $proxyUrl --silent --output /dev/null --write-out '%{http_code}' https://registry-1.docker.io/v2/ 2>$null
        if ($LASTEXITCODE -eq 0 -and $proxyStatus -eq '401') {
            $proxyConfiguration = "[Service]`nEnvironment=HTTP_PROXY=$proxyUrl`nEnvironment=HTTPS_PROXY=$proxyUrl`nEnvironment=http_proxy=$proxyUrl`nEnvironment=https_proxy=$proxyUrl`n"
            $writeProxyCommand = 'install -d -m 0755 /run/systemd/system/docker.service.d && tee ' + $proxyConfigPath
            $proxyConfiguration | & $wsl --distribution Ubuntu --user root --exec bash --login -c $writeProxyCommand | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'Could not configure the temporary WSL Docker proxy.' }

            & $wsl --distribution Ubuntu --user root --exec systemctl daemon-reload
            if ($LASTEXITCODE -ne 0) { throw 'Could not reload the temporary Docker proxy configuration.' }
        }
        else {
            $proxyUrl = $null
        }
    }

    & $wsl --distribution Ubuntu --user root --exec systemctl start containerd.service
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the on-demand containerd service in Ubuntu WSL.' }

    & $wsl --distribution Ubuntu --user root --exec systemctl start docker.service
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the on-demand Docker Engine in Ubuntu WSL.' }

    if ($proxyUrl) {
        & $wsl --distribution Ubuntu --user root --cd $projectRoot --exec env "HTTP_PROXY=$proxyUrl" "HTTPS_PROXY=$proxyUrl" "http_proxy=$proxyUrl" "https_proxy=$proxyUrl" docker compose --file docker-compose.local.yml up --detach --build
    }
    else {
        & $wsl --distribution Ubuntu --user root --cd $projectRoot --exec docker compose --file docker-compose.local.yml up --detach --build
    }
    if ($LASTEXITCODE -ne 0) { throw 'Reflex Compose did not start successfully.' }

    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:4173/healthz' -TimeoutSec 2
            if ($health.status -eq 'ok') {
                $ready = $true
                break
            }
        }
        catch {
            Start-Sleep -Seconds 2
        }
    }

    if (-not $ready) {
        & $wsl --distribution Ubuntu --user root --cd $projectRoot --exec docker compose --file docker-compose.local.yml logs --tail 50
        throw 'Reflex did not become healthy on http://127.0.0.1:4173.'
    }

    Write-Output 'Reflex is ready at http://127.0.0.1:4173'
    Write-Output 'Open http://[::1]:4173 to check IPv6 loopback.'
    Write-Output 'Keep this PowerShell window open while using Reflex.'
    Write-Output 'Press Ctrl+C here to stop Docker and shut down WSL.'

    & $wsl --distribution Ubuntu --user root --exec sleep infinity
}
finally {
    & (Join-Path $PSScriptRoot 'stop-reflex-local.ps1')
}
