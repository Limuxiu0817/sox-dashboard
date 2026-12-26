$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $env:ANDROID_HOME) {
  $candidate = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
  if (Test-Path $candidate) { $env:ANDROID_HOME = $candidate }
}
if (-not $env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME }
if (-not $env:JAVA_HOME) {
  $jdk = 'C:\Program Files\Eclipse Adoptium\jdk-21.0.13.9-hotspot'
  if (Test-Path $jdk) { $env:JAVA_HOME = $jdk }
}

Write-Host "ANDROID_HOME=$env:ANDROID_HOME"
Write-Host "JAVA_HOME=$env:JAVA_HOME"

npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

npx cap sync android
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$localProps = Join-Path $root 'android\local.properties'
$sdkDir = ($env:ANDROID_HOME -replace '\\', '/')
Set-Content -Path $localProps -Value "sdk.dir=$sdkDir" -Encoding ascii

Set-Location (Join-Path $root 'android')
if (Test-Path '.\gradlew.bat') {
  .\gradlew.bat assembleDebug --no-daemon
} else {
  gradle assembleDebug --no-daemon
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$apk = Join-Path $root 'android\app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $apk)) { throw "APK not found: $apk" }
Write-Host "APK_READY $apk"
