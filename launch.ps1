$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
if (!(Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Install Node.js 24 or later to run mk-i.' }
if (!(Test-Path 'node_modules')) { npm.cmd ci; if ($LASTEXITCODE) { exit $LASTEXITCODE } }
$url='http://127.0.0.1:43170'
try { $ready=(Invoke-WebRequest -UseBasicParsing $url -TimeoutSec 1).StatusCode -eq 200 } catch { $ready=$false }
if (!$ready) {
  $server=Start-Process node.exe -ArgumentList 'server/start.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
  for ($i=0;$i -lt 40;$i++) {
    if ($server.HasExited) { throw 'mk-i server failed to start.' }
    Start-Sleep -Milliseconds 250
    try { if ((Invoke-WebRequest -UseBasicParsing $url -TimeoutSec 1).StatusCode -eq 200) { $ready=$true; break } } catch {}
  }
  if (!$ready) { throw 'mk-i server did not respond in time.' }
}
$edge=@(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edge) { Start-Process $edge -ArgumentList "--app=$url" } else { Start-Process $url }
