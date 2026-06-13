param(
  [string]$Version = '',
  [string]$OutputDir = '',
  [switch]$NoArchive
)

$ErrorActionPreference = 'Stop'

$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
$RepoRoot = Resolve-Path (Join-Path $Root '..')
if (-not $Version) { $Version = Get-Date -Format 'yyyyMMdd-HHmmss' }
if (-not $OutputDir) { $OutputDir = Join-Path $Root 'dist' }

$PackageName = "evcod-portable-$Version"
$PackageRoot = Join-Path $OutputDir $PackageName
$WebDist = Join-Path $Root 'webui\dist'
$WarpSource = Join-Path $RepoRoot 'evcod_warp'

function Require-Command($Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required command not found: $Name"
  }
}

function Copy-RequiredItem($Source, $Destination) {
  if (-not (Test-Path $Source)) { throw "Required package source is missing: $Source" }
  Copy-Item -Path $Source -Destination $Destination -Recurse -Force
}

Require-Command go
Require-Command node
Require-Command npm.cmd

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
if (Test-Path $PackageRoot) {
  Remove-Item -Recurse -Force $PackageRoot
}
New-Item -ItemType Directory -Force -Path $PackageRoot | Out-Null

$WebRoot = Join-Path $Root 'webui'
if (-not (Test-Path (Join-Path $WebRoot 'node_modules'))) {
  & npm.cmd --prefix $WebRoot ci
  if ($LASTEXITCODE -ne 0) { throw 'webui npm ci failed' }
}

& npm.cmd --prefix $WebRoot run build
if ($LASTEXITCODE -ne 0) { throw 'webui build failed' }

& go -C (Join-Path $Root 'core') build -o (Join-Path $PackageRoot 'evcod-core.exe') ./cmd/evcod-core
if ($LASTEXITCODE -ne 0) { throw 'core build failed' }

Copy-Item -Path (Join-Path $Root 'start.bat') -Destination (Join-Path $PackageRoot 'start-evcod.bat') -Force
Copy-Item -Path (Join-Path $Root 'README.md') -Destination (Join-Path $PackageRoot 'README.md') -Force

$PackageWeb = Join-Path $PackageRoot 'webui'
New-Item -ItemType Directory -Force -Path $PackageWeb | Out-Null
Copy-Item -Path (Join-Path $WebDist '*') -Destination $PackageWeb -Recurse -Force

$PackageDocs = Join-Path $PackageRoot 'docs'
New-Item -ItemType Directory -Force -Path $PackageDocs | Out-Null
Copy-RequiredItem (Join-Path $Root 'docs\api') (Join-Path $PackageDocs 'api')
Copy-Item -Path (Join-Path $Root 'docs\project-overview.zh-CN.md') -Destination $PackageDocs -Force -ErrorAction SilentlyContinue

$PackageWarp = Join-Path $PackageRoot 'evcod_warp'
New-Item -ItemType Directory -Force -Path $PackageWarp | Out-Null
Copy-RequiredItem (Join-Path $WarpSource 'bin') $PackageWarp
Copy-RequiredItem (Join-Path $WarpSource 'src') $PackageWarp
Copy-Item -Path (Join-Path $WarpSource 'package.json') -Destination $PackageWarp -Force
Copy-Item -Path (Join-Path $WarpSource 'evcod-warp.cmd') -Destination $PackageWarp -Force
if (Test-Path (Join-Path $WarpSource 'docs')) {
  Copy-Item -Path (Join-Path $WarpSource 'docs') -Destination $PackageWarp -Recurse -Force
}

@"
# evcod portable package

Run `start-evcod.bat` to start the local core and WebUI on http://127.0.0.1:4865.

Options:

- `start-evcod.bat --no-browser`
- `start-evcod.bat --no-pause`
- `set CORE_PORT=14525` before launch to use a different port.

Runtime state and logs are written to `.tmp/` inside this folder. The bundled
`evcod_warp` command is placed on PATH by `start-evcod.bat` so Chat can launch
native Claude/Codex/OpenCode/Gemini/Qwen wrappers when those provider CLIs are
installed on the machine.
"@ | Set-Content -Path (Join-Path $PackageRoot 'PORTABLE.md') -Encoding UTF8

if (-not $NoArchive) {
  $ZipPath = Join-Path $OutputDir "$PackageName.zip"
  if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
  Compress-Archive -Path (Join-Path $PackageRoot '*') -DestinationPath $ZipPath -Force
  Write-Host "Portable package: $ZipPath"
} else {
  Write-Host "Portable package directory: $PackageRoot"
}
