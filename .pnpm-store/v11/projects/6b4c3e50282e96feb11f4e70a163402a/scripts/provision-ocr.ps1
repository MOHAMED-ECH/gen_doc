[CmdletBinding()]
param(
  [string]$RuntimeVersion = "5.5.3.20260724",
  [string]$ModelRelease = "4.1.0"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$appRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$runtimeRoot = Join-Path $appRoot "runtime\tesseract"
$tessdataRoot = Join-Path $runtimeRoot "tessdata"
$temporaryRoot = Join-Path $appRoot "tmp\ocr-provision"
$installerPath = Join-Path $temporaryRoot "tesseract-installer.exe"
$requiredLanguages = @("fra", "ara", "eng", "osd")
$expectedModelHashes = @{
  fra = "ced037562e8c80c13122dece28dd477d399af80911a28791a66a63ac1e3445ca"
  ara = "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729"
  eng = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
  osd = "9cf5d576fcc47564f11265841e5ca839001e7e6f38ff7f7aacf46d15a96b00ff"
}
$installerUrl = "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/tesseract-ocr-w64-setup-$RuntimeVersion.exe"
$expectedInstallerSha256 = "bee9e3434bd94fd65387d9be28cd467a41f61b1275383b55b0f59a1331270ae4"

New-Item -ItemType Directory -Force -Path $temporaryRoot | Out-Null
New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null

try {
  $executable = Join-Path $runtimeRoot "tesseract.exe"
  $runtimeReady = $false
  if (Test-Path -LiteralPath $executable -PathType Leaf) {
    $versionOutput = (& $executable --version 2>&1 | Select-Object -First 1)
    $runtimeReady = $versionOutput -match [regex]::Escape($RuntimeVersion)
  }
  if (-not $runtimeReady) {
    Write-Host "Downloading verified Tesseract runtime $RuntimeVersion..."
    Invoke-WebRequest -Uri $installerUrl -OutFile $installerPath
    $installerHash = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($installerHash -ne $expectedInstallerSha256) {
      throw "Tesseract installer SHA-256 mismatch. Expected $expectedInstallerSha256, received $installerHash."
    }

    Write-Host "Installing Tesseract into the application runtime..."
    $process = Start-Process -FilePath $installerPath -ArgumentList @("/S", "/D=$runtimeRoot") -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) {
      throw "The Tesseract installer returned exit code $($process.ExitCode)."
    }
  }

  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
    throw "The verified Tesseract runtime was not created in the application directory."
  }
  New-Item -ItemType Directory -Force -Path $tessdataRoot | Out-Null

  $models = @()
  foreach ($language in $requiredLanguages) {
    $modelName = "$language.traineddata"
    $modelUrl = "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$ModelRelease/$modelName"
    $temporaryModel = Join-Path $temporaryRoot $modelName
    $targetModel = Join-Path $tessdataRoot $modelName
    $modelHash = if (Test-Path -LiteralPath $targetModel -PathType Leaf) {
      (Get-FileHash -LiteralPath $targetModel -Algorithm SHA256).Hash.ToLowerInvariant()
    } else {
      ""
    }
    if ($modelHash -ne $expectedModelHashes[$language]) {
      Write-Host "Downloading pinned OCR model $language..."
      Invoke-WebRequest -Uri $modelUrl -OutFile $temporaryModel
      $modelHash = (Get-FileHash -LiteralPath $temporaryModel -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($modelHash -ne $expectedModelHashes[$language]) {
        throw "OCR model SHA-256 mismatch for $language."
      }
      Move-Item -LiteralPath $temporaryModel -Destination $targetModel -Force
    } else {
      Write-Host "Verified existing OCR model $language."
    }
    $models += [ordered]@{
      language = $language
      source = $modelUrl
      sha256 = $modelHash
    }
  }

  $manifest = [ordered]@{
    schema_version = "1.0"
    installed_at = [DateTime]::UtcNow.ToString("o")
    runtime = [ordered]@{
      version = $RuntimeVersion
      source = $installerUrl
      installer_sha256 = $expectedInstallerSha256
      executable_sha256 = (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    model_release = $ModelRelease
    models = $models
  }
  $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $runtimeRoot "dossier-ocr-manifest.json") -Encoding utf8

  $languageOutput = & $executable --tessdata-dir $tessdataRoot --list-langs 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "Tesseract could not load the managed language models."
  }
  foreach ($language in @("fra", "ara", "eng")) {
    if ($languageOutput -notcontains $language) {
      throw "Required OCR language model is missing after provisioning: $language."
    }
  }

  Write-Host "Managed OCR runtime is ready."
  Write-Host ($languageOutput -join [Environment]::NewLine)
}
finally {
  if (Test-Path -LiteralPath $temporaryRoot) {
    $resolvedTemporary = (Resolve-Path -LiteralPath $temporaryRoot).Path
    $allowedTemporary = (Resolve-Path -LiteralPath (Join-Path $appRoot "tmp")).Path
    if (-not $resolvedTemporary.StartsWith($allowedTemporary + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
      throw "OCR cleanup target escaped the application tmp directory."
    }
    Remove-Item -LiteralPath $resolvedTemporary -Recurse -Force
  }
}
