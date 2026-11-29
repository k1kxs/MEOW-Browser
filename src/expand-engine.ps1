param(
  [Parameter(Mandatory=$true)][string]$Archive,
  [Parameter(Mandatory=$true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
try {
  $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName
    if ($name.Contains('\') -or $name.Contains(':') -or $name.StartsWith('/') -or
        (($name -split '/') -contains '..')) { throw "Unsafe engine archive path" }
    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name))
    if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or
        -not $names.Add($target)) { throw "Conflicting engine archive path" }
  }
} finally {
  $zip.Dispose()
}
[IO.Compression.ZipFile]::ExtractToDirectory($Archive, $Destination)
