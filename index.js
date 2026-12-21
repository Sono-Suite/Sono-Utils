/*
This specific launcher is open-source, but the Sonolus Server is governed under the Nexint TOS.
Sono-Overlay is under the AGPL-v3.
This program is simply a wrapper that makes calling Sono-Overlay easier for the user,
as well as unifies all Sonolus utilities into one megapackage.
*/

const { spawn, execFileSync } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const ver = "1.1.5";
// SEA builds run from the executable's folder, not the original JS folder.
let packaged = Boolean(process.pkg);
try {
    if (require("node:sea").isSea()) {
        packaged = true;
    }
} catch (_) {
    // Older Node versions do not have node:sea.
}

let workingDir;
if (packaged) {
    workingDir = path.dirname(process.execPath);
} else {
    workingDir = __dirname;
}
process.chdir(workingDir);

// What menu items to use
// this is probably a bad idea
const MENU_ITEMS = [
    'Launch Sonolus Server',
    'Launch Sono-Renderer',
    'Launch Sono-Overlay',
    'Launch Sekai-Overlay',
    'Launch YT-DLP wrapper',
    'Launch Sono-AviUtl',
    'Launch Sono-Charts',
    'Update All Subsystems', // Added Update Option
    'Update Sono-Utils',
    'Credits',
    'Disclaimers',
    'Exit Launcher'
];

// Update configuration
const AUTO_UPDATE_ON_LAUNCH = true;
const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;
const statePath = path.join(workingDir, '.sono-versions.json');
const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
let ext = "";
if (isWin) {
    ext = ".exe";
}

let ffmpegArch = null;
if (process.arch === "arm64") {
    ffmpegArch = "arm64";
} else if (process.arch === "x64") {
    ffmpegArch = "64";
}

// GitHub release filenames for the current platform.
let ytDlpAsset = "yt-dlp_macos";
if (isWin) {
    ytDlpAsset = "yt-dlp.exe";
    if (process.arch === "arm64") {
        ytDlpAsset = "yt-dlp_arm64.exe";
    }
} else if (isLinux) {
    ytDlpAsset = "yt-dlp_linux";
    if (process.arch === "arm64") {
        ytDlpAsset = "yt-dlp_linux_aarch64";
    }
}

let ffmpegAsset = null;
if (ffmpegArch != null && isWin) {
    ffmpegAsset = `ffmpeg-master-latest-win${ffmpegArch}-gpl.zip`;
} else if (ffmpegArch != null && isLinux) {
    ffmpegAsset = `ffmpeg-master-latest-linux${ffmpegArch}-gpl.tar.xz`;
}

const packageManifest = function (repo, folder, binary, windowsOnly = false) {
    return { repo, folder, binaries: [binary], archive: true, windowsOnly };
};

const ASSET_MANIFESTS = {
    'sono-server': packageManifest('Sono-Suite/Sono-Server', 'server', 'install.js'),
    'sono-renderer': {
        repo: 'Sono-Suite/Sono-Renderer',
        folder: 'Sono-Renderer',
        binaries: ['Sono-Renderer' + ext],
        archive: true,
        platforms: ['win32', 'linux'],
        architectures: ['x64'],
        stableOnly: true,
        assetPattern: isWin
            ? /^sono-renderer-.*(?:windows|win64|win-x64).*\.zip$/i
            : /^sono-renderer-.*-linux-x86_64\.tar\.gz$/i
    },
    'sono-overlay': packageManifest('Sono-Suite/Sono-Overlay', 'Sono-Overlay', 'sono-overlay' + ext),
    'sekai-overlay': packageManifest('Sono-Suite/Sekai-Overlay', 'Sekai-Overlay', 'sono-overlay' + ext),
    'sono-aviutl': {
        repo: "Sono-Suite/Sono-AviUtl",
        folder: "Sono-AviUtl",
        binaries: ["sono-aviutl.exe"],
        assetName: "sono-aviutl.exe",
        archive: false,
        windowsOnly: true
    },
    'sono-charts': packageManifest('Sono-Suite/Sono-ChartEditor', 'Sono-Charts', 'sono-charts' + ext),
    'yt-dlp': {
        repo: 'yt-dlp/yt-dlp', folder: 'addons', binaries: ['yt-dlp' + ext],
        assetName: ytDlpAsset
    },
    'ffmpeg': {
        repo: 'yt-dlp/FFmpeg-Builds', folder: 'addons', binaries: ['ffmpeg' + ext, 'ffprobe' + ext],
        archive: true, onlyBinaries: true, releaseTag: 'latest',
        assetName: ffmpegAsset
    }
};

// Menu state and terminal controls
let selectedIndex = 0;
let busy = false;

const exitLauncher = function () {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    process.exit(0);
};

const onRawConsoleDataInput = function (chunk) {
    if (busy) return;

    const key = chunk.toString();

    if (key === '\u001b[A' || key === '\u001bOA') {
        selectedIndex = (selectedIndex - 1 + MENU_ITEMS.length) % MENU_ITEMS.length;
        renderMenu();
    } else if (key === '\u001b[B' || key === '\u001bOB') {
        selectedIndex = (selectedIndex + 1) % MENU_ITEMS.length;
        renderMenu();
    } else if (key === '\r' || key === '\n') {
        busy = true;
        process.stdin.removeListener('data', onRawConsoleDataInput);
        process.stdin.pause();
        handleSelection(MENU_ITEMS[selectedIndex]).catch(error => {
            console.error('\n[Error]:', error.message);
            returnToMenu();
        });
    } else if (key === '\u0003') {
        exitLauncher();
    }
};

const initMenuInputEngine = function () {
    busy = false;
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.removeListener('data', onRawConsoleDataInput);
    process.stdin.on('data', onRawConsoleDataInput);
    process.stdin.resume();
};

const executeIsolatedProcess = function (command, processArgs, label, options = {}) {
    console.log(`--- Starting ${label} ---\n`);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();

    return new Promise((resolve, reject) => {
        const child = spawn(command, processArgs, { stdio: 'inherit', ...options });
        child.once('error', reject);
        child.once("close", (code) => {
            if (code == null) {
                resolve(1);
            } else {
                resolve(code);
            }
        });
    });
};

/**
 * Install server dependencies when package.json or package-lock.json changes.
 * @param {String} dir
 */
const installServerDependencies = async function (dir) {
    // Sync dependencies when the server manifest or lockfile changes.
    const lockPath = path.join(dir, 'package-lock.json');
    const packagePath = path.join(dir, 'package.json');
    const fingerprintPath = path.join(dir, '.sono-dependencies');
    const fingerprint = () => {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(packagePath));
        if (fs.existsSync(lockPath)) hash.update(fs.readFileSync(lockPath));
        return hash.digest('hex');
    };
    if (!fs.existsSync(packagePath)) throw new Error('Missing server package.json');
    const installed = fs.existsSync(path.join(dir, 'node_modules')) &&
        fs.existsSync(fingerprintPath) && fs.readFileSync(fingerprintPath, 'utf8') === fingerprint();

    if (!installed) {
        const code = await executeIsolatedProcess('npm', [fs.existsSync(lockPath) ? 'ci' : 'install'],
            'Server Dependencies', { cwd: dir, shell: isWin });
        if (code !== 0) throw new Error('npm install failed');
        fs.writeFileSync(fingerprintPath, fingerprint());
    }
};

const handleSelection = async function (label) {
    process.stdout.write('\x1b[2J\x1b[0;0H');
    const dir = path.join(workingDir, 'server');

    if (label === 'Exit Launcher') exitLauncher();

    if (label === 'Update All Subsystems') {
        console.log('--- Initializing Global System Update Loop ---\n');
        let failed = 0;
        for (const [key, manifest] of Object.entries(ASSET_MANIFESTS)) {
            if (!supports(manifest)) {
                console.log(`Skipping ${key}: unsupported platform`);
                continue;
            }
            try {
                await verifyAssetDependency(key, true);
            } catch (err) {
                failed++;
                console.error(`[Update failed] ${key}: ${err.message}`);
            }
        }
        if (failed > 0) {
            console.log(`Update finished with ${failed} failure(s)`);
        } else {
            console.log("All supported subsystems checked successfully");
        }
        returnToMenu();
        return;
    }

    if (label === 'Update Sono-Utils') {
        await updateLauncher();
        returnToMenu();
        return;
    }

    if (label === 'Launch YT-DLP wrapper') {
        for (const key of ['yt-dlp', 'ffmpeg']) await verifyAssetDependency(key);
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
        await runMediaDownloader(workingDir);
        return;
    }

    if (label === 'Credits') {
        console.log(`--- Credits: ---\n`);
        console.log("- This Wrapper: @Nexint");
        console.log("- Sonolus Server: @Nexint");
        console.log("- Sono-Overlay + Sekai-Overlay: @Nexint, forked from @TootieJin");
        console.log("- Sono-Renderer: Codex, Antigravity, @Nexint");
        console.log("- YT-DLP: Various Coders");
        console.log("");
        console.log("The goal of this project is to provide an easy to use manual for ALL of your charting needs!");
        console.log("- SonoUtils (the wrapper) is licensed under the Apache 2.0");
        console.log("- Sono-Renderer: see its repository for the current license.");
        console.log("- Sono-AviUtl is under SYP-0.");
        console.log("- Sono-Overlay and Sekai-Overlay is under the AGPL");
        console.log("- YT-DLP is under the Unlicense");
        console.log("- Sono-Renderer is released under the Unlicense. Credit is appreciated but not required.");
        console.log("- ProSeka Faithful and Sono-Server is under the Nexint TOS");
        console.log("");
        console.log("Nexint TOS is mentioned here https://nexint.ca/tos");
        returnToMenu();
    }

    if (label === 'Disclaimers') {
        console.log(`--- Disclaimers: ---\n`);
        console.log("- This project was partially coded by AI.");
        console.log("- However, not all of the project is AI coded (obviously),");
        console.log("- and I aim to use AI responsibly.");
        console.log("");
        console.log("Each utility retains its own license; consult its repository for the applicable terms.");
        console.log("SonoUtils only acts as a launcher for various independent applets.");
        console.log("Sono-Overlay (AGPL) is downloaded on the fly.")
        console.log("Have fun when using this tool! This tool remains fully open source, so you can audit the tool yourself.");
        returnToMenu();
    }

    if (label === 'Launch Sonolus Server') {
        await verifyAssetDependency('sono-server');
        await installServerDependencies(dir);
        const code = await executeIsolatedProcess('node', [path.join(dir, 'install.js')], label, { cwd: dir });
        console.log(`Server closed (Code: ${code})`);
        returnToMenu();
        return;
    }

    const launches = {
        'Launch Sono-Overlay': 'sono-overlay',
        'Launch Sekai-Overlay': 'sekai-overlay',
        'Launch Sono-AviUtl': 'sono-aviutl',
        'Launch Sono-Charts': 'sono-charts',
        'Launch Sono-Renderer': 'sono-renderer'
    };
    const key = launches[label];
    if (key) {
        await verifyAssetDependency(key);
        const manifest = ASSET_MANIFESTS[key];
        const directory = path.join(workingDir, manifest.folder);
        await startSonoOverlayProcess(directory, path.join(directory, manifest.binaries[0]),
            key === 'sono-aviutl', key === 'sono-charts', label);
        return;
    }

    returnToMenu();
};

// Subsystem updater
/**
 * Read the local update history.
 */
const loadVersions = function () {
    try {
        const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (err) {
        if (err.code !== 'ENOENT') console.warn('Could not read update state:', err.message);
        return {};
    }
};

/**
 * Save an update record using a temporary file to avoid writing half a JSON file.
 */
const saveVersion = function (key, value) {
    const versions = loadVersions();
    versions[key] = value;
    const tmp = statePath + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    try {
        fs.writeFileSync(tmp, JSON.stringify(versions, null, 2));
        fs.renameSync(tmp, statePath);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
};

const supports = function (manifest) {
    if (manifest.windowsOnly && !isWin) return false;
    if (manifest.onlyBinaries && !manifest.assetName) return false;
    if (!['win32', 'linux', 'darwin'].includes(process.platform)) return false;

    if (manifest.platforms && !manifest.platforms.includes(process.platform)) {
        return false;
    }

    if (manifest.architectures && !manifest.architectures.includes(process.arch)) {
        return false;
    }

    if (manifest.repo === 'yt-dlp/yt-dlp' && !['x64', 'arm64'].includes(process.arch)) return false;
    if (manifest.repo === 'yt-dlp/yt-dlp' && isWin && process.arch === 'arm64') return false;

    return true;
};

/**
 * Check that all required files exist and are not empty.
 * @param {Object} manifest
 * @returns {Boolean}
 */
const isInstalled = function (manifest) {
    for (const binary of manifest.binaries) {
        const filePath = path.join(workingDir, manifest.folder, binary);
        try {
            const file = fs.lstatSync(filePath);
            if (!file.isFile() || file.size <= 0) {
                return false;
            }
        } catch (_) {
            return false;
        }
    }

    return true;
};

/**
 * Get GitHub release information, including the downloadable files.
 */
const fetchRelease = async function (repo, tag) {
    const route = tag ? 'tags/' + encodeURIComponent(tag) : 'latest';
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/${route}`, {
        headers: {
            'User-Agent': 'SonoUtils-Launcher-Client',
            'Accept': 'application/vnd.github+json'
        },
        signal: AbortSignal.timeout(30000)
    });

    if (!response.ok) {
        const rateLimited = response.status === 429 ||
            (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0');
        throw new Error(rateLimited ? 'GitHub API rate limit exceeded' : `${repo}: HTTP ${response.status}`);
    }

    const info = await response.json();
    if (!Array.isArray(info.assets)) throw new Error('Invalid release metadata');
    return info;
};

/**
 * Pick the correct release file for the current OS and architecture.
 * If there is more than one possible asset, don't guess.
 * @param {Object} info GitHub release metadata
 * @param {Object} manifest
 * @returns {Object}
 */
const selectAsset = function (info, manifest) {
    const assets = [];
    for (const asset of info.assets) {
        if (asset && typeof asset.name === "string" &&
            asset.state !== "new" && typeof asset.browser_download_url === "string") {
            assets.push(asset);
        }
    }

    // Some dependencies have a known, exact filename.
    if (manifest.assetName) {
        for (const asset of assets) {
            if (asset.name.toLowerCase() === manifest.assetName.toLowerCase()) {
                return asset;
            }
        }
        throw new Error(`Missing release asset: ${manifest.assetName}`);
    }

    // Some dependencies publish versioned platform-specific archives.
    if (manifest.assetPattern) {
        const matches = assets.filter(asset => {
            return manifest.assetPattern.test(asset.name);
        });

        if (matches.length !== 1) {
            throw new Error(
                `Expected one matching release asset, found ${matches.length}`
            );
        }

        return matches[0];
    }

    // Otherwise, identify compatible ZIP files by name.
    let platform;
    let foreign;
    if (isWin) {
        platform = /(?:win(?:dows)?|win64|win32)/i;
        foreign = /linux|macos|darwin|osx/i;
    } else if (isLinux) {
        platform = /linux/i;
        foreign = /windows|win64|win32|macos|darwin|osx/i;
    } else {
        platform = /(?:macos|darwin|osx)/i;
        foreign = /windows|win64|win32|linux/i;
    }

    let incompatibleArch = /(?:arm64|aarch64|armv7|i[36]86|(?:^|[-_])x86(?:[-_.]|$))/i;
    if (process.arch === "arm64") {
        incompatibleArch = /(?:x64|amd64|x86_64|x86(?!_64)|i[36]86)/i;
    }

    let archives = [];
    const platformAssets = [];

    for (const asset of assets) {
        const name = asset.name;
        if (!/\.zip$/i.test(name)) {
            continue;
        }
        if (foreign.test(name) || /source|symbols|debug|checksum/i.test(name)) {
            continue;
        }
        if (incompatibleArch.test(name)) {
            continue;
        }

        archives.push(asset);
        if (platform.test(name)) {
            platformAssets.push(asset);
        }
    }

    // Prefer an archive explicitly made for this platform.
    if (platformAssets.length > 0) {
        archives = platformAssets;
    } else if (!isWin && manifest.binaries[0] !== "install.js") {
        archives = [];
    }

    if (archives.length !== 1) {
        throw new Error(`Expected one compatible ZIP, found ${archives.length}; set an exact assetName in the manifest`);
    }
    return archives[0];
};

/**
 * Download a release to a temporary file. The progress bar and SHA-256 hash both use the same stream.
 */
const downloadAsset = async function (asset, dest, requireDigest = false) {
    let expected = null;
    if (typeof asset.digest === "string" && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
        expected = asset.digest.slice(7).toLowerCase();
    }
    if (requireDigest && !expected) {
        throw new Error('A SHA-256 release digest is required');
    }
    const url = new URL(asset.browser_download_url);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') throw new Error('Unexpected release URL');

    const response = await fetch(url, {
        headers: { 'User-Agent': 'SonoUtils-Launcher' },
        signal: AbortSignal.timeout(600000)
    });
    if (!response.ok || !response.body) throw new Error(`Download HTTP ${response.status}`);
    if (new URL(response.url).protocol !== 'https:') throw new Error('Unencrypted download redirect');

    const total = Number(response.headers.get('content-length')) || Number(asset.size) || 0;
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let last = 0;
    const start = Date.now();
    const meter = new Transform({
        transform(chunk, encoding, callback) {
            bytes += chunk.length;
            hash.update(chunk);
            if (process.stdout.isTTY && Date.now() - last >= 100) {
                last = Date.now();
                let progress = 0;
                let percent = "";
                if (total > 0) {
                    progress = Math.min(1, bytes / total);
                    percent = (progress * 100).toFixed(1) + "% ";
                }

                const filled = Math.floor(progress * 30);
                const bar = "█".repeat(filled) + "░".repeat(30 - filled);
                const elapsed = Math.max((Date.now() - start) / 1000, 0.001);
                const megabytes = bytes / 1048576;
                const speed = (megabytes / elapsed).toFixed(2);

                readline.clearLine(process.stdout, 0);
                readline.cursorTo(process.stdout, 0);
                process.stdout.write(`[${bar}] ${percent}${megabytes.toFixed(2)} MB | ${speed} MB/s`);
            }
            callback(null, chunk);
        }
    });

    try {
        await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(dest, { flags: 'wx' }));
    } finally {
        if (process.stdout.isTTY) process.stdout.write('\n');
    }

    if (!bytes || (asset.size && bytes !== asset.size)) throw new Error('Release size mismatch');
    const digest = hash.digest('hex');
    if (expected && digest !== expected) throw new Error('SHA-256 mismatch');
    if (!expected) console.warn('Release has no SHA-256 digest; HTTPS and size checked only');
    return digest;
};

/**
 * Run PowerShell with paths passed through environment variables instead of embedding them into commands.
 */
const runPowerShell = function (command, env, options = {}) {
    return execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; " + command
    ], { ...options, env: { ...process.env, ...env } });
};

/**
 * Reject archive paths that could write outside the extraction folder.
 */
const validateArchiveEntries = function (names) {
    for (const entry of names.split(/\r?\n/)) {
        const normalized = entry.replace(/\\/g, '/');
        if (!normalized) continue;
        if (normalized.startsWith('/') || /:/.test(normalized)
            || normalized.split('/').includes('..')) {
            throw new Error('Unsafe archive entry: ' + entry);
        }
    }
};

const extractArchive = function (archive, dest, assetName) {
    fs.mkdirSync(dest, { recursive: true });
    const zip = /\.zip$/i.test(assetName);
    const opts = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 };
    if (zip && isWin) {
        const names = runPowerShell(
            "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead($env:SONO_ARCHIVE); try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }",
            { SONO_ARCHIVE: archive }, opts);
        validateArchiveEntries(names);
        runPowerShell('Expand-Archive -LiteralPath $env:SONO_ARCHIVE -DestinationPath $env:SONO_DEST -Force',
            { SONO_ARCHIVE: archive, SONO_DEST: dest }, { stdio: 'inherit' });
    } else if (zip) {
        validateArchiveEntries(execFileSync('unzip', ['-Z1', archive], opts));
        execFileSync('unzip', ['-q', archive, '-d', dest], { stdio: 'inherit' });
    } else {
        validateArchiveEntries(execFileSync('tar', ['-tf', archive], opts));
        execFileSync('tar', ['-xf', archive, '-C', dest], { stdio: 'inherit' });
    }
};

const listFiles = function (dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) throw new Error('Symbolic links are not supported in release packages');
        if (entry.isDirectory()) files.push(...listFiles(file));
        else if (entry.isFile()) files.push(file);
        else throw new Error('Unsupported archive entry: ' + entry.name);
    }
    return files;
};

const findBinary = function (files, name) {
    const matches = files.filter(file => path.basename(file).toLowerCase() === name.toLowerCase());
    if (matches.length !== 1 || fs.statSync(matches[0]).size === 0) {
        throw new Error('Missing or ambiguous binary: ' + name);
    }
    return matches[0];
};

/**
 * Copy staged files into the live installation. Back up overwritten files and roll back if a copy fails.
 */
const installFiles = function (files, dest, backup) {
    const changes = [];
    fs.mkdirSync(dest, { recursive: true });
    if (fs.lstatSync(dest).isSymbolicLink()) throw new Error('Refusing to update a linked installation directory');

    try {
        for (const { source, relative } of files) {
            const target = path.join(dest, relative);
            const parent = path.dirname(target);
            let current = dest;
            for (const part of path.relative(dest, parent).split(path.sep).filter(Boolean)) {
                current = path.join(current, part);
                if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('Linked installation path');
            }
            fs.mkdirSync(parent, { recursive: true });

            let saved = null;
            if (fs.existsSync(target)) {
                const stat = fs.lstatSync(target);
                if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Cannot replace: ' + target);
                saved = path.join(backup, relative);
                fs.mkdirSync(path.dirname(saved), { recursive: true });
                fs.copyFileSync(target, saved);
            }

            const temporary = target + '.sono-' + crypto.randomBytes(6).toString('hex');
            try {
                fs.copyFileSync(source, temporary);
                fs.chmodSync(temporary, fs.statSync(source).mode & 0o777);
                fs.renameSync(temporary, target);
                changes.push({ target, saved });
            } finally {
                fs.rmSync(temporary, { force: true });
            }
        }
    } catch (error) {
        for (const { target, saved } of changes.reverse()) {
            try {
                if (saved) fs.copyFileSync(saved, target);
                else fs.rmSync(target, { force: true });
            } catch (rollbackError) {
                error.rollbackFailed = true;
                console.error('Rollback failed:', target, rollbackError.message);
            }
        }
        throw error;
    }
};

/**
 * Extract the downloaded package and create a list of files to install.
 * No existing installation files are changed here.
 * @param {String} key
 * @param {Object} manifest
 * @param {String} stage
 * @param {String} archive
 * @param {String} assetName
 * @returns {Array}
 */
const prepareReleaseFiles = function (key, manifest, stage, archive, assetName) {
    if (!manifest.archive) {
        if (!isWin) {
            fs.chmodSync(archive, 0o755);
        }
        return [{ source: archive, relative: manifest.binaries[0] }];
    }

    const tree = path.join(stage, "extracted");
    extractArchive(archive, tree, assetName);
    const extracted = listFiles(tree);

    // Find all required binaries before installing anything.
    const binaries = [];
    for (const name of manifest.binaries) {
        const binary = findBinary(extracted, name);
        if (!isWin && !binary.endsWith(".js")) {
            fs.chmodSync(binary, 0o755);
        }
        binaries.push(binary);
    }

    const files = [];
    if (manifest.onlyBinaries) {
        for (let i = 0; i < binaries.length; i++) {
            files.push({
                source: binaries[i],
                relative: manifest.binaries[i]
            });
        }
        return files;
    }

    // Other applets need their entire folder, not just the executable.
    const root = path.dirname(binaries[0]);
    for (const source of listFiles(root)) {
        const relative = path.relative(root, source);

        if (key === "sono-server") {
            const first = relative.split(path.sep)[0];
            if (first === "node_modules") {
                continue;
            }
            // Preserve the user's own .env.
            if (first === ".env" && fs.existsSync(path.join(workingDir, manifest.folder, ".env"))) {
                continue;
            }
        }

        files.push({ source, relative });
    }
    return files;
};

/**
 * Main subsystem update flow: check version, download, extract, install, and save version information.
 */
const verifyAssetDependency = async function (key, force = false) {
    if (key === 'ffprobe') key = 'ffmpeg';
    const manifest = ASSET_MANIFESTS[key];
    if (!manifest || !supports(manifest)) throw new Error(`${key} is unsupported on this platform`);

    const existing = isInstalled(manifest);
    const previous = loadVersions()[key];
    if (existing && !force) {
        if (!AUTO_UPDATE_ON_LAUNCH) {
            return;
        }
        if (previous && Date.now() - previous.checkedAt < UPDATE_INTERVAL) {
            return;
        }
    }

    let stage = null;
    let lock = null;
    const updateLock = path.join(workingDir, '.sono-update.lock');
    try {
        try {
            lock = fs.openSync(updateLock, 'wx');
        } catch (error) {
            if (error.code === 'EEXIST') {
                error.message = 'Another update is active (or a previous update crashed). Close all launchers before removing .sono-update.lock.';
            }
            throw error;
        }
        fs.writeFileSync(lock, String(process.pid));
        console.log(`Checking ${key}...`);
        const info = await fetchRelease(manifest.repo, manifest.releaseTag);
        if (manifest.stableOnly) {
            if (info.prerelease || !/^v\d+\.\d+\.\d+$/.test(info.tag_name)) {
                throw new Error('Expected a stable release for ' + key);
            }
        }
        const asset = selectAsset(info, manifest);
        // The tag alone is not enough: some projects reuse the same release tag.
        const identity = String(asset.digest || asset.id) + ':' + String(asset.updated_at || '');
        if (existing && previous && previous.identity === identity) {
            saveVersion(key, { ...previous, checkedAt: Date.now() });
            console.log(`${key} is up to date`);
            return;
        }

        stage = fs.mkdtempSync(path.join(workingDir, '.sono-stage-'));
        let archiveName = "asset";

        if (manifest.archive) {
            if (/\.zip$/i.test(asset.name)) {
                archiveName = "asset.zip";
            } else if (/\.tar\.gz$/i.test(asset.name)) {
                archiveName = "asset.tar.gz";
            } else if (/\.tar\.xz$/i.test(asset.name)) {
                archiveName = "asset.tar.xz";
            } else {
                throw new Error('Unsupported archive: ' + asset.name);
            }
        }
        const archive = path.join(stage, archiveName);
        console.log(`Downloading ${asset.name} (${info.tag_name})...`);
        await downloadAsset(asset, archive, key === 'sono-renderer');

        const files = prepareReleaseFiles(key, manifest, stage, archive, asset.name);

        const backup = path.join(workingDir, '.sono-update-backups', key + '-' + Date.now());
        installFiles(files, path.join(workingDir, manifest.folder), backup);
        if (!isInstalled(manifest)) throw new Error('Installed entry point verification failed');
        saveVersion(key, { identity, tag: info.tag_name, asset: asset.name, checkedAt: Date.now() });
        console.log(`${key} installed successfully`);
    } catch (err) {
        // An automatic update can fail without preventing an already installed app from launching.
        const anotherUpdate = lock === null && err.code === "EEXIST";
        if (existing && !force && !anotherUpdate && !err.rollbackFailed && isInstalled(manifest)) {
            console.warn(`Update unavailable for ${key}: ${err.message}. Using installed version.`);
            return;
        }
        throw err;
    } finally {
        try {
            if (stage) fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        } finally {
            if (lock !== null) {
                fs.closeSync(lock);
                fs.rmSync(updateLock, { force: true });
            }
        }
    }
};

// Launcher self-update
/**
 * Compare two stable version tags, e.g. 1.0.3 and v1.0.4.
 * Returns -1, 0 or 1.
 * @param {String} a
 * @param {String} b
 * @returns {Number}
 */
const compareVersions = function (a, b) {
    const pattern = /^v?(\d+)\.(\d+)\.(\d+)$/;
    const left = pattern.exec(a || "");
    const right = pattern.exec(b || "");
    if (!left || !right) {
        throw new Error("Expected a stable version tag such as v1.0.4");
    }

    // The matched groups are major, minor and patch.
    for (let i = 1; i <= 3; i++) {
        const leftNumber = Number(left[i]);
        const rightNumber = Number(right[i]);
        if (leftNumber > rightNumber) {
            return 1;
        }
        if (leftNumber < rightNumber) {
            return -1;
        }
    }
    return 0;
};

/**
 * Replace the launcher in the current process. Windows permits renaming many
 * running executables, but not overwriting their mapped contents. If the rename
 * is denied, leave the original untouched and provide a verified manual update.
 */
const hashLauncherFile = async function (file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
};

const installLauncher = async function (target, candidate, digest, backup) {
    if (await hashLauncherFile(candidate) !== digest) throw new Error('Staged launcher hash mismatch');
    // Both files are on the same volume. Never overwrite the running image.
    fs.renameSync(target, backup);
    try {
        fs.renameSync(candidate, target);
    } catch (error) {
        try {
            fs.renameSync(backup, target);
        } catch (rollbackError) {
            error.message += `; rollback failed: ${rollbackError.message}. Restore ${backup} to ${target}`;
        }
        throw error;
    }
};

const updateLauncher = async function () {
    const info = await fetchRelease('Sono-Suite/Sono-Utils');
    if (compareVersions(info.tag_name, ver) <= 0) {
        console.log('Sono-Utils is already up to date');
        return;
    }
    if (!packaged || !isWin) {
        console.log(`Version ${info.tag_name} is available. Update from https://github.com/Sono-Suite/Sono-Utils/releases`);
        return;
    }

    const target = process.execPath;
    const exact = info.assets.filter(asset => asset && typeof asset.name === 'string' &&
        asset.name.toLowerCase() === 'sono-utils.exe' && asset.state !== 'new');
    if (exact.length > 1) throw new Error('Ambiguous launcher release assets');
    const asset = exact.length === 1 ? exact[0] : selectAsset(info, { binaries: ['sono-utils.exe'] });
    const lockPath = path.join(workingDir, '.sono-self-update.lock');
    let lock;
    try {
        lock = fs.openSync(lockPath, 'wx');
    } catch (error) {
        if (error.code === 'EEXIST') throw new Error('Another self-update is active, or a previous update crashed. Close all launchers before removing ' + lockPath);
        throw error;
    }
    let stage;
    let preserve = false;
    let installed = false;
    try {
        fs.writeFileSync(lock, String(process.pid));
        stage = fs.mkdtempSync(path.join(workingDir, '.sono-self-update-'));
        const zip = /\.zip$/i.test(asset.name);
        const file = path.join(stage, zip ? 'launcher.zip' : 'launcher.exe');
        console.log(`Downloading ${asset.name} (${info.tag_name})...`);
        const archiveDigest = await downloadAsset(asset, file, true);
        let candidate = file;
        if (zip) {
            const extracted = path.join(stage, 'extracted');
            extractArchive(file, extracted, asset.name);
            candidate = findBinary(listFiles(extracted), 'sono-utils.exe');
        }
        const fd = fs.openSync(candidate, 'r');
        try {
            const header = Buffer.alloc(64);
            if (fs.readSync(fd, header, 0, 64, 0) !== 64 || header.toString('ascii', 0, 2) !== 'MZ') {
                throw new Error('Invalid Windows launcher binary');
            }
            const pe = Buffer.alloc(6);
            const offset = header.readUInt32LE(60);
            if (offset < 64 || fs.readSync(fd, pe, 0, 6, offset) !== 6 || pe.readUInt32LE(0) !== 0x4550) {
                throw new Error('Invalid PE header');
            }
            const machine = pe.readUInt16LE(4);
            const expected = { x64: 0x8664, arm64: 0xaa64, ia32: 0x14c }[process.arch];
            if (!expected || machine !== expected) throw new Error('Launcher architecture mismatch');
        } finally { fs.closeSync(fd); }
        const digest = zip ? await hashLauncherFile(candidate) : archiveDigest;
        const backup = target + '.backup-' + crypto.randomBytes(8).toString('hex');
        preserve = true;
        console.log('Download verified. Installing launcher...');
        try {
            await installLauncher(target, candidate, digest, backup);
        } catch (error) {
            console.error('Automatic replacement failed: ' + error.message);
            console.log('Verified download retained at: ' + candidate);
            console.log('Close all Sono-Utils instances before manually replacing: ' + target);
            throw error;
        }
        installed = true;
        preserve = false;
        console.log(`Sono-Utils ${info.tag_name} installed successfully.`);
        console.log('Previous executable retained at: ' + backup);
    } finally {
        try {
            if (stage && !preserve) {
                try { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
                catch (error) { console.warn('Could not remove staging directory:', error.message); }
            }
        } finally {
            fs.closeSync(lock);
            try { fs.unlinkSync(lockPath); }
            catch (error) { console.warn('Could not remove self-update lock:', error.message); }
        }
    }
    if (installed) {
        console.log('Update installed. Starting the new launcher...');
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
        process.stdin.pause();

        try {
            // Start-Process opens a new Windows console. Wait for the launch
            // command to finish, not for the replacement launcher to exit.
            const result = runPowerShell(
                '$p = Start-Process -FilePath $env:SONO_EXE -WorkingDirectory $env:SONO_CWD -WindowStyle Normal -PassThru; ' +
                'if ($p.WaitForExit(1500)) { throw ("Replacement launcher exited early with code " + $p.ExitCode) }; ' +
                '[Console]::WriteLine($p.Id)',
                { SONO_EXE: target, SONO_CWD: workingDir },
                { encoding: 'utf8', timeout: 15000, windowsHide: false }
            ).trim();
            if (!/^[1-9]\d*$/.test(result)) throw new Error('Could not confirm replacement process ID');
            console.log('New launcher started (PID: ' + result + ').');
        } catch (error) {
            console.error('Automatic relaunch could not be confirmed: ' + error.message);
            console.log('The update is installed. If no new window opened, exit and open Sono-Utils manually.');
            return;
        }
        exitLauncher();
    }
};

// Media downloader
// Execute a subprocess without shell interpolation, preserving its exit status.
const runMediaProcess = function (binary, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { stdio: 'inherit', ...options });
        child.once('error', reject);
        child.once('close', (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`${path.basename(binary)} exited with ${signal || `code ${code}`}`));
        });
    });
};

const probeVideo = function (ffprobe, inputFile) {
    return new Promise((resolve, reject) => {
        const child = spawn(ffprobe, [
            '-v', 'error', '-select_streams', 'v:0',
            '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate',
            '-of', 'json', inputFile
        ], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', data => stdout += data);
        child.stderr.on('data', data => stderr += data);
        child.once('error', reject);
        child.once('close', code => {
            if (code !== 0) return reject(new Error(`ffprobe failed: ${stderr.trim()}`));
            try {
                const stream = JSON.parse(stdout).streams?.[0];
                if (!stream) throw new Error('No video stream found');
                resolve(stream);
            } catch (err) { reject(err); }
        });
    });
};

/**
 * Download audio or video using yt-dlp. Video is converted to constant 60 FPS.
 */
const downloadMediaAndConvert = async function (workingDir, url, videoMode) {
    // Define some constants
    const addons = path.join(workingDir, 'addons');
    const dist = path.join(workingDir, 'dist', 'downloads');
    const conv = path.join(workingDir, 'dist', 'conv');
    const extension = process.platform === 'win32' ? '.exe' : '';
    const ytDlp = path.join(addons, `yt-dlp${extension}`);
    const ffmpeg = path.join(addons, `ffmpeg${extension}`);
    const ffprobe = path.join(addons, `ffprobe${extension}`);

    // Make folders if they dont exist
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(conv, { recursive: true });

    // yt-dlp writes the final post-processed filename to a dedicated file.
    // This avoids parsing progress messages and works when merging changes extensions.
    const jobId = crypto.randomBytes(8).toString('hex');
    const pathRecord = path.join(dist, `.yt-dlp-${jobId}.txt`);
    const outputTemplate = path.join(dist, `%(title)s_${jobId}.%(ext)s`);
    const args = [
        '--ignore-config', '--ffmpeg-location', addons,
        '--no-playlist', '--restrict-filenames',
        '--print-to-file', 'after_move:filepath', pathRecord,
        '-f', videoMode
            ? 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b'
            : 'ba/b',
        '-o', outputTemplate
    ];
    if (videoMode) args.push('--merge-output-format', 'mp4');
    else args.push('-x', '--audio-format', 'mp3');
    const mediaUrl = new URL(url);
    if (!['http:', 'https:'].includes(mediaUrl.protocol)) throw new Error('Expected an HTTP(S) video URL');
    args.push('--', mediaUrl.href);

    try {
        console.log('\n--- Downloading media with yt-dlp ---\n');
        await runMediaProcess(ytDlp, args, { stdio: ['ignore', 'inherit', 'inherit'] });
        const inputFile = fs.readFileSync(pathRecord, 'utf8').trim();
        if (!inputFile) {
            throw new Error('yt-dlp did not report a final output path');
        }
        if (!fs.existsSync(inputFile)) throw new Error(`Downloaded file not found: ${inputFile}`);

        if (!videoMode) {
            console.log(`\nAudio saved: ${inputFile}`);
            return;
        }

        const stream = await probeVideo(ffprobe, inputFile);
        console.log(`\nInput: ${stream.width}x${stream.height}, avg FPS ${stream.avg_frame_rate}, nominal FPS ${stream.r_frame_rate}`);
        console.log('Converting to constant 60 FPS.');

        const parsed = path.parse(inputFile);
        const finalFile = path.join(conv, `${parsed.name}_CFR60.mp4`);
        const temporaryFile = path.join(conv, `${parsed.name}_CFR60.${jobId}.partial.mp4`);
        if (fs.existsSync(finalFile)) throw new Error(`Output already exists: ${finalFile}`);

        try {
            await runMediaProcess(ffmpeg, [
                '-hide_banner', '-nostdin', '-n', '-i', inputFile,
                '-map', '0:v:0', '-map', '0:a?',
                '-vf', 'fps=60', '-fps_mode', 'cfr',
                '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
                '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
                '-movflags', '+faststart', temporaryFile
            ], { stdio: ['ignore', 'inherit', 'inherit'] });
            const converted = await probeVideo(ffprobe, temporaryFile);
            const frameRate = (converted.avg_frame_rate || "").split("/");
            const fps = Number(frameRate[0]) / Number(frameRate[1]);
            if (!converted.width || !converted.height || fps !== 60 || fs.statSync(temporaryFile).size === 0) {
                throw new Error('Output verification failed');
            }
            fs.renameSync(temporaryFile, finalFile);
            console.log(`\nCFR video saved: ${finalFile}`);
            console.log(`Original download: ${inputFile}`);
        } catch (err) {
            try { fs.unlinkSync(temporaryFile); } catch (_) { /* no partial file */ }
            throw err;
        }
    } finally {
        try { fs.unlinkSync(pathRecord); } catch (_) { /* no record created */ }
    }
};

/**
 * Ask questions in order, then pass the answers to the media downloader.
 * @param {String} workingDir
 */
const runMediaDownloader = async function (workingDir) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    const prompt = function (question) {
        return new Promise(function (resolve) {
            rl.question(question, resolve);
        });
    };

    let url;
    let mode;
    try {
        url = await prompt('Enter video URL (or type "exit"):\n> ');
        url = url.trim();
        if (!url || url.toLowerCase() === "exit") {
            rl.close();
            returnToMenu(true);
            return;
        }

        mode = await prompt('\n1: Audio (mp3) | 2: Video (mp4, CFR 60 FPS)\n> ');
        mode = mode.trim();
        if (mode !== "1" && mode !== "2") {
            console.error("Invalid selection.");
            rl.close();
            returnToMenu();
            return;
        }
    } finally {
        rl.close();
    }

    try {
        const videoMode = mode === "2";
        await downloadMediaAndConvert(workingDir, url, videoMode);
    } catch (err) {
        console.error(`\n[Media Pipeline Error] ${err.message}`);
    } finally {
        process.stdin.resume();
        returnToMenu();
    }
};

const startSonoOverlayProcess = async function (directory, executable, adminNeeded, bypass, label) {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();

    console.log(`--- Starting ${label} ---\n`);
    if (adminNeeded) {
        if (!isWin) throw new Error('Sono-AviUtl is Windows only');
        runPowerShell(
            '$p = Start-Process -FilePath $env:SONO_EXE -WorkingDirectory $env:SONO_CWD -Verb RunAs -Wait -PassThru; exit $p.ExitCode',
            { SONO_EXE: executable, SONO_CWD: directory },
            { stdio: 'inherit' }
        );
    } else {
        const code = await executeIsolatedProcess(executable, [], label, { cwd: directory });
        console.log(`\n${label} completed or closed (Code: ${code}).`);
    }
    returnToMenu(bypass);
};

const renderMenu = function () {
    process.stdout.write('\x1b[2J\x1b[0;0H');
    console.log(`--- \x1b[96mSono \x1b[95mUtils \x1b[0m(v${ver}) ---\n(Use Arrow Keys, Press Enter to Select)\n`);
    for (let i = 0; i < MENU_ITEMS.length; i++) {
        const item = MENU_ITEMS[i];
        if (i == selectedIndex) {
            console.log(`\x1b[32m > [ ${item} ] \x1b[0m`);
        } else {
            console.log(`   [ ${item} ] `);
        }
    }
};

const returnToMenu = function (bypass) {
    if (bypass) {
        initMenuInputEngine();
        renderMenu();
        return;
    }

    process.stdout.write('\n\x1b[33mPress any key to return to main menu...\x1b[0m');
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.removeListener('data', onRawConsoleDataInput);
    process.stdin.once('data', () => {
        initMenuInputEngine();
        renderMenu();
    });
    process.stdin.resume();
};

// Global execution hooks
if (!process.stdin.isTTY) {
    console.error('Sono-Utils requires an interactive terminal');
    process.exitCode = 1;
} else {
    initMenuInputEngine();
    renderMenu();
}
