# Build the Java Servlet backend, deploy sanmao.war, and run Tomcat.
# Usage:
#   powershell -ExecutionPolicy Bypass -File backend\run.ps1
#   powershell -ExecutionPolicy Bypass -File backend\run.ps1 -SkipBuild
# Environment:
#   CATALINA_HOME  Tomcat 11 installation (default: A:\env\toolchain\apache-tomcat-11.0.22)
#   MMBOX_HOME     Repository root (set automatically to the parent of backend)
param(
    [string]$TomcatHome = $env:CATALINA_HOME,
    [string]$GatewayPort = "7801",
    [string]$HttpPort = "8080",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$backendDir = $PSScriptRoot
$root = Split-Path -Parent $backendDir

if (-not $TomcatHome) { $TomcatHome = "A:\env\toolchain\apache-tomcat-11.0.22" }
$catalina = Join-Path $TomcatHome "bin\catalina.bat"
if (-not (Test-Path -LiteralPath $catalina)) {
    throw "Tomcat not found at $catalina. Set CATALINA_HOME or pass -TomcatHome."
}

$webapps = Join-Path $TomcatHome "webapps"
$exploded = Join-Path $webapps "sanmao"
$war = Join-Path $backendDir "target\sanmao.war"

if (-not $SkipBuild) {
    $mvnCmd = Get-Command mvn.cmd -ErrorAction SilentlyContinue
    $mvn = if ($mvnCmd) { $mvnCmd.Source } else { $null }
    if (-not $mvn) {
        $candidate = "C:\Program Files\apache-maven-3.9.9\bin\mvn.cmd"
        if (Test-Path -LiteralPath $candidate) { $mvn = $candidate }
    }
    if (-not $mvn) { throw "mvn.cmd not found. Install Maven 3.9+ or add it to PATH." }
    Write-Host "[run] Building backend (mvn clean package)..."
    Push-Location $backendDir
    try {
        & $mvn -q clean package -DskipTests
        if ($LASTEXITCODE -ne 0) { throw "Maven build failed with exit code $LASTEXITCODE." }
    } finally {
        Pop-Location
    }
}
if (-not (Test-Path -LiteralPath $war)) { throw "WAR not found: $war. Run without -SkipBuild first." }

$portBusy = [bool](Get-NetTCPConnection -LocalPort ([int]$HttpPort) -State Listen -ErrorAction SilentlyContinue)

Write-Host "[run] Deploying WAR to $webapps"
Copy-Item -LiteralPath $war -Destination (Join-Path $webapps "sanmao.war") -Force
if (-not $portBusy -and (Test-Path -LiteralPath $exploded)) {
    Remove-Item -LiteralPath $exploded -Recurse -Force
}

$gatewayBusy = [bool](Get-NetTCPConnection -LocalPort ([int]$GatewayPort) -State Listen -ErrorAction SilentlyContinue)
if (-not $gatewayBusy) {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { throw "node not found. The weather/POI tool gateway requires Node.js 22+." }
    Write-Host "[run] Starting tool gateway on port $GatewayPort ..."
    Start-Process -FilePath $nodeCmd.Source `
        -ArgumentList @("backend/tool-gateway/tool-gateway.mjs", "--port", $GatewayPort) `
        -WorkingDirectory $root -WindowStyle Minimized | Out-Null
    Start-Sleep -Milliseconds 900
} else {
    Write-Host "[run] Tool gateway already listening on $GatewayPort."
}

$modelBusy = [bool](Get-NetTCPConnection -LocalPort 1234 -State Listen -ErrorAction SilentlyContinue)
if (-not $modelBusy) {
    Write-Host "[run] WARNING: LM Studio is not listening on 1234. Load the chat model and the embedding model; advice and vector search need them."
}

$env:CATALINA_HOME = $TomcatHome
$env:CATALINA_BASE = $TomcatHome
$env:MMBOX_HOME = $root
if (-not $env:MMBOX_MODEL_BASE) { $env:MMBOX_MODEL_BASE = "http://127.0.0.1:1234" }
if (-not $env:MMBOX_MODEL_NAME) { $env:MMBOX_MODEL_NAME = "qwen3.5-9b" }
if (-not $env:MMBOX_GATEWAY_BASE) { $env:MMBOX_GATEWAY_BASE = "http://127.0.0.1:$GatewayPort" }

Write-Host "[run] PC Web: http://127.0.0.1:$HttpPort/sanmao/"
Write-Host "[run] Health: http://127.0.0.1:$HttpPort/sanmao/health"

if ($portBusy) {
    Write-Host "[run] Tomcat is already listening on $HttpPort. WAR updated; Tomcat will redeploy it."
    exit 0
}

Write-Host "[run] Starting Tomcat (Ctrl+C to stop)..."
& $catalina "run"
