param([Parameter(Mandatory)][string]$PreparedMirror)

$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$cache = (Resolve-Path -LiteralPath 'D:/OrbitChromiumBuild').Path
$owner = Get-Content -Raw -LiteralPath (Join-Path $cache 'orbit-cache.json') | ConvertFrom-Json
if ($owner.owner -ne 'orbit-chromium-source-cache-v1') { throw 'Unexpected cache owner' }
$staged = (Resolve-Path -LiteralPath $PreparedMirror).Path
if ((Split-Path -Parent $staged) -ne $cache -or (Split-Path -Leaf $staged) -notmatch '^swiftshader-pin-[0-9a-f]{32}$') {
    throw 'Prepared mirror must be a verified staging directory directly under the owned cache'
}
$mirrorParent = (Resolve-Path -LiteralPath (Join-Path $cache 'git-cache')).Path
if ((Split-Path -Parent $mirrorParent) -ne $cache) { throw 'Unexpected mirror parent' }
$mirror = Join-Path $mirrorParent 'swiftshader.googlesource.com-swiftshader'
$pin = '0f87bb2d3742c2992fd1a7dcb2f051eebf79299c'
$actual = git --git-dir $staged rev-parse refs/heads/orbit-pinned
if ($LASTEXITCODE -ne 0 -or $actual -ne $pin -or (Test-Path -LiteralPath (Join-Path $staged '.mirror_init'))) {
    throw 'Prepared mirror lacks the verified DEPS pin'
}

$priorLogLength = (Get-Item -LiteralPath (Join-Path $cache 'windows-deps.log')).Length
$syncReport = Join-Path $workspace 'research/octo/chromium-deps-stage.json'
$pipelineReport = Join-Path $workspace 'research/octo/chromium-build-pipeline.json'
do {
    Start-Sleep -Seconds 5
    try {
        $sync = Get-Content -Raw -LiteralPath $syncReport | ConvertFrom-Json
        $pipeline = Get-Content -Raw -LiteralPath $pipelineReport | ConvertFrom-Json
    } catch { continue }
    if ($sync.complete) { return }
} until ($sync.phase -eq 'failed' -and $pipeline.phase -eq 'failed')

$logPath = Join-Path $cache 'windows-deps.log'
$stream = [System.IO.File]::OpenRead($logPath)
try {
    $stream.Position = $priorLogLength
    $reader = [System.IO.StreamReader]::new($stream)
    $latest = $reader.ReadToEnd()
} finally { $stream.Dispose() }
if ($latest -notmatch 'swiftshader \(ERROR\)' -or $latest -notmatch 'ClobberNeeded') {
    throw 'Dependency sync failed for a different reason. Review the new log.'
}
if (Test-Path -LiteralPath $mirror) {
    $resolvedMirror = (Resolve-Path -LiteralPath $mirror).Path
    if ($resolvedMirror -ne $mirror) { throw 'Unexpected resolved mirror path' }
    $backup = Join-Path $mirrorParent ('swiftshader-incomplete-' + [guid]::NewGuid().ToString('N'))
    Move-Item -LiteralPath $resolvedMirror -Destination $backup
}
Move-Item -LiteralPath $staged -Destination $mirror
python (Join-Path $PSScriptRoot 'sync-chromium-windows-deps.py')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python (Join-Path $PSScriptRoot 'continue-chromium-build.py')
exit $LASTEXITCODE
