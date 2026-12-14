# Rebuild the APK from the uni-app sources.
# Requires: Node.js, JDK 17+, Android SDK, Gradle 8.7 at C:\Android\gradle-8.7
# Usage: powershell -ExecutionPolicy Bypass -File packaging\build-apk.ps1
#
# IMPORTANT: keep this file pure ASCII.
# PowerShell 5.1 decodes .ps1 as GBK when there is no BOM; a non-ASCII comment can
# swallow the following line and silently skip a command (this happened once).

$ErrorActionPreference = 'Continue'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$H5          = Join-Path $PSScriptRoot 'h5'
$Android     = Join-Path $PSScriptRoot 'android'
# Toolchain moved to A:\env; prefer env vars, fall back to the known layout.
if ($env:MMBOX_GRADLE) { $Gradle = $env:MMBOX_GRADLE }
elseif (Test-Path 'A:\env\android-sdk\gradle-8.7\bin\gradle.bat') { $Gradle = 'A:\env\android-sdk\gradle-8.7\bin\gradle.bat' }
else { $Gradle = 'C:\Android\gradle-8.7\bin\gradle.bat' }

if ($env:JAVA_HOME) { $JavaHome = $env:JAVA_HOME } else { $JavaHome = 'C:\environment\java\jdk-21' }

if ($env:ANDROID_HOME) { $AndroidSdk = $env:ANDROID_HOME }
elseif (Test-Path 'A:\env\android-sdk\sdk') { $AndroidSdk = 'A:\env\android-sdk\sdk' }
else { $AndroidSdk = 'C:\Android\sdk' }

if ($ProjectRoot -match '[^\x00-\x7F]') {
    throw "Project path contains non-ASCII characters, AGP will refuse it: $ProjectRoot"
}

function Assert-Path($p, $name) {
    if (-not (Test-Path $p)) { throw "$name not found: $p" }
}

Assert-Path $H5 'H5 project'
Assert-Path $Android 'Android project'
Assert-Path $Gradle 'Gradle'
Assert-Path $JavaHome 'JDK'

# local.properties is machine specific; recreate it when missing
$localProps = Join-Path $Android 'local.properties'
if (-not (Test-Path $localProps)) {
    $escaped = $AndroidSdk -replace '\\', '\\'
    "sdk.dir=$escaped" | Set-Content -Path $localProps -Encoding ASCII
}

Write-Host '[1/4] sync uni-app sources'
Write-Host "      project: $ProjectRoot"
Write-Host "      android: $Android"

$src = Join-Path $H5 'src'
if (-not (Test-Path $src)) { New-Item -ItemType Directory -Path $src -Force | Out-Null }
foreach ($f in @('App.vue', 'main.js', 'pages.json', 'manifest.json')) {
    Copy-Item (Join-Path $ProjectRoot $f) (Join-Path $src $f) -Force
}
foreach ($d in @('pages', 'components', 'common')) {
    $target = Join-Path $src $d
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Copy-Item (Join-Path $ProjectRoot $d) $target -Recurse -Force
}

if (-not (Test-Path (Join-Path $H5 'node_modules'))) {
    Write-Host '[2/4] npm install (first run only, ~1 min)'
    Push-Location $H5
    & npm install --registry=https://registry.npmmirror.com --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm install failed' }
    Pop-Location
}

Write-Host '[3/4] build H5'
Push-Location $H5
& npx uni build
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { throw "uni build failed: $code" }

$www = Join-Path $Android 'app\src\main\assets\www'
# Move the previous build aside instead of deleting it: recursive deletes need an
# interactive approval here, and stale hashed chunks would otherwise pile up in
# the APK (every rebuild writes new file names).
if (Test-Path $www) {
    $old = Join-Path $env:TEMP ("mmbox-www-old-" + (Get-Date -Format 'yyyyMMddHHmmss'))
    Move-Item -LiteralPath $www -Destination $old -Force
}
New-Item -ItemType Directory -Path $www -Force | Out-Null
Copy-Item (Join-Path $H5 'dist\build\h5\*') $www -Recurse -Force

Write-Host '[4/4] gradle assembleDebug'
$env:JAVA_HOME = $JavaHome
$log = Join-Path $env:TEMP 'mmbox-gradle.log'

# Capture combined output instead of using "*> $log": redirection hides the
# statement's own errors, which makes a skipped command look like a success.
$out = & $Gradle -p $Android assembleDebug --no-daemon --console=plain 2>&1 | Out-String
$code = $LASTEXITCODE
$out -split "`r?`n" | Select-Object -Last 8 | ForEach-Object { Write-Host $_ }
Set-Content -Path $log -Value $out -Encoding UTF8

# Require the success marker as well: an empty $out means the command never ran.
if ($code -ne 0 -or $out -notmatch 'BUILD SUCCESSFUL') {
    throw "gradle failed: exit=$code (see $log)"
}

$apk = Join-Path $Android 'app\build\outputs\apk\debug\app-debug.apk'
Assert-Path $apk 'APK'

$dist = Join-Path $ProjectRoot 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null

# Name the artifact after the version in build.gradle so they never drift apart
$version = '0.0.0'
$gradleFile = Join-Path $Android 'app\build.gradle'
if (Test-Path $gradleFile) {
    $m = Select-String -Path $gradleFile -Pattern 'versionName\s+"([^"]+)"'
    if ($m) { $version = $m.Matches[0].Groups[1].Value }
}
$final = Join-Path $dist ("MMBox-$version-debug.apk")
Copy-Item $apk $final -Force
Write-Host ""
Write-Host "Done: $final"
