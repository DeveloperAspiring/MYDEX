#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--overwrite') args.overwrite = true;
    else if (['--source-runtime', '--native-runtime', '--app-dir', '--out', '--web-runtime', '--electron-runtime', '--default-data-dir', '--workspace-root'].includes(key) && argv[i + 1]) args[key.slice(2)] = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${key}`);
  }
  if ((!args['source-runtime'] && !args['native-runtime']) || !args['app-dir'] || !args.out) throw new Error('Usage: node build-portable.cjs (--native-runtime PUBLIC_COMPONENTS | --source-runtime INSTALLED_APP) --app-dir MYDEX_SOURCE --out OUTPUT [--default-data-dir EXISTING_LOCAL_PROFILE] [--workspace-root BUILD_ROOT] [--overwrite]');
  if (args['source-runtime'] && args['native-runtime']) throw new Error('Choose one native runtime source');
  if (args['native-runtime'] && !args['electron-runtime']) throw new Error('Public native runtime requires official Electron');
  return args;
}

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fileHash(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
  try { let read; while ((read = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function inside(file, root) { return path.resolve(file).toLowerCase().startsWith((path.resolve(root) + path.sep).toLowerCase()); }
function assertRegular(file) { const s = fs.lstatSync(file); if (!s.isFile() || s.isSymbolicLink()) throw new Error(`Regular file required: ${file}`); }
function validateLocalPath(value) {
  const directory = path.resolve(value);
  if (directory.startsWith('\\\\') || /[\r\n\0"]/.test(directory) || directory.split(/[\\/]/).some(part => /^(\.codex|WindowsApps)$/i.test(part))) throw new Error('Profile/output must be a safe local directory');
  for (let current = directory; ; current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('Profile/output reparse points are not allowed');
    if (path.dirname(current) === current) break;
  }
  return directory;
}
function validateDefaultDataDirectory(value) {
  const directory = validateLocalPath(value);
  if (!fs.statSync(directory).isDirectory()) throw new Error('Default profile must be an existing directory');
  return directory;
}

function packCleanApp(appDir, output) {
  const payloads = [];
  const packedFiles = [];
  let offset = 0;
  function addFile(file, relative) {
    assertRegular(file);
    const bytes = fs.readFileSync(file);
    const blocks = [];
    for (let p = 0; p < bytes.length; p += 4194304) blocks.push(sha(bytes.subarray(p, p + 4194304)));
    const entry = { size: bytes.length, offset: String(offset), integrity: { algorithm: 'SHA256', hash: sha(bytes), blockSize: 4194304, blocks } };
    payloads.push(bytes); offset += bytes.length;
    packedFiles.push({ path: relative.replaceAll('\\', '/'), size: bytes.length, sha256: sha(bytes) });
    return entry;
  }
  function addDirectory(directory, prefix) {
    const files = {};
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Regular directory required: ${directory}`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (entry.isSymbolicLink()) throw new Error(`Symlink not allowed in app package: ${entry.name}`);
      const source = path.join(directory, entry.name), relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) files[entry.name] = { files: addDirectory(source, relative) };
      else if (entry.isFile()) files[entry.name] = addFile(source, relative);
    }
    return files;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  if (typeof pkg.main !== 'string' || !inside(path.resolve(appDir, pkg.main), appDir)) throw new Error('package.main must point inside app source');
  const files = { 'package.json': addFile(path.join(appDir, 'package.json'), 'package.json') };
  for (const directory of ['src', 'ui']) files[directory] = { files: addDirectory(path.join(appDir, directory), directory) };
  if (!packedFiles.some(file => file.path === pkg.main.replaceAll('\\', '/').replace(/^\.\//, ''))) throw new Error('package.main is not included in the clean package');
  const headerJSON = Buffer.from(JSON.stringify({ files }));
  const pickleSize = 8 + Math.ceil(headerJSON.length / 4) * 4;
  const header = Buffer.alloc(8 + pickleSize);
  header.writeUInt32LE(4, 0); header.writeUInt32LE(pickleSize, 4); header.writeUInt32LE(pickleSize - 4, 8); header.writeUInt32LE(headerJSON.length, 12); headerJSON.copy(header, 16);
  fs.writeFileSync(output, Buffer.concat([header, ...payloads]));
  return { members: packedFiles, header_json_sha256: sha(headerJSON), asar_sha256: fileHash(output), size: header.length + offset };
}

function stampCopy(executable, headerHash) {
  const bytes = fs.readFileSync(executable);
  const prefix = Buffer.from('[{"file":"resources\\\\app.asar","alg":"SHA256","value":"');
  const index = bytes.indexOf(prefix);
  if (index < 0 || bytes.indexOf(prefix, index + 1) >= 0) throw new Error('Expected unique native ASAR integrity metadata; refusing unsupported runtime');
  const offset = index + prefix.length;
  const before = bytes.subarray(offset, offset + 64).toString('ascii');
  if (!/^[0-9a-f]{64}$/.test(before)) throw new Error('Native ASAR metadata is invalid');
  const executableBefore = sha(bytes);
  bytes.write(headerHash, offset, 64, 'ascii');
  fs.writeFileSync(executable, bytes);
  return { metadata_hash_offset: offset, metadata_before: before, metadata_after: headerHash, executable_sha256_before: executableBefore, executable_sha256_after: sha(bytes), integrity_check_disabled: false };
}

function build(args) {
  const workspace = validateLocalPath(args['workspace-root'] || process.cwd());
  const source = path.resolve(args['native-runtime'] || args['source-runtime']);
  const appDir = path.resolve(args['app-dir']);
  const out = validateLocalPath(args.out);
  const defaultDataDirectory = args['default-data-dir'] ? validateDefaultDataDirectory(args['default-data-dir']) : null;
  const electronRoot=args['electron-runtime']?path.resolve(args['electron-runtime']):null;
  if(electronRoot){if(!inside(electronRoot,workspace)||inside(electronRoot,out)||inside(out,electronRoot))throw new Error('Official Electron runtime must be a separate workspace directory');assertRegular(path.join(electronRoot,'electron.exe'));assertRegular(path.join(electronRoot,'LICENSE'));}
  if (!inside(appDir, workspace) || !inside(out, workspace)) throw new Error('App source and output must remain inside the selected build workspace');
  if (out.toLowerCase() === source.toLowerCase() || inside(source, out) || inside(out, source)) throw new Error('Runtime source and output must be separate');
  if (inside(appDir, out) || inside(out, appDir) || appDir === out) throw new Error('App source and output must be separate');
  const manifestFile = path.join(out, 'mydex-build-manifest.json');
  // Do not leave a previous release's profile pointer active when rebuilding
  // without an explicit default. Refuse rather than silently changing it.
  if (!defaultDataDirectory && fs.existsSync(path.join(out, 'Mydex.default-data-dir'))) throw new Error('Existing output has a default profile; specify --default-data-dir or use a fresh output');
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    if (!args.overwrite) throw new Error('Output already contains files; use --overwrite only for a prior Mydex build');
    if (!fs.existsSync(manifestFile) || JSON.parse(fs.readFileSync(manifestFile, 'utf8')).generated_by !== 'mydex-build-portable-v1') throw new Error('Refusing to overwrite an unrecognized output directory');
  }
  if (!args['native-runtime']) assertRegular(path.join(source, 'ChatGPT.exe'));
  assertRegular(path.join(source, 'resources', 'codex.exe'));
  const manifest = { generated_by: 'mydex-build-portable-v1', stage: 'building', source_runtime: source, original_app_asar_sha256: fs.existsSync(path.join(source, 'resources', 'app.asar')) ? fileHash(path.join(source, 'resources', 'app.asar')) : null, app_source: appDir, output: out, source_files: [], product_name: 'Mydex', excludes: ['original resources/app.asar', 'original resources/app.asar.unpacked', 'original plugins', 'original skills', 'original telemetry/cloud JavaScript', 'original Codex.exe update trampoline', 'source tests/scripts/node_modules/data'], source_installation_modified: false };
  fs.mkdirSync(path.join(out, 'resources'), { recursive: true });
  if(electronRoot)manifest.official_electron_runtime={path:electronRoot,version:fs.readFileSync(path.join(electronRoot,'version'),'utf8').trim(),executable_sha256:fileHash(path.join(electronRoot,'electron.exe')),vendor_binary_unmodified:true,fuses_changed:false,tls:'Chromium native with certificate validation; checked TCP proxy'};
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  function copy(sourceFile, relative) {
    assertRegular(sourceFile);
    const dest = path.join(out, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const sourceHash = fileHash(sourceFile);
    fs.copyFileSync(sourceFile, dest);
    if (fileHash(dest) !== sourceHash) throw new Error(`Copy hash mismatch: ${relative}`);
    manifest.source_files.push({ path: relative.replaceAll('\\', '/'), source: sourceFile, origin: inside(sourceFile, appDir) ? 'clean_app_source' : 'copied_runtime', size: fs.statSync(sourceFile).size, source_sha256: sourceHash });
  }
  // Official Electron can replace the restricted Owl UI runtime. The native
  // local engine/helpers still come from the separate source runtime below.
  const browserRuntime=electronRoot||source;
  for (const entry of fs.readdirSync(browserRuntime, { withFileTypes: true })) {
    if (entry.isFile() && entry.name !== 'Codex.exe') copy(path.join(browserRuntime, entry.name), electronRoot&&entry.name==='electron.exe'?'ChatGPT.exe':entry.name);
  }
  const localeRoot = path.join(browserRuntime, 'locales');
  if (fs.existsSync(localeRoot)) for (const entry of fs.readdirSync(localeRoot, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Unexpected nested locale directory');
    copy(path.join(localeRoot, entry.name), `locales/${entry.name}`);
  }
  const helperNames = ['codex.exe', 'codex-command-runner.exe', 'codex-windows-sandbox-service.exe', 'codex-windows-sandbox-setup.exe', 'codex-code-mode-host.exe', 'rg.exe'];
  for (const name of helperNames) {
    const file = path.join(source, 'resources', name);
    if (fs.existsSync(file)) copy(file, `resources/${name}`);
    else if (name === 'codex.exe') throw new Error('Local engine is missing');
  }
  manifest.clean_app = packCleanApp(appDir, path.join(out, 'resources', 'app.asar'));
  // Owl's native file loader cannot read HTML from app.asar. Keep our clean UI
  // and preload as regular files; original cloud assets are never copied.
  function copyCleanDirectory(directory, relative) {
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Regular directory required: ${directory}`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Clean UI symlinks are not allowed');
      if (entry.isDirectory()) copyCleanDirectory(path.join(directory, entry.name), `${relative}/${entry.name}`);
      else if (entry.isFile()) copy(path.join(directory, entry.name), `${relative}/${entry.name}`);
    }
  }
  copyCleanDirectory(path.join(appDir, 'ui'), 'resources/mydex-ui');
  copy(path.join(appDir, 'src', 'preload.cjs'), 'resources/mydex-preload.cjs');
  copy(path.join(appDir, 'src', 'apply-patch-helper.cjs'), 'resources/mydex-apply-patch.cjs');
  if (args['web-runtime']) {
    const webRuntime = path.resolve(args['web-runtime']);
    if (!inside(webRuntime, workspace) || inside(webRuntime, out) || inside(out, webRuntime)) throw new Error('Web runtime must be a separate directory inside the workspace');
    for (const relative of ['node.exe','node_modules/playwright-core/package.json','node_modules/cheerio/package.json','node_modules/tough-cookie/package.json','LICENSE.node.txt']) assertRegular(path.join(webRuntime, relative));
    copyCleanDirectory(webRuntime, 'resources/mydex-web');
    for (const name of ['role-transport.cjs','web-mcp.cjs','web-tools.cjs','document-index.cjs','workspace-services.cjs','browser-panel-bridge.cjs','browser-observation.cjs','browser-diagnostics.cjs','browser-visual-result.cjs']) copy(path.join(appDir, 'src', name), `resources/mydex-web/${name}`);
    manifest.web_runtime = { bundled:true, node_sha256:fileHash(path.join(webRuntime,'node.exe')), playwright:JSON.parse(fs.readFileSync(path.join(webRuntime,'node_modules/playwright-core/package.json'),'utf8')).version, cheerio:JSON.parse(fs.readFileSync(path.join(webRuntime,'node_modules/cheerio/package.json'),'utf8')).version, inference:'configured local model only', network:'external web search only in web mode; official docs queries use local SQLite; manual docs refresh uses anonymous allowlisted docs hosts' };
  }
  manifest.native_integrity_stamp = electronRoot?{status:'vendor_binary_unchanged',fuses_changed:false,executable_sha256:fileHash(path.join(out,'ChatGPT.exe')),asar_sha256:manifest.clean_app.asar_sha256,note:'Official generic Electron distribution; no Owl embedded metadata stamp is applied. ASAR/source hashes are recorded separately.'}:stampCopy(path.join(out, 'ChatGPT.exe'), manifest.clean_app.header_json_sha256);
  fs.writeFileSync(path.join(out, 'Start-Mydex.cmd'), '@echo off\r\nsetlocal\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Mydex.ps1"\r\nendlocal\r\n');
  const fallbackLauncher = `$ErrorActionPreference = 'Stop'
$mydexData = $env:MYDEX_DATA_DIR
if ([string]::IsNullOrWhiteSpace($mydexData)) {
    $sidecar = Join-Path $PSScriptRoot 'Mydex.default-data-dir'
    if (Test-Path -LiteralPath $sidecar -PathType Leaf) {
        $mydexData = [IO.File]::ReadAllText($sidecar).Trim()
        if (![IO.Path]::IsPathRooted($mydexData) -or !(Test-Path -LiteralPath $mydexData -PathType Container)) { throw 'The configured Mydex profile is missing or invalid.' }
    } else {
        $localAppData = $env:LOCALAPPDATA
        if ([string]::IsNullOrWhiteSpace($localAppData)) { $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
        if ([string]::IsNullOrWhiteSpace($localAppData)) { throw 'Windows did not provide a local application data directory.' }
        $mydexData = Join-Path (Join-Path $localAppData 'Mydex') 'data'
    }
}
$mydexData = [IO.Path]::GetFullPath($mydexData)
$chromium = Join-Path $mydexData 'chromium-native'
New-Item -ItemType Directory -Force -Path $chromium | Out-Null
$env:MYDEX_DATA_DIR = $mydexData
Start-Process -FilePath (Join-Path $PSScriptRoot 'ChatGPT.exe') -ArgumentList @(('"--user-data-dir=' + $chromium + '"'), '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run') -WindowStyle Normal
`;
  fs.writeFileSync(path.join(out, 'Start-Mydex.ps1'), fallbackLauncher);
  manifest.launcher = 'Start-Mydex.cmd';
  const launcherSource = path.join(appDir, 'scripts', 'launcher.cs');
  const profileImportSource = path.join(appDir, 'scripts', 'profile-import.cs');
  const compiler = ['C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', 'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe'].find(file => fs.existsSync(file));
  if (compiler && fs.existsSync(launcherSource) && fs.existsSync(profileImportSource)) {
    assertRegular(launcherSource);
    assertRegular(profileImportSource);
    execFileSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', `/out:${path.join(out, 'Mydex.exe')}`, launcherSource, profileImportSource], { windowsHide: true, stdio: 'pipe' });
    manifest.native_launcher = { file: 'Mydex.exe', source: launcherSource, source_sha256: fileHash(launcherSource), compiler, sha256: fileHash(path.join(out, 'Mydex.exe')), arguments: 'Selected profile/chromium-native with local desktop flags; no caller arguments accepted' };
    manifest.launcher = 'Mydex.exe';
    // Script entry points delegate to the native launcher's profile and QA boundary.
    fs.writeFileSync(path.join(out, 'Start-Mydex.cmd'), '@echo off\r\nsetlocal\r\nstart "" "%~dp0Mydex.exe"\r\nendlocal\r\n');
    fs.writeFileSync(path.join(out, 'Start-Mydex.ps1'), "$ErrorActionPreference = 'Stop'\nStart-Process -FilePath (Join-Path $PSScriptRoot 'Mydex.exe') -WindowStyle Normal\n");
  } else {
    manifest.native_launcher = { status: 'not_built', reason: 'Local C# compiler or launcher source unavailable; script launchers select the same local application data default' };
    fs.writeFileSync(path.join(out, 'Start-Mydex.ps1'), fallbackLauncher);
  }
  if (defaultDataDirectory) {
    if (!manifest.native_launcher.file) throw new Error('A default profile requires the native Mydex launcher compiler');
    const sidecar = path.join(out, 'Mydex.default-data-dir');
    if (fs.existsSync(sidecar)) { assertRegular(sidecar); if (fs.statSync(sidecar).nlink > 1) throw new Error('Default profile sidecar must not be a hard link'); }
    fs.writeFileSync(sidecar, defaultDataDirectory + '\n', 'utf8');
  }
  manifest.profile = { precedence: ['MYDEX_DATA_DIR', 'Mydex.default-data-dir', '%LOCALAPPDATA%\\Mydex\\data', 'Environment.SpecialFolder.LocalApplicationData\\Mydex\\data'], default_data_directory: defaultDataDirectory, legacy_profile_import: 'fresh LocalApplicationData default only; explicit overrides and sidecars are left alone', qa_opt_in: 'MYDEX_LAUNCHER_QA=1 plus explicit MYDEX_DATA_DIR', api_key_environment: 'inherited without reading personal files' };
  manifest.stage = 'complete';
  manifest.native_signature_note = electronRoot?'The official Electron executable bytes are unchanged; no fuse or Authenticode metadata is edited. Installed Codex and prior releases are unchanged.':'ASAR metadata update changes only the copied executable; its original Authenticode signature is no longer valid. Installed original is unchanged.';
  manifest.native_cloud_code_note = electronRoot?'Original desktop cloud JavaScript is excluded and the UI runtime is official Electron. The copied local command engine remains a binary component; complete cloud-related native engine code removal is not claimed.':'Original desktop cloud JavaScript is excluded. Copied native engine/runtime remain binary components; complete native cloud code removal is not claimed.';
  manifest.generated_files = ['resources/app.asar', 'Start-Mydex.cmd', 'Start-Mydex.ps1', ...(manifest.native_launcher.file ? ['Mydex.exe'] : []), ...(defaultDataDirectory ? ['Mydex.default-data-dir'] : [])].map(relative => ({ path: relative, size: fs.statSync(path.join(out, relative)).size, sha256: fileHash(path.join(out, relative)) }));
  manifest.final_files = fs.readdirSync(out).sort();
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  return manifest;
}

if (require.main === module) {
  try { const manifest = build(parseArgs(process.argv.slice(2))); console.log(JSON.stringify({ out: manifest.output, stage: manifest.stage, copied_files: manifest.source_files.length, packed_members: manifest.clean_app.members.length, source_installation_modified: false, integrity_check_disabled: false }, null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { parseArgs, packCleanApp, stampCopy, build, fileHash, validateDefaultDataDirectory };
