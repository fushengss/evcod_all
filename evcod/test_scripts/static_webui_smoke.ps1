param(
  [int]$Port = 0,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
$CorePath = Join-Path $Root 'core'
$WebRoot = Join-Path $Root 'webui'
$WebDist = Join-Path $WebRoot 'dist'
$TmpDir = Join-Path $Root '.tmp'
$DbPath = Join-Path $TmpDir 'static-webui-smoke-state.json'
$CoreBin = Join-Path $TmpDir 'static-webui-smoke-evcod-core.exe'
$CoreLog = Join-Path $TmpDir 'static-webui-smoke-core.log'
$CoreErr = Join-Path $TmpDir 'static-webui-smoke-core.err.log'
$CoreProcess = $null

if ($Port -eq 0) {
  if ($env:STATIC_WEBUI_PORT) {
    $Port = [int]$env:STATIC_WEBUI_PORT
  } else {
    $Port = 14605
  }
}

function Require-Command($Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required command not found: $Name"
  }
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

function Invoke-Curl($Url, $Headers) {
  $BodyPath = Join-Path $TmpDir ("static-webui-smoke-body-{0}.txt" -f ([guid]::NewGuid().ToString('N')))
  $Args = @('-sS', '-o', $BodyPath, '-w', '%{http_code}')
  foreach ($Name in $Headers.Keys) {
    $Args += @('-H', "$Name`: $($Headers[$Name])")
  }
  $Args += $Url
  $StatusText = & curl.exe @Args
  if ($LASTEXITCODE -ne 0) {
    throw "curl failed for $Url"
  }
  $Body = ''
  if (Test-Path $BodyPath) {
    $Body = Get-Content -Raw -Path $BodyPath
    Remove-Item -Force $BodyPath -ErrorAction SilentlyContinue
  }
  return @{ Status = [int]$StatusText; Body = $Body }
}

function Assert-Status($Response, $Expected, $Name) {
  if ($Response.Status -ne $Expected) {
    throw "$Name returned HTTP $($Response.Status), expected $Expected. Body: $($Response.Body)"
  }
}

function Assert-Contains($Text, $Needle, $Name) {
  if (-not $Text.Contains($Needle)) {
    throw "$Name did not contain expected text: $Needle"
  }
}

function Wait-ForCore($BaseUrl, $ApiKey) {
  $Deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $Deadline) {
    try {
      $Response = Invoke-Curl "$BaseUrl/api/system" @{ Authorization = "Bearer $ApiKey" }
      if ($Response.Status -eq 200) { return }
    } catch {}
    Start-Sleep -Milliseconds 500
  }
  throw "Timed out waiting for $BaseUrl/api/system"
}

try {
  New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
  Remove-Item -Force -ErrorAction SilentlyContinue $DbPath, $CoreLog, $CoreErr

  Require-Command curl.exe
  Require-Command go
  Require-Command npm.cmd

  if (-not $SkipBuild) {
    Write-Host '==> Building WebUI'
    & npm.cmd --prefix $WebRoot run build
    if ($LASTEXITCODE -ne 0) { throw 'webui build failed' }

    Write-Host '==> Building Go core'
    & go -C $CorePath build -o $CoreBin ./cmd/evcod-core
    if ($LASTEXITCODE -ne 0) { throw 'core build failed' }
  }

  if (-not (Test-Path $CoreBin)) {
    throw "Core binary is missing: $CoreBin"
  }
  if (-not (Test-Path (Join-Path $WebDist 'index.html'))) {
    throw "Built WebUI is missing: $WebDist"
  }

  Write-Host '==> Preparing API key'
  $ApiKey = (& $CoreBin --db $DbPath key print).Trim()
  if (-not $ApiKey) { throw 'API key generation failed' }

  $BaseUrl = "http://127.0.0.1:$Port"
  Write-Host "==> Starting core with static WebUI on $BaseUrl"
  $CoreProcess = Start-Process -FilePath $CoreBin `
    -ArgumentList @('--bind', "127.0.0.1:$Port", '--db', $DbPath, '--webui-dir', $WebDist, 'serve') `
    -RedirectStandardOutput $CoreLog `
    -RedirectStandardError $CoreErr `
    -PassThru `
    -WindowStyle Hidden
  Wait-ForCore $BaseUrl $ApiKey

  Write-Host '==> Verifying static WebUI and authenticated API boundaries'
  $Index = Invoke-Curl "$BaseUrl/" @{}
  Assert-Status $Index 200 'GET /'
  Assert-Contains $Index.Body '<div id="root"></div>' 'GET /'

  $Launch = Invoke-Curl "$BaseUrl/evcod-launch.html?endpoint=http%3A%2F%2F127.0.0.1%3A$Port&apiKey=$ApiKey" @{}
  Assert-Status $Launch 200 'GET /evcod-launch.html'
  Assert-Contains $Launch.Body 'Opening evcod WebUI' 'GET /evcod-launch.html'

  $Spa = Invoke-Curl "$BaseUrl/conversation/static-smoke" @{}
  Assert-Status $Spa 200 'GET /conversation/static-smoke'
  Assert-Contains $Spa.Body '<div id="root"></div>' 'GET /conversation/static-smoke'

  $AssetMatch = [regex]::Match($Index.Body, 'src="([^"]+index-[^"]+\.js)"')
  if (-not $AssetMatch.Success) {
    throw 'GET / did not reference the built index asset'
  }
  $Asset = Invoke-Curl "$BaseUrl$($AssetMatch.Groups[1].Value)" @{}
  Assert-Status $Asset 200 'GET built JS asset'

  $UnauthenticatedApi = Invoke-Curl "$BaseUrl/api/system" @{}
  Assert-Status $UnauthenticatedApi 401 'GET /api/system without auth'

  $System = Invoke-Curl "$BaseUrl/api/system" @{ Authorization = "Bearer $ApiKey" }
  Assert-Status $System 200 'GET /api/system with auth'
  $SystemJson = $System.Body | ConvertFrom-Json
  if ($SystemJson.protocolVersion -ne 1) {
    throw "Unexpected protocol version: $($SystemJson.protocolVersion)"
  }

  $Runtime = Invoke-Curl "$BaseUrl/api/settings/runtime" @{ Authorization = "Bearer $ApiKey" }
  Assert-Status $Runtime 200 'GET /api/settings/runtime'
  $RuntimeJson = $Runtime.Body | ConvertFrom-Json
  if (-not $RuntimeJson.webUIDir) {
    throw 'Runtime settings did not expose webUIDir'
  }
  if ((Resolve-Path $RuntimeJson.webUIDir).Path -ne (Resolve-Path $WebDist).Path) {
    throw "Runtime webUIDir mismatch: $($RuntimeJson.webUIDir)"
  }

  Write-Host 'static WebUI smoke ok'
} finally {
  Stop-ProcessTree $CoreProcess
}
