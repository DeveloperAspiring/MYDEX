param(
  [Parameter(Mandatory=$true)][string]$OutputRoot,
  [string]$RecipeRoot=(Join-Path (Split-Path $PSScriptRoot -Parent) 'runtime-recipe')
)
$ErrorActionPreference='Stop'
# Use Framework APIs instead of autoloaded Get-FileHash/Expand-Archive functions.
# This also works when a PowerShell 7 host starts Windows PowerShell 5.
[System.Reflection.Assembly]::LoadWithPartialName('System.IO.Compression')|Out-Null
[System.Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem')|Out-Null
function File-Sha256([string]$Filename){
  $stream=[IO.File]::OpenRead($Filename)
  $sha=[Security.Cryptography.SHA256]::Create()
  try{return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}
  finally{$sha.Dispose();$stream.Dispose()}
}
function Expand-CheckedZip([string]$Archive,[string]$Destination){
  $root=[IO.Path]::GetFullPath($Destination)
  $zip=[IO.Compression.ZipFile]::OpenRead($Archive)
  try{
    foreach($entry in $zip.Entries){
      if($entry.FullName.Contains(':') -or $entry.FullName.Contains('\') -or $entry.FullName -match '(^|/)\.\.(/|$)'){throw 'Unsafe component archive entry.'}
      $target=[IO.Path]::GetFullPath((Join-Path $root $entry.FullName))
      if(-not $target.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Component archive escapes its input directory.'}
      if((($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000){throw 'Component archive links are not allowed.'}
    }
  }finally{$zip.Dispose()}
  [IO.Compression.ZipFile]::ExtractToDirectory($Archive,$Destination)
}
$inputRoot=[IO.Path]::GetFullPath($OutputRoot)
if((Test-Path -LiteralPath $inputRoot) -and @(Get-ChildItem -LiteralPath $inputRoot -Force).Count){throw 'Use a new, empty input directory.'}
if($inputRoot.StartsWith('\\') -or $inputRoot -match '(?i)(^|[\\/])(WindowsApps|\.codex)([\\/]|$)'){throw 'Use an ordinary local build directory.'}
New-Item -ItemType Directory -Path $inputRoot -Force|Out-Null
$nativeRoot=Join-Path $inputRoot 'native';$electronRoot=Join-Path $inputRoot 'electron';$webRoot=Join-Path $inputRoot 'web'
foreach($dir in @($nativeRoot,$electronRoot,$webRoot,(Join-Path $nativeRoot 'resources'),(Join-Path $nativeRoot 'licenses'))){New-Item -ItemType Directory -Path $dir -Force|Out-Null}
function Read-Recipe([string]$Name){return Get-Content -LiteralPath (Join-Path $RecipeRoot $Name) -Raw|ConvertFrom-Json}
function Fetch-Checked([string]$Uri,[string]$Destination,[string]$Expected){
  $target=[uri]$Uri
  if($target.Scheme -ne 'https' -or $target.Host -notin @('github.com','nodejs.org')){throw 'Unexpected component source.'}
  $curlPath=Join-Path $env:SystemRoot 'System32\curl.exe'
  if(Test-Path -LiteralPath $curlPath -PathType Leaf){
    # -q must be first: do not load a user's curlrc, cookies or client settings.
    # Keep normal certificate verification and permit HTTPS redirects only.
    & $curlPath -q --fail --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 900 --max-redirs 10 --retry 2 --retry-delay 2 --silent --show-error --output $Destination $Uri
    if($LASTEXITCODE -ne 0){throw 'Public component download failed. Partial inputs were preserved; use a new empty input directory to retry.'}
  }else{
    Invoke-WebRequest -Uri $Uri -OutFile $Destination -UseBasicParsing -TimeoutSec 120 -MaximumRedirection 10
  }
  if((File-Sha256 $Destination) -ne $Expected.Replace('sha256:','')){throw 'Downloaded component digest mismatch.'}
}
$native=Read-Recipe 'public-native-provenance.json'
foreach($asset in $native.assets){
  if($asset.path -notmatch '^resources/[A-Za-z0-9._-]+\.exe$'){throw 'Unexpected native filename.'}
  $dest=Join-Path $nativeRoot $asset.path
  if($asset.path -eq 'resources/rg.exe'){
    $archive=Join-Path $inputRoot 'ripgrep.zip'
    Fetch-Checked $asset.url $archive $asset.archiveDigest
    $expanded=Join-Path $inputRoot 'ripgrep-extracted';Expand-CheckedZip $archive $expanded
    $matches=@(Get-ChildItem -LiteralPath $expanded -Recurse -File -Filter 'rg.exe')
    if($matches.Count -ne 1){throw 'Expected one official ripgrep executable.'}
    Copy-Item -LiteralPath $matches[0].FullName -Destination $dest
  }else{Fetch-Checked $asset.url $dest $asset.sha256}
  if((File-Sha256 $dest) -ne $asset.sha256){throw 'Native component bytes mismatch.'}
}
foreach($name in @('public-native-provenance.json','electron-provenance.json','node-provenance.json')){Copy-Item -LiteralPath (Join-Path $RecipeRoot $name) -Destination $nativeRoot}
Get-ChildItem -LiteralPath (Join-Path $RecipeRoot 'licenses') -File | Copy-Item -Destination (Join-Path $nativeRoot 'licenses')
$electron=Read-Recipe 'electron-provenance.json'
$electronArchive=Join-Path $inputRoot 'electron.zip';Fetch-Checked $electron.url $electronArchive $electron.archiveSha256
Expand-CheckedZip $electronArchive $electronRoot
foreach($entry in $electron.files){if($entry.path -match '(^|/)\.\.(/|$)' -or $entry.path.Contains(':') -or $entry.path.Contains('\')){throw 'Unsafe archive manifest path.'};if((File-Sha256 (Join-Path $electronRoot $entry.path)) -ne $entry.sha256){throw 'Electron member mismatch.'}}
$node=Read-Recipe 'node-provenance.json';Fetch-Checked $node.url (Join-Path $webRoot 'node.exe') $node.sha256
foreach($name in @('package.json','package-lock.json','LICENSE.node.txt','THIRD-PARTY-NOTICES.md')){Copy-Item -LiteralPath (Join-Path $RecipeRoot $name) -Destination $webRoot}
Push-Location $webRoot
try{& npm.cmd ci --ignore-scripts --no-audit --no-fund;if($LASTEXITCODE -ne 0){throw 'Pinned npm dependency preparation failed.'}}finally{Pop-Location}
Write-Output 'Public runtime inputs prepared. Run build-distribution.cjs to verify every input and create the release.'
