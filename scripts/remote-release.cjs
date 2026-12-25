#!/usr/bin/env node

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const defaultOutput = path.join(projectRoot, 'release');
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function usage() {
    console.log([
        'Usage:',
        '  node scripts/remote-release.cjs stage <version> [--source <remote-dir>] [--out <dir>] [--fallback <version>] [--min-package <version>] [--max-package <version>]',
        '  node scripts/remote-release.cjs activate <version> [--out <dir>]',
        '  node scripts/remote-release.cjs rollback <version> [--out <dir>]',
        '  node scripts/remote-release.cjs verify [--out <dir>]',
        '',
        'stage never overwrites an existing remote_v<version> directory.',
        '--min-package defaults to appVersion in assets/resources/config/app.json.',
        'When --min-package includes older releases, stage keeps their MD5 bundle config names as aliases to the new metadata.',
        'activate/rollback only rewrite config/remote_version.json; uploaded bundles are immutable.',
    ].join('\n'));
}

function parseArgs(argv) {
    const options = {};
    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('--')) {
            positional.push(arg);
            continue;
        }
        const equals = arg.indexOf('=');
        if (equals > 0) {
            options[arg.slice(2, equals)] = arg.slice(equals + 1);
            continue;
        }
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
            options[key] = next;
            i++;
        } else {
            options[key] = true;
        }
    }
    return { positional, options };
}

function version(value, label = 'version') {
    if (typeof value !== 'string') throw new Error(`${label} is required`);
    const normalized = value.trim().replace(/^v/i, '');
    if (!versionPattern.test(normalized)) throw new Error(`invalid ${label}: ${value}`);
    return normalized;
}

function compareVersions(left, right) {
    const a = left.split(/[._-]/).filter(Boolean);
    const b = right.split(/[._-]/).filter(Boolean);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
        const av = a[i] === undefined ? '0' : a[i];
        const bv = b[i] === undefined ? '0' : b[i];
        if (av === bv) continue;
        const an = /^\d+$/.test(av) ? Number(av) : NaN;
        const bn = /^\d+$/.test(bv) ? Number(bv) : NaN;
        if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an < bn ? -1 : 1;
        if (Number.isFinite(an) !== Number.isFinite(bn)) return Number.isFinite(an) ? 1 : -1;
        return av.localeCompare(bv) < 0 ? -1 : 1;
    }
    return 0;
}

function resolvePath(value, fallback) {
    return path.resolve(projectRoot, typeof value === 'string' ? value : fallback);
}

function manifestPath(output) {
    return path.join(output, 'config', 'remote_version.json');
}

function readAppVersion() {
    const file = path.join(projectRoot, 'assets', 'resources', 'config', 'app.json');
    if (!fs.existsSync(file)) throw new Error(`app config not found: ${file}`);
    let config;
    try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`invalid app config ${file}: ${error.message}`); }
    return version(config.appVersion, 'appVersion');
}

function readManifest(output) {
    const file = manifestPath(output);
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`invalid manifest ${file}: ${error.message}`); }
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, file);
}

function bundleNames(remoteDirectory) {
    return fs.readdirSync(remoteDirectory, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .filter(name => /^[a-z][a-z0-9_]*$/.test(name))
        .sort();
}

function listFiles(directory, prefix = '') {
    const rows = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) rows.push(...listFiles(absolute, relative));
        else if (entry.isFile()) rows.push({ relative, absolute, size: fs.statSync(absolute).size });
    }
    return rows;
}

function inspectRemote(remoteDirectory) {
    const files = listFiles(remoteDirectory);
    const digest = crypto.createHash('sha256');
    let totalBytes = 0;
    for (const file of files) {
        totalBytes += file.size;
        digest.update(file.relative);
        digest.update('\0');
        digest.update(String(file.size));
        digest.update('\0');
        digest.update(crypto.createHash('sha256').update(fs.readFileSync(file.absolute)).digest('hex'));
        digest.update('\n');
    }
    return { files: files.length, bytes: totalBytes, sha256: digest.digest('hex') };
}

function remoteDirectory(output, selectedVersion) {
    return path.join(output, `remote_v${selectedVersion}`, 'remote');
}

function bundleConfigFiles(directory, name) {
    const bundleDirectory = path.join(directory, name);
    const files = fs.existsSync(bundleDirectory) ? fs.readdirSync(bundleDirectory) : [];
    return files.filter(file => /^config\.[0-9a-f]{5,32}\.json$/.test(file)).sort();
}

function bundleHasConfig(directory, name) {
    return bundleConfigFiles(directory, name).length > 0;
}

function assertBundleConfig(directory, name) {
    const bundleDirectory = path.join(directory, name);
    if (bundleHasConfig(directory, name)) return;
    throw new Error(
        `missing MD5 bundle config for ${name} at ${bundleDirectory}; enable md5Cache before building`,
    );
}

function releasedVersions(output) {
    if (!fs.existsSync(output)) return [];
    return fs.readdirSync(output, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^remote_v[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name))
        .map(entry => version(entry.name.slice('remote_v'.length)))
        .sort(compareVersions);
}

function addCompatibilityConfigAliases(
    output,
    target,
    selectedVersion,
    bundles,
    minPackageVersion,
    maxPackageVersion,
) {
    const releases = releasedVersions(output);
    const aliases = [];
    for (const name of bundles) {
        const nativeFiles = bundleConfigFiles(target, name);
        if (nativeFiles.length !== 1) {
            throw new Error(
                `expected one MD5 bundle config for ${name} at ${path.join(target, name)}, found ${nativeFiles.length}`,
            );
        }
        const nativeFile = nativeFiles[0];
        const legacyFiles = new Set();
        for (const releaseVersion of releases) {
            if (compareVersions(releaseVersion, selectedVersion) >= 0) continue;
            if (compareVersions(releaseVersion, minPackageVersion) < 0) continue;
            if (maxPackageVersion && compareVersions(releaseVersion, maxPackageVersion) > 0) continue;
            for (const file of bundleConfigFiles(remoteDirectory(output, releaseVersion), name)) {
                legacyFiles.add(file);
            }
        }
        for (const legacyFile of legacyFiles) {
            if (legacyFile === nativeFile) continue;
            const destination = path.join(target, name, legacyFile);
            if (!fs.existsSync(destination)) {
                fs.copyFileSync(path.join(target, name, nativeFile), destination, fs.constants.COPYFILE_EXCL);
            }
            aliases.push({ bundle: name, file: legacyFile, source: nativeFile });
        }
    }
    return aliases;
}

function stage(command, options) {
    const selectedVersion = version(command, 'version');
    const appVersion = readAppVersion();
    const source = resolvePath(options.source, 'build/wechatgame/remote');
    const output = resolvePath(options.out, defaultOutput);
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory())
        throw new Error(`remote source not found: ${source}`);
    const bundles = bundleNames(source);
    if (!bundles.length) throw new Error(`remote source has no bundle directories: ${source}`);

    const target = remoteDirectory(output, selectedVersion);
    if (fs.existsSync(target)) {
        throw new Error(`refusing to overwrite immutable release: ${target}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
    for (const name of bundles) assertBundleConfig(target, name);

    const existing = readManifest(output);
    const previous = existing?.current && version(existing.current) !== selectedVersion
        ? version(existing.current) : existing?.previous;
    const retainedBundles = Object.fromEntries(Object.entries(existing?.bundles || {})
        .filter(([name]) => !bundles.includes(name))
        .map(([name, value]) => [name, version(value, `${name} version`)]));
    const fallback = options.fallback ? version(options.fallback, 'fallback')
        : previous || existing?.fallback || selectedVersion;
    const minPackageVersion = options['min-package']
        ? version(options['min-package'], 'min-package') : appVersion;
    const maxPackageVersion = options['max-package']
        ? version(options['max-package'], 'max-package')
        : existing?.max_package_version ? version(existing.max_package_version, 'max-package') : undefined;
    if (maxPackageVersion && maxPackageVersion !== minPackageVersion &&
        compareVersions(maxPackageVersion, minPackageVersion) < 0)
        throw new Error(`invalid package compatibility range: ${minPackageVersion}..${maxPackageVersion}`);
    const configAliases = addCompatibilityConfigAliases(
        output,
        target,
        selectedVersion,
        bundles,
        minPackageVersion,
        maxPackageVersion,
    );
    const updatedAt = new Date().toISOString();
    const release = {
        schema: 1,
        version: selectedVersion,
        generatedAt: updatedAt,
        source: path.relative(projectRoot, source),
        bundles,
        configAliases,
        ...inspectRemote(target),
    };
    writeJson(path.join(path.dirname(target), 'release.json'), release);

    const manifest = {
        schema: 1,
        current: selectedVersion,
        fallback: version(fallback, 'fallback'),
        previous,
        rollback_to: null,
        next: null,
        gray_percent: 0,
        force_restart: false,
        min_package_version: minPackageVersion,
        ...(maxPackageVersion ? { max_package_version: maxPackageVersion } : {}),
        // Keep explicit mappings for renamed/retired bundles so older clients can
        // continue loading their immutable previous directories.
        bundles: {
            ...retainedBundles,
            ...Object.fromEntries(bundles.map(name => [name, selectedVersion])),
        },
        updated_at: updatedAt,
    };
    writeJson(manifestPath(output), manifest);
    console.log(`[remote] staged ${selectedVersion}: ${bundles.length} bundles, ${release.files} files, ${release.bytes} bytes`);
    console.log(`[remote] digest ${release.sha256}`);
    console.log(`[remote] package compatibility ${minPackageVersion}..${maxPackageVersion || '-'} (appVersion=${appVersion})`);
    if (configAliases.length) {
        console.log(`[remote] compatibility config aliases: ${configAliases.map(({ bundle, file }) => `${bundle}/${file}`).join(', ')}`);
    }
    console.log(`[remote] upload ${path.dirname(target)}/ -> cos://<bucket>/<cdn-root>/remote_v${selectedVersion}/`);
    console.log(`[remote] upload ${manifestPath(output)} -> cos://<bucket>/<cdn-root>/config/remote_version.json`);
}

function activate(command, options, rollback) {
    const selectedVersion = version(command, 'version');
    const output = resolvePath(options.out, defaultOutput);
    const existing = readManifest(output);
    if (!existing) throw new Error(`manifest not found: ${manifestPath(output)}`);
    const target = remoteDirectory(output, selectedVersion);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory())
        throw new Error(`remote version is not staged: ${target}`);

    const previousCurrent = existing.current ? version(existing.current) : undefined;
    const updatedAt = new Date().toISOString();
    const targetDirectory = remoteDirectory(output, selectedVersion);
    const nextBundles = Object.fromEntries(Object.entries(existing.bundles || {}).map(([name, value]) => {
        const normalized = version(value, `${name} version`);
        const canMove = normalized === previousCurrent && bundleHasConfig(targetDirectory, name);
        return [name, canMove ? selectedVersion : normalized];
    }));
    for (const [name, selectedBundleVersion] of Object.entries(nextBundles)) {
        assertBundleConfig(remoteDirectory(output, selectedBundleVersion), name);
    }
    const releaseFile = path.join(path.dirname(targetDirectory), 'release.json');
    if (fs.existsSync(releaseFile)) {
        const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
        for (const alias of release.configAliases || []) {
            const nativeFile = path.join(targetDirectory, alias.bundle, alias.source);
            const aliasFile = path.join(targetDirectory, alias.bundle, alias.file);
            if (!fs.existsSync(nativeFile) || !fs.existsSync(aliasFile) ||
                !fs.readFileSync(aliasFile).equals(fs.readFileSync(nativeFile))) {
                throw new Error(`compatibility config alias is incomplete: ${alias.bundle}/${alias.file}`);
            }
        }
    }
    const manifest = {
        ...existing,
        schema: 1,
        current: selectedVersion,
        fallback: rollback && previousCurrent && previousCurrent !== selectedVersion
            ? previousCurrent : version(existing.fallback || selectedVersion),
        previous: previousCurrent && previousCurrent !== selectedVersion ? previousCurrent : existing.previous || null,
        rollback_to: null,
        updated_at: updatedAt,
        bundles: nextBundles,
    };
    writeJson(manifestPath(output), manifest);
    console.log(`[remote] ${rollback ? 'rolled back' : 'activated'} ${selectedVersion}`);
    console.log(`[remote] upload ${manifestPath(output)} -> cos://<bucket>/<cdn-root>/config/remote_version.json`);
}

function verify(options) {
    const output = resolvePath(options.out, defaultOutput);
    const manifest = readManifest(output);
    if (!manifest) throw new Error(`manifest not found: ${manifestPath(output)}`);
    const selected = version(manifest.current);
    const bundleVersions = manifest.bundles && typeof manifest.bundles === 'object' ? manifest.bundles : {};
    const checks = Object.entries(bundleVersions);
    if (!checks.length) throw new Error('manifest has no bundle mappings');
    for (const [name, value] of checks) {
        assertBundleConfig(remoteDirectory(output, version(value, `${name} version`)), name);
    }
    const currentDirectory = remoteDirectory(output, selected);
    const releaseFile = path.join(path.dirname(currentDirectory), 'release.json');
    if (!fs.existsSync(releaseFile)) throw new Error(`release metadata not found: ${releaseFile}`);
    const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
    for (const alias of release.configAliases || []) {
        const nativeFile = path.join(currentDirectory, alias.bundle, alias.source);
        const aliasFile = path.join(currentDirectory, alias.bundle, alias.file);
        if (!fs.existsSync(nativeFile) || !fs.existsSync(aliasFile) ||
            !fs.readFileSync(aliasFile).equals(fs.readFileSync(nativeFile))) {
            throw new Error(`compatibility config alias is incomplete: ${alias.bundle}/${alias.file}`);
        }
    }
    console.log(`[remote] verified current=${selected}, ${checks.length} bundle mappings`);
    if (manifest.min_package_version || manifest.max_package_version) {
        console.log(`[remote] package compatibility ${manifest.min_package_version || '-'}..${manifest.max_package_version || '-'}`);
    }
}

try {
    const { positional, options } = parseArgs(process.argv.slice(2));
    const [command, value] = positional;
    if (!command || command === 'help' || command === '--help') usage();
    else if (command === 'stage') stage(value, options);
    else if (command === 'activate') activate(value, options, false);
    else if (command === 'rollback') activate(value, options, true);
    else if (command === 'verify') verify(options);
    else {
        usage();
        process.exitCode = 1;
    }
} catch (error) {
    console.error(`[remote] ${error.message}`);
    process.exitCode = 1;
}
