<#
  New-muse — per-user installer (R22) / trình cài theo người dùng. No admin rights, ExecutionPolicy untouched.
  Installs into %LOCALAPPDATA%\Programs\New-muse\app-<version> and keeps one previous version for rollback.
  NEVER touches data (%APPDATA%\New-muse, %LOCALAPPDATA%\New-muse) or the library folder.

  Run (inside the extracted folder):
    powershell -ExecutionPolicy Bypass -File .\install.ps1
  Roll back to the previous version (also works from <install folder>\tools, without the ZIP):
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Rollback
  Messages follow -Lang en|vi|zh|ja; without it, the app's saved language (ui-locale), else English.
  Build 3.3: every install keeps a verified copy of install.ps1 + uninstall.ps1 in <install folder>\tools and lists
  New-muse in Windows Settings › Apps (per user, HKCU) so EXE users can uninstall or roll back without the ZIP.
  -Gui shows failures in a message box (hidden runs started by the app or the uninstall window).
  Isolated lab only: NEW_MUSE_TEST=1 + NEW_MUSE_DATA redirect data, shortcuts and the Apps entry's data paths to that folder.
  Build 4.0: every install writes <install folder>\bin\new-muse.cmd (the `new-muse` command line). The standard install
  also adds that folder to this user's PATH so a new terminal finds `new-muse`; -NoPath skips that, and a custom folder
  or a lab never touches PATH (a second copy must not take over the command).
#>
[CmdletBinding()]
param(
  [switch]$Rollback,
  [string]$Target = '',
  [switch]$NoLaunch,
  [switch]$Gui,
  [switch]$CloseRunning,
  [switch]$NoPath,
  [string]$ResultFile = '',
  [ValidateSet('', 'en', 'vi', 'zh', 'ja')]
  [string]$Lang = '',
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\New-muse')
)

# Launched from PowerShell 7 (or an EXE started from it), Windows PowerShell inherits a module path without its
# own modules, so Get-FileHash / Get-CimInstance would be missing. Use Windows PowerShell's standard module path.
if ($PSVersionTable.PSVersion.Major -le 5) {
  $env:PSModulePath = @((Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'), (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'), (Join-Path $PSHOME 'Modules')) -join ';'
}
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2.0
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallRoot = $InstallRoot.TrimEnd('\')
$defaultRoot = Join-Path $env:LOCALAPPDATA 'Programs\New-muse'

# Isolated lab (never set on a user's machine): data, shortcuts and the Apps entry point into NEW_MUSE_DATA.
$labData = if ($env:NEW_MUSE_TEST -eq '1' -and $env:NEW_MUSE_DATA) { $env:NEW_MUSE_DATA.TrimEnd('\') } else { '' }
$roamingDir = if ($labData) { Join-Path $labData 'roaming' } else { Join-Path $env:APPDATA 'New-muse' }

# R120/R124: the same language as the app. An explicit -Lang (the EXE's language page) also becomes the app's first
# language when the app has none saved yet; without -Lang, use the app's saved language, else English (the default).
$localeFile = Join-Path $roamingDir 'ui-locale'
$savedLang = ''
if (Test-Path $localeFile) {
  try { $savedLang = (Get-Content $localeFile -Raw -ErrorAction Stop).Trim() } catch { $savedLang = '' }
  if ($savedLang -notin @('en', 'vi', 'zh', 'ja')) { $savedLang = '' }
}
$explicitLang = [bool]$Lang
if (-not $Lang) { $Lang = if ($savedLang) { $savedLang } else { 'en' } }
function T([string]$en, [string]$vi, [string]$zh, [string]$ja) {
  switch ($Lang) { 'vi' { return $vi }; 'zh' { return $zh }; 'ja' { return $ja }; default { return $en } }
}

function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Fail([string]$msg) {
  Write-Host ''; Write-Host $msg -ForegroundColor Red
  # The EXE runs this script hidden; it reads this file to show the real reason instead of a generic error.
  if ($ResultFile) { try { [IO.File]::WriteAllText($ResultFile, $msg, (New-Object Text.UTF8Encoding($true))) } catch {} }
  # Hidden runs started by the app (rollback) or the uninstall window have no console: show the reason.
  if ($Gui) {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      [void][System.Windows.Forms.MessageBox]::Show($msg, 'New-muse', 'OK', 'Warning')
    } catch {}
  }
  exit 1
}

# Any error not handled below still reaches the EXE's dialog with its real reason (never a silent exit).
trap { Fail ((T 'Setup stopped: {0}' 'Cài đặt dừng lại: {0}' '安装已停止：{0}' 'セットアップを中止しました：{0}') -f $_.Exception.Message) }

# Same function, same text in uninstall.ps1 (checked by desktop/test/installer-scripts.test.ts).
function Test-CliRun($p) {
  # Build 4.0: a `new-muse` command runs New-muse.exe as a plain script host (resources\cli\new-muse.mjs on its command
  # line). It holds no data and is not "the app running". A command line we cannot read never counts as one.
  return [bool]$p.ExecutablePath -and [bool]$p.CommandLine -and ($p.CommandLine -match '\\resources\\cli\\new-muse\.mjs')
}

function Test-AppRunning {
  # Win32_Process sees the app in every Windows session (an RDP desktop while this runs over SSH or as another
  # logon); Get-Process returns no Path for those, which once let an install proceed over a running app.
  $procs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='New-muse.exe'" -ErrorAction SilentlyContinue)
  foreach ($p in $procs) {
    # A path we cannot read is treated as running: never install over a possibly running copy.
    if (-not $p.ExecutablePath) { return $true }
    if (Test-CliRun $p) { continue }
    if ($p.ExecutablePath.StartsWith($InstallRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

# Same function, same text in uninstall.ps1 (checked by desktop/test/installer-scripts.test.ts).
function Stop-CliRuns {
  # A `new-muse` command still running from this install folder keeps New-muse.exe open, which would block replacing
  # or removing that version. It is ended, never the app: the command keeps nothing that could be lost.
  $runs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='New-muse.exe'" -ErrorAction SilentlyContinue |
    Where-Object { (Test-CliRun $_) -and $_.ExecutablePath.StartsWith($InstallRoot + '\', [StringComparison]::OrdinalIgnoreCase) })
  foreach ($p in $runs) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch {} }
  if ($runs.Count) { Start-Sleep -Milliseconds 500 }
}

function Get-InstalledVersions {
  if (-not (Test-Path $InstallRoot)) { return @() }
  # Only complete versions: never a leftover backup (app-<v>.bak-xxxx) from an interrupted install.
  return @(Get-ChildItem -Path $InstallRoot -Directory -Filter 'app-*' |
    Where-Object { $_.Name -notmatch '\.bak-' -and (Test-Path (Join-Path $_.FullName 'New-muse.exe')) } |
    Sort-Object LastWriteTime -Descending)
}

function Get-ShortcutPaths {
  if ($labData) { return @((Join-Path $labData 'shortcuts\Start Menu\New-muse.lnk'), (Join-Path $labData 'shortcuts\Desktop\New-muse.lnk')) }
  return @((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\New-muse.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'New-muse.lnk'))
}

function Register-Shortcuts([string]$exe) {
  # The app's own writer sets the AppUserModelID + toast activator CLSID that Windows notifications need. A lab run
  # skips it: that writer always targets the real Start Menu and Desktop.
  if (-not $labData) {
    $result = Join-Path $env:TEMP 'new-muse-shortcuts.json'
    Remove-Item $result -ErrorAction SilentlyContinue
    $proc = Start-Process -FilePath $exe -ArgumentList '--register-shortcuts' -PassThru -WindowStyle Hidden
    if (-not $proc.WaitForExit(30000)) { try { $proc.Kill() } catch {} }
  }
  # Safety net: if the app's writer did not produce a link pointing at this version, write a plain one here.
  $startMenu, $desktop = Get-ShortcutPaths
  $icon = Join-Path (Split-Path -Parent $exe) 'resources\icon.ico'
  $wsh = New-Object -ComObject WScript.Shell
  foreach ($lnk in @($startMenu, $desktop)) {
    $l = $wsh.CreateShortcut($lnk)
    if ((Test-Path $lnk) -and $l.TargetPath -eq $exe) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $lnk) | Out-Null
    $l.TargetPath = $exe
    $l.WorkingDirectory = Split-Path -Parent $exe
    if (Test-Path $icon) { $l.IconLocation = "$icon,0" }
    $l.Description = 'New-muse'
    $l.Save()
  }
  if (-not (Test-Path $startMenu)) { throw (T 'Could not create the Start Menu shortcut' 'Không tạo được lối tắt Start Menu' '无法创建开始菜单快捷方式' 'スタートメニューのショートカットを作成できませんでした') }
}

function Write-Current([string]$version) {
  Set-Content -Path (Join-Path $InstallRoot 'current.txt') -Value $version -Encoding ASCII
}

# Same function, same text in uninstall.ps1 (checked by desktop/test/installer-scripts.test.ts).
function Get-UninstallKeyName {
  if ($InstallRoot.TrimEnd('\') -ieq $defaultRoot.TrimEnd('\')) { return 'New-muse' }
  $sha = [Security.Cryptography.SHA256]::Create()
  $hex = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($InstallRoot.TrimEnd('\').ToLowerInvariant())) | Select-Object -First 4 | ForEach-Object { $_.ToString('x2') })
  return "New-muse-$hex"
}

function Save-Tools {
  # AC-UNI-02: keep the verified scripts so uninstall and rollback work without the ZIP (EXE users never see it).
  $tools = Join-Path $InstallRoot 'tools'
  if ($here.TrimEnd('\') -ieq $tools) { return }
  New-Item -ItemType Directory -Force -Path $tools | Out-Null
  foreach ($name in @('install.ps1', 'uninstall.ps1')) {
    $tmp = Join-Path $tools ".$name.new"
    Copy-Item -Path (Join-Path $here $name) -Destination $tmp -Force
    Move-Item -Path $tmp -Destination (Join-Path $tools $name) -Force
  }
}

function Register-Uninstall([string]$version) {
  # AC-UNI-01: Windows Settings › Apps entry for this user (no admin rights). Only an Uninstall button (no Modify/Repair).
  $uninstaller = Join-Path $InstallRoot 'tools\uninstall.ps1'
  if (-not (Test-Path $uninstaller)) { return }
  $appDir = Join-Path $InstallRoot "app-$version"
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $extra = ''
  if ($InstallRoot -ine $defaultRoot) { $extra += " -InstallRoot `"$InstallRoot`"" }
  if ($labData) { $extra += " -LabData `"$labData`"" }
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$(Get-UninstallKeyName)"
  $kb = 0
  try { $kb = [int][Math]::Ceiling(((Get-ChildItem -Path $appDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum) / 1KB) } catch {}
  New-Item -Path $key -Force | Out-Null
  $name = if ($InstallRoot -ieq $defaultRoot) { 'New-muse' } else { "New-muse ($InstallRoot)" }
  $values = [ordered]@{
    DisplayName          = $name
    DisplayVersion       = $version
    Publisher            = 'New-muse Contributors'
    DisplayIcon          = "$(Join-Path $appDir 'New-muse.exe'),0"
    InstallLocation      = $InstallRoot
    InstallDate          = (Get-Date).ToString('yyyyMMdd')
    UninstallString      = "`"$ps`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$uninstaller`" -Gui$extra"
    QuietUninstallString = "`"$ps`" -NoProfile -ExecutionPolicy Bypass -File `"$uninstaller`"$extra"
    URLInfoAbout         = 'https://golsaysea.github.io/new-muse'
    URLUpdateInfo        = 'https://golsaysea.github.io/new-muse/#download'
    HelpLink             = 'https://github.com/golsaysea/new-muse/issues'
  }
  foreach ($k in $values.Keys) { New-ItemProperty -Path $key -Name $k -Value $values[$k] -PropertyType String -Force | Out-Null }
  foreach ($k in @('NoModify', 'NoRepair')) { New-ItemProperty -Path $key -Name $k -Value 1 -PropertyType DWord -Force | Out-Null }
  New-ItemProperty -Path $key -Name 'EstimatedSize' -Value $kb -PropertyType DWord -Force | Out-Null
}

function Save-Cli {
  # AC-API-06: the `new-muse` command line. One launcher that never changes with the version: it reads current.txt and
  # starts that version's own copy with the app's runtime, so an update or a rollback needs no new file here.
  $bin = Join-Path $InstallRoot 'bin'
  New-Item -ItemType Directory -Force -Path $bin | Out-Null
  $lines = @(
    '@echo off',
    'rem New-muse command line. Written by the installer; starts the version named in current.txt.',
    'setlocal',
    'set "M4_ROOT=%~dp0.."',
    'set "M4_VER="',
    'if exist "%M4_ROOT%\current.txt" set /p M4_VER=<"%M4_ROOT%\current.txt"',
    'set "M4_APP=%M4_ROOT%\app-%M4_VER%"',
    'if not exist "%M4_APP%\resources\cli\new-muse.mjs" goto missing',
    'set ELECTRON_RUN_AS_NODE=1',
    '"%M4_APP%\New-muse.exe" "%M4_APP%\resources\cli\new-muse.mjs" %*',
    'exit /b %ERRORLEVEL%',
    ':missing',
    'echo new-muse: the installed New-muse ^(%M4_VER%^) has no command line. Install the current version from https://golsaysea.github.io/new-muse/#download 1>&2',
    'exit /b 1'
  )
  $tmp = Join-Path $bin '.new-muse.cmd.new'
  [IO.File]::WriteAllText($tmp, (($lines -join "`r`n") + "`r`n"), [Text.Encoding]::ASCII)
  Move-Item -Path $tmp -Destination (Join-Path $bin 'new-muse.cmd') -Force
}

function Register-CliPath {
  # Only the standard install and never a lab: a second copy must not take over the `new-muse` a terminal finds.
  # Returns whether a new terminal of this user finds the command.
  if ($NoPath -or $labData -or ($InstallRoot -ine $defaultRoot)) { return $false }
  $bin = Join-Path $InstallRoot 'bin'
  $envKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try {
    # Read and write the value as it is stored (unexpanded), so entries such as %USERPROFILE%\bin stay as they are.
    $raw = [string]$envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = if ($raw) { $envKey.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $entries = @($raw.Split(';') | Where-Object { $_.Trim() })
    foreach ($e in $entries) {
      if ([Environment]::ExpandEnvironmentVariables($e).Trim().TrimEnd('\') -ieq $bin) { return $true }
    }
    $envKey.SetValue('Path', ((@($entries) + $bin) -join ';'), $kind)
  } finally { $envKey.Close() }
  # Windows tells running programs (Explorer, so every new terminal) about the change when a user variable is set
  # through .NET; clearing a name nobody uses sends that notice without changing anything else.
  try { [Environment]::SetEnvironmentVariable('NEW_MUSE_PATH_NOTICE', '', 'User') } catch {}
  return $true
}

function Write-FirstLanguage {
  # Only a language picked in the EXE, and only when the app has never saved one: an in-app choice always wins.
  if (-not $explicitLang -or $savedLang) { return }
  try {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $localeFile) | Out-Null
    [IO.File]::WriteAllText($localeFile, $Lang)
  } catch { Say (T 'Could not save the language choice (skipped).' 'Không lưu được lựa chọn ngôn ngữ (bỏ qua).' '无法保存语言选择（已跳过）。' '言語の選択を保存できませんでした（スキップしました）。') 'Yellow' }
}

Say (T 'New-muse — setup' 'New-muse — cài đặt' 'New-muse — 安装' 'New-muse — セットアップ') 'White'
if ((Test-AppRunning) -and $CloseRunning) {
  # Ask the running copy to quit the normal way (same as tray → Quit), so its data is saved; never force-kill.
  Say (T 'Closing New-muse…' 'Đang đóng New-muse…' '正在关闭 New-muse…' 'New-museを終了しています…')
  $exes = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='New-muse.exe'" -ErrorAction SilentlyContinue |
    ForEach-Object { $_.ExecutablePath } |
    Where-Object { $_ -and $_.StartsWith($InstallRoot, [StringComparison]::OrdinalIgnoreCase) })
  $exes += @(Get-InstalledVersions | ForEach-Object { Join-Path $_.FullName 'New-muse.exe' })
  foreach ($e in ($exes | Select-Object -Unique)) {
    if (Test-Path $e) { try { Start-Process -FilePath $e -ArgumentList '--quit' -WindowStyle Hidden } catch {} }
    break
  }
  $deadline = (Get-Date).AddSeconds(45)
  while ((Test-AppRunning) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  Start-Sleep -Seconds 1
}
if (Test-AppRunning) { Fail (T 'Quit New-muse first (right-click the tray icon → Quit), then run the installer again.' 'Hãy thoát New-muse trước (chuột phải biểu tượng dưới khay → Thoát), rồi chạy lại lệnh cài.' '请先退出 New-muse（右键点击托盘图标 → 退出），再重新运行安装程序。' '先にNew-museを終了してください（トレイアイコンを右クリック → 終了）。その後、インストーラーをもう一度実行してください。') }

# An earlier install that was interrupted (window closed, power cut) can leave a staging folder behind; nothing
# uses it once we get here, so clear it before starting.
if (Test-Path $InstallRoot) {
  Get-ChildItem -Path $InstallRoot -Directory -Filter '.staging-*' -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-Item -Recurse -Force $_.FullName -ErrorAction SilentlyContinue }
}

# ---------------------------------------------------------------- rollback
if ($Rollback) {
  $versions = Get-InstalledVersions
  $current = if (Test-Path (Join-Path $InstallRoot 'current.txt')) { (Get-Content (Join-Path $InstallRoot 'current.txt') -Raw).Trim() } else { '' }
  $prev = if ($Target) { $versions | Where-Object { $_.Name -eq "app-$Target" } | Select-Object -First 1 } else { $versions | Where-Object { $_.Name -ne "app-$current" } | Select-Object -First 1 }
  if (-not $prev) { Fail (T 'There is no previous version to roll back to.' 'Không có bản trước để quay lại.' '没有可回退的旧版本。' '戻せる以前のバージョンがありません。') }
  Say (T 'Note: data written after the upgrade may be missing in the older version. Data backups are in %APPDATA%\New-muse\backups.' 'Lưu ý: dữ liệu ghi sau lần nâng cấp có thể không có trong bản cũ. Bản sao lưu dữ liệu nằm trong %APPDATA%\New-muse\backups.' '注意：升级后写入的数据可能无法在旧版本中读取。数据备份位于 %APPDATA%\New-muse\backups。' '注意：アップグレード後に保存したデータは、旧バージョンでは表示できない場合があります。データのバックアップは%APPDATA%\New-muse\backupsにあります。') 'Yellow'
  $ver = $prev.Name.Substring(4)
  Register-Shortcuts (Join-Path $prev.FullName 'New-muse.exe')
  Write-Current $ver
  try { Register-Uninstall $ver } catch { Say ((T 'Windows Apps entry not updated: {0}' 'Chưa cập nhật được mục trong Ứng dụng của Windows: {0}' '未能更新 Windows 应用列表中的条目：{0}' 'Windowsのアプリ一覧を更新できませんでした：{0}') -f $_.Exception.Message) 'Yellow' }
  # The rolled-back version keeps its folder date fresh, so the next -Rollback finds the newer one as "previous".
  try { (Get-Item $prev.FullName).LastWriteTime = Get-Date } catch {}
  Say ((T 'Now using version {0}.' 'Đã chuyển sang bản {0}.' '现已切换到版本 {0}。' 'バージョン{0}に切り替えました。') -f $ver) 'Green'
  if (-not $NoLaunch) { Start-Process -FilePath (Join-Path $prev.FullName 'New-muse.exe') }
  exit 0
}

# ---------------------------------------------------------------- verify package (SHA-256)
$sumsFile = Join-Path $here 'SHA256SUMS.txt'
if (-not (Test-Path $sumsFile)) { Fail (T 'The package is missing SHA256SUMS.txt.' 'Gói cài thiếu tệp SHA256SUMS.txt.' '安装包缺少 SHA256SUMS.txt。' 'パッケージにSHA256SUMS.txtがありません。') }
$expected = @{}
foreach ($line in Get-Content $sumsFile) {
  if ($line -match '^([0-9A-Fa-f]{64})\s+(.+)$') { $expected[$Matches[2].Trim()] = $Matches[1].ToUpper() }
}
foreach ($name in @('app.zip', 'install.ps1', 'uninstall.ps1', 'version.txt')) {
  $f = Join-Path $here $name
  if (-not (Test-Path $f) -or -not $expected.ContainsKey($name)) { Fail ((T 'The package does not match its checksums ({0} is missing).' 'Gói cài không khớp mã kiểm tra (thiếu {0}).' '安装包与校验值不符（缺少 {0}）。' 'パッケージのチェックサムが一致しません（{0}がありません）。') -f $name) }
  $actual = (Get-FileHash -Path $f -Algorithm SHA256).Hash.ToUpper()
  if ($actual -ne $expected[$name]) { Fail ((T 'The package does not match its checksums ({0}). Download it again.' 'Gói cài không khớp mã kiểm tra ({0}). Hãy tải lại gói.' '安装包与校验值不符（{0}）。请重新下载。' 'パッケージのチェックサムが一致しません（{0}）。もう一度ダウンロードしてください。') -f $name) }
}
$version = (Get-Content (Join-Path $here 'version.txt') -Raw).Trim()
if ($version -notmatch '^[0-9A-Za-z.\-]+$') { Fail (T 'The version in the package is not valid.' 'Phiên bản trong gói không hợp lệ.' '安装包中的版本号无效。' 'パッケージのバージョン番号が無効です。') }
Say ((T 'Package verified — version {0}' 'Gói hợp lệ — phiên bản {0}' '安装包校验通过 — 版本 {0}' 'パッケージを検証しました — バージョン{0}') -f $version) 'Green'
Stop-CliRuns

# ---------------------------------------------------------------- install
New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
$target = Join-Path $InstallRoot "app-$version"
$staging = Join-Path $InstallRoot ".staging-$version-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$backup = $null
$prevCurrent = if (Test-Path (Join-Path $InstallRoot 'current.txt')) { (Get-Content (Join-Path $InstallRoot 'current.txt') -Raw).Trim() } else { '' }
try {
  Say (T 'Extracting…' 'Đang giải nén…' '正在解压…' '展開しています…')
  # .NET extraction: much faster than Expand-Archive on Windows PowerShell 5.1 for the ~1,000 files of the app.
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $here 'app.zip'), $staging)
  if (-not (Test-Path (Join-Path $staging 'New-muse.exe'))) { throw (T 'The package has no New-muse.exe' 'Gói thiếu New-muse.exe' '安装包中没有 New-muse.exe' 'パッケージにNew-muse.exeがありません') }
  if (Test-Path $target) {
    $backup = "$target.bak-$([guid]::NewGuid().ToString('N').Substring(0,6))"
    Move-Item -Path $target -Destination $backup
  }
  Move-Item -Path $staging -Destination $target
  Register-Shortcuts (Join-Path $target 'New-muse.exe')
  Write-Current $version
  if ($backup) { Remove-Item -Recurse -Force $backup }
} catch {
  $installError = $_.Exception.Message
  Say ((T 'Install error: {0}. Restoring…' 'Cài lỗi: {0}. Đang khôi phục…' '安装出错：{0}。正在恢复…' 'インストールエラー：{0}。復元しています…') -f $_.Exception.Message) 'Yellow'
  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue }
  if ($backup -and (Test-Path $backup)) {
    if (Test-Path $target) { Remove-Item -Recurse -Force $target -ErrorAction SilentlyContinue }
    Move-Item -Path $backup -Destination $target
  } elseif ((Test-Path $target) -and ($prevCurrent -ne $version)) {
    Remove-Item -Recurse -Force $target -ErrorAction SilentlyContinue
  }
  if ($prevCurrent) {
    $prevExe = Join-Path $InstallRoot "app-$prevCurrent\New-muse.exe"
    if (Test-Path $prevExe) { try { Register-Shortcuts $prevExe } catch {} }
  }
  Fail ((T 'Installation failed: {0}. The previous version (if any) is unchanged.' 'Không cài được: {0}. Bản cũ (nếu có) vẫn giữ nguyên.' '安装失败：{0}。旧版本（如有）未被更改。' 'インストールに失敗しました：{0}。以前のバージョン（ある場合）は変更されていません。') -f $installError)
}

# Keep exactly one previous version (R22).
$keepPrev = Get-InstalledVersions | Where-Object { $_.Name -ne "app-$version" } | Select-Object -First 1
foreach ($d in (Get-InstalledVersions | Where-Object { $_.Name -ne "app-$version" -and (-not $keepPrev -or $_.FullName -ne $keepPrev.FullName) })) {
  try { Remove-Item -Recurse -Force $d.FullName } catch { Say ((T 'Could not remove old version {0} (skipped).' 'Không xoá được bản cũ {0} (bỏ qua).' '无法删除旧版本 {0}（已跳过）。' '旧バージョン{0}を削除できませんでした（スキップしました）。') -f $d.Name) 'Yellow' }
}
Get-ChildItem -Path $InstallRoot -Directory -Filter '.staging-*' -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item -Recurse -Force $_.FullName -ErrorAction SilentlyContinue }
Write-FirstLanguage
# The app is installed at this point; a failure below only costs the Apps entry, never the install.
try { Save-Tools; Register-Uninstall $version } catch { Say ((T 'Windows Apps entry not added: {0}' 'Chưa thêm được mục trong Ứng dụng của Windows: {0}' '未能添加 Windows 应用列表中的条目：{0}' 'Windowsのアプリ一覧に追加できませんでした：{0}') -f $_.Exception.Message) 'Yellow' }
# The command line is an extra as well: without it the app works the same.
$cliOnPath = $false
$cliReady = $false
try { Save-Cli; $cliReady = $true; $cliOnPath = Register-CliPath } catch { Say ((T 'The new-muse command line was not set up: {0}' 'Chưa cài được dòng lệnh new-muse: {0}' '未能设置 new-muse 命令行：{0}' 'new-museコマンドラインを設定できませんでした：{0}') -f $_.Exception.Message) 'Yellow' }

Say ''
Say ((T 'Installed New-muse {0} in {1}' 'Đã cài New-muse {0} vào {1}' '已将 New-muse {0} 安装到 {1}' 'New-muse {0}を{1}にインストールしました') -f $version, $target) 'Green'
Say (T 'Shortcuts are on the Start Menu and Desktop. Your data and library are kept.' 'Có lối tắt ở Start Menu và Desktop. Dữ liệu và thư viện của anh được giữ nguyên.' '快捷方式已添加到开始菜单和桌面。你的数据和素材库都已保留。' 'スタートメニューとデスクトップにショートカットを作成しました。データとライブラリはそのまま残っています。') 'Gray'
if ($cliOnPath) {
  Say (T 'Command line: open a new terminal and type  new-muse --help' 'Dòng lệnh: mở một cửa sổ dòng lệnh mới rồi gõ  new-muse --help' '命令行：打开新的终端并输入  new-muse --help' 'コマンドライン：新しいターミナルを開いて  new-muse --help と入力してください') 'Gray'
} elseif ($cliReady) {
  Say ((T 'Command line: {0}' 'Dòng lệnh: {0}' '命令行：{0}' 'コマンドライン：{0}') -f (Join-Path $InstallRoot 'bin\new-muse.cmd')) 'Gray'
}
if (-not $NoLaunch) { Start-Process -FilePath (Join-Path $target 'New-muse.exe') }
exit 0
