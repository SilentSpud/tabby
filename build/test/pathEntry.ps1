param([Parameter(Mandatory=$true)][string]$Fixture)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('tabby path test ' + [Guid]::NewGuid())
$install = Join-Path $root 'Tabby dir'
$keyPath = 'Software\TabbyPathTest'
$long = (1..400 | ForEach-Object { "C:\some\long\folder$_" }) -join ';'
$long = '%SystemRoot%\system32;' + $long
$S = [Microsoft.Win32.RegistryValueKind]::String
$E = [Microsoft.Win32.RegistryValueKind]::ExpandString
# Name, operation, seeded value (null: absent), kind, expected value
$cases = @(
    @('add-missing', 'add', $null, $E, '{0}'),
    @('add-append', 'add', 'A;B', $E, 'A;B;{0}'),
    @('add-trailing-separator', 'add', 'A;B;', $S, 'A;B;{0}'),
    @('add-empty', 'add', '', $E, '{0}'),
    @('add-long', 'add', $long, $E, "$long;{0}"),
    @('add-present', 'add', 'A;{1}\;B', $E, 'A;{1}\;B'),
    @('remove-all', 'remove', 'A;{0};B;{0}', $E, 'A;B'),
    @('remove-only', 'remove', '{0}', $S, ''),
    @('remove-first', 'remove', '{1}\;A;', $E, 'A;'),
    @('remove-long', 'remove', "$long;{0};X", $E, "$long;X"),
    @('remove-prefix', 'remove', 'A;{0}x;B', $E, 'A;{0}x;B'),
    @('remove-missing', 'remove', $null, $E, $null)
)
New-Item -ItemType Directory -Path $root | Out-Null
$results = @()
try {
    $process = Start-Process $Fixture -ArgumentList '/S',"/D=$install" -Wait -PassThru
    if ($process.ExitCode) { throw 'Fixture install failed' }
    foreach ($case in $cases) {
        $name, $operation, $seed, $kind, $expected = $case
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($keyPath, $false)
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($keyPath)
        if ($null -ne $seed) { $key.SetValue('Path', ($seed -f $install, $install.ToUpper()), $kind) }
        $key.Close()
        if ($operation -eq 'add') {
            $process = Start-Process $Fixture -ArgumentList '/S',"/D=$install" -Wait -PassThru
        } else {
            $process = Start-Process "$install\uninstall.exe" -ArgumentList '/S',"_?=$install" -Wait -PassThru
        }
        if ($process.ExitCode) { throw "Fixture failed: $name" }
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($keyPath)
        $actual = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
        $actualKind = if ($null -ne $actual) { $key.GetValueKind('Path') } else { $null }
        $key.Close()
        if ($null -ne $expected) { $expected = $expected -f $install, $install.ToUpper() }
        $passed = ($actual -ceq $expected) -and ($null -eq $actual -or $actualKind -eq $kind)
        if (-not $passed) { throw "Unexpected PATH for ${name}: [$actualKind] $actual" }
        $results += @{ Case = $name; Passed = $true }
    }
    $results | ConvertTo-Json
} finally {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($keyPath, $false)
    Remove-Item -LiteralPath $root -Recurse -Force
}
