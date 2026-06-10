param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
$CorePort = if ($env:CORE_PORT) { $env:CORE_PORT } else { '10065' }
$WebPort = if ($env:WEB_PORT) { $env:WEB_PORT } else { '10066' }
$CorePath = Join-Path $Root 'core'
$TmpDir = Join-Path $Root '.tmp'
$DbPath = Join-Path $TmpDir 'evcod-e2e-state.json'
$KeyPath = Join-Path $TmpDir 'e2e-key.txt'
$CoreLog = Join-Path $TmpDir 'core-go.log'
$CoreErr = Join-Path $TmpDir 'core-go.err.log'
$WebLog = Join-Path $TmpDir 'webui.log'
$WebErr = Join-Path $TmpDir 'webui.err.log'
$CoreProcess = $null
$WebProcess = $null

function Require-Command($Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required command not found: $Name"
  }
}

function Invoke-Step($Description, $ScriptBlock) {
  Write-Host "==> $Description"
  & $ScriptBlock
}

function Stop-ProcessTree($Process) {
  if ($null -eq $Process) { return }
  try {
    if (-not $Process.HasExited) {
      & taskkill.exe /PID $Process.Id /T /F | Out-Null
    }
  } catch {
    try { Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue } catch {}
  }
}

function Stop-PortOwner($Port) {
  Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object {
      try { & taskkill.exe /PID $_ /T /F | Out-Null } catch {}
    }
}

function Wait-ForHttp($Url, $ApiKey) {
  $Deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $Deadline) {
    try {
      $Headers = @{}
      if ($ApiKey) { $Headers['Authorization'] = "Bearer $ApiKey" }
      Invoke-WebRequest -Uri $Url -Headers $Headers -UseBasicParsing | Out-Null
      return
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  throw "Timed out waiting for $Url"
}

function Invoke-WithEnv($Values, $ScriptBlock) {
  $Previous = @{}
  foreach ($Key in $Values.Keys) {
    $Previous[$Key] = [Environment]::GetEnvironmentVariable($Key, 'Process')
    [Environment]::SetEnvironmentVariable($Key, [string]$Values[$Key], 'Process')
  }
  try {
    & $ScriptBlock
  } finally {
    foreach ($Key in $Values.Keys) {
      [Environment]::SetEnvironmentVariable($Key, $Previous[$Key], 'Process')
    }
  }
}

try {
  New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
  Remove-Item -Force -ErrorAction SilentlyContinue $DbPath, $KeyPath, $CoreLog, $CoreErr, $WebLog, $WebErr

  Require-Command curl.exe
  Require-Command git
  Require-Command go
  Require-Command node
  Require-Command npm.cmd

  Invoke-Step 'Formatting Go core' {
    & gofmt -w $CorePath
    if ($LASTEXITCODE -ne 0) { throw 'gofmt failed' }
  }

  Invoke-Step 'Testing Go core' {
    & go -C $CorePath test ./...
    if ($LASTEXITCODE -ne 0) { throw 'go test failed' }
  }

  $CoreBin = Join-Path $TmpDir 'evcod-core.exe'
  Invoke-Step 'Building Go core' {
    & go -C $CorePath build -o $CoreBin ./cmd/evcod-core
    if ($LASTEXITCODE -ne 0) { throw 'go build failed' }
  }

  Invoke-Step 'Preparing API key' {
    $script:ApiKey = (& $CoreBin --db $DbPath key print).Trim()
    if (-not $script:ApiKey) { throw 'API key generation failed' }
    Set-Content -Path $KeyPath -Value $script:ApiKey -Encoding UTF8
  }

  Invoke-Step "Starting Go core on 127.0.0.1:$CorePort" {
    $script:CoreProcess = Start-Process -FilePath $CoreBin `
      -ArgumentList @('--bind', "127.0.0.1:$CorePort", '--db', $DbPath, 'serve') `
      -RedirectStandardOutput $CoreLog `
      -RedirectStandardError $CoreErr `
      -PassThru `
      -WindowStyle Hidden
    Wait-ForHttp "http://127.0.0.1:$CorePort/api/system" $script:ApiKey
  }

  Invoke-Step 'Running core API smoke tests' {
    Invoke-WithEnv @{ EVCOD_CORE_URL = "http://127.0.0.1:$CorePort"; EVCOD_API_KEY = $script:ApiKey } {
      & node (Join-Path $Root 'test_scripts/core_api_smoke.mjs')
      if ($LASTEXITCODE -ne 0) { throw 'core API smoke failed' }
    }
  }

  Invoke-Step 'Testing evcod_warp' {
    & npm.cmd --prefix (Join-Path $Root '..\evcod_warp') test
    if ($LASTEXITCODE -ne 0) { throw 'evcod_warp tests failed' }
  }

  Invoke-Step 'Running fake agent E2E' {
    Invoke-WithEnv @{ EVCOD_CORE_URL = "http://127.0.0.1:$CorePort"; EVCOD_API_KEY = $script:ApiKey } {
      & node (Join-Path $Root 'test_scripts/fake_agent_e2e.mjs')
      if ($LASTEXITCODE -ne 0) { throw 'fake agent E2E failed' }
    }
  }

  Invoke-Step 'Installing/building Web UI' {
    $WebRoot = Join-Path $Root 'webui'
    if (-not (Test-Path (Join-Path $WebRoot 'node_modules'))) {
      & npm.cmd --prefix $WebRoot ci
      if ($LASTEXITCODE -ne 0) { throw 'webui npm ci failed' }
    }
    & npm.cmd --prefix $WebRoot run build
    if ($LASTEXITCODE -ne 0) { throw 'webui build failed' }
  }

  if (-not $NoBrowser) {
    Invoke-Step 'Seeding browser fixture project' {
      $ProjectDir = Join-Path $TmpDir 'e2e-project'
      New-Item -ItemType Directory -Force -Path $ProjectDir | Out-Null
      if (-not (Test-Path (Join-Path $ProjectDir '.git'))) {
        & git -C $ProjectDir init | Out-Null
      }
      $Body = @{ name = 'E2E Project'; path = $ProjectDir } | ConvertTo-Json
      Invoke-WebRequest `
        -Uri "http://127.0.0.1:$CorePort/api/projects" `
        -Method Post `
        -Headers @{ Authorization = "Bearer $script:ApiKey"; 'Content-Type' = 'application/json' } `
        -Body $Body `
        -UseBasicParsing | Out-Null
    }

    Invoke-Step "Starting Web UI on 127.0.0.1:$WebPort" {
      $WebRoot = Join-Path $Root 'webui'
      $NpmCommand = (Get-Command npm.cmd).Source
      $script:WebProcess = Start-Process -FilePath $NpmCommand `
        -ArgumentList @('--prefix', $WebRoot, 'run', 'dev', '--', '--port', $WebPort) `
        -RedirectStandardOutput $WebLog `
        -RedirectStandardError $WebErr `
        -PassThru `
        -WindowStyle Hidden
      Wait-ForHttp "http://127.0.0.1:$WebPort/" $null
    }

    Invoke-Step 'Running browser E2E tests' {
      Invoke-WithEnv @{ EVCOD_CORE_URL = "http://127.0.0.1:$CorePort"; EVCOD_WEB_URL = "http://127.0.0.1:$WebPort"; EVCOD_API_KEY = $script:ApiKey } {
        $WebRoot = Join-Path $Root 'webui'
        foreach ($Script in @('test:smoke', 'test:full-flow', 'test:feature-flow', 'test:agent-pane', 'test:agent-all')) {
          & npm.cmd --prefix $WebRoot run $Script
          if ($LASTEXITCODE -ne 0) { throw "$Script failed" }
        }
      }
    }
  } else {
    Write-Host '==> Skipping browser E2E tests (-NoBrowser)'
  }

  Write-Host 'all tests ok'
} finally {
  Stop-ProcessTree $WebProcess
  Stop-ProcessTree $CoreProcess
  Stop-PortOwner $WebPort
  Stop-PortOwner $CorePort
}
