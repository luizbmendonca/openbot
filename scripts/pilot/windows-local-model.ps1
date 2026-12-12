# Manual Windows x64 acceptance on a disposable Actions runner.
param([Parameter(Mandatory)][string]$Previous, [Parameter(Mandatory)][string]$Current)
$ErrorActionPreference = 'Stop'
$archiveUrl = 'https://github.com/ollama/ollama/releases/download/v0.40.21/ollama-windows-amd64.zip'
$archiveHash = 'fa72024c5efea1161a595d09838e045f2a100feb8ab0c01f4d5b3c9d92c64130'
$model = 'qwen3:4b-instruct-2507-q4_K_M'
$modelDigest = '0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0'
$root = Join-Path $env:RUNNER_TEMP ("openbot-ollama-" + [guid]::NewGuid())
$archive = Join-Path $root 'ollama.zip'
$runner = $null
$exitCode = 1
New-Item -ItemType Directory -Path $root | Out-Null
try {
  curl.exe -fLsS --retry 3 --max-time 600 $archiveUrl --output $archive
  if ($LASTEXITCODE -or (Get-FileHash $archive -Algorithm SHA256).Hash -ne $archiveHash) {
    throw 'Could not verify the pinned official Ollama Windows runtime.'
  }
  Expand-Archive -LiteralPath $archive -DestinationPath $root
  Remove-Item -LiteralPath $archive
  $ollama = (Get-ChildItem -Path $root -Filter 'ollama.exe' -Recurse | Select-Object -First 1).FullName
  if (-not $ollama) { throw 'The Windows runtime archive contained no ollama.exe.' }
  $env:OLLAMA_HOST = '127.0.0.1:17134'
  $env:OLLAMA_MODELS = Join-Path $root 'models'
  $env:OLLAMA_NO_CLOUD = '1'
  $env:OLLAMA_CONTEXT_LENGTH = '4096'
  $env:OLLAMA_NUM_PARALLEL = '1'
  $env:CUDA_VISIBLE_DEVICES = '-1'
  $env:OLLAMA_VULKAN = '0'
  $origin = "http://$env:OLLAMA_HOST"
  $runner = Start-Process -FilePath $ollama -ArgumentList 'serve' -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'stdout.txt') -RedirectStandardError (Join-Path $root 'stderr.txt')
  $version = $null
  for ($i = 0; $i -lt 60; $i++) {
    if ($runner.HasExited) { throw "Ollama exited during startup ($($runner.ExitCode))." }
    try { $version = Invoke-RestMethod "$origin/api/version" -TimeoutSec 2; break }
    catch { Start-Sleep -Seconds 1 }
  }
  if ($version.version -ne '0.40.21') { throw 'Wrong Ollama version or local server unavailable.' }
  $download = Invoke-RestMethod "$origin/api/pull" -Method Post -ContentType 'application/json' -Body (@{model=$model; stream=$false} | ConvertTo-Json) -TimeoutSec 900
  if ($download.status -ne 'success') { throw 'Could not pull the public model.' }
  $listing = Invoke-RestMethod "$origin/api/tags" -TimeoutSec 10
  $entry = $listing.models | Where-Object { $_.name -eq $model }
  if ($entry.digest -ne $modelDigest) { throw 'Local model manifest did not match the pinned SHA-256.' }
  Write-Output "Real local inference: Ollama $($version.version) ($archiveHash), $model ($modelDigest), $($entry.size) bytes, loopback CPU. Model license: Apache-2.0."
  $env:OPENBOT_PILOT_OLLAMA_ENDPOINT = "$origin/v1"
  $env:OPENBOT_PILOT_OLLAMA_MODEL = $model
  node scripts/pilot/windows-installer.mjs $Previous $Current
  $exitCode = $LASTEXITCODE
} finally {
  if ($runner -and -not $runner.HasExited) {
    taskkill.exe /PID $runner.Id /T /F | Out-Null
    $runner.WaitForExit(10000) | Out-Null
  }
  if ($exitCode -ne 0 -and (Test-Path (Join-Path $root 'stderr.txt'))) {
    Get-Content (Join-Path $root 'stderr.txt') -Tail 12
  }
  Remove-Item -LiteralPath $root -Recurse -Force
}
exit $exitCode
