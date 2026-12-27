import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

export function notices(root) {
  const read = (file) => readFileSync(join(root, file));
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const lock = JSON.parse(read('package-lock.json')).packages;
  const { entries } = JSON.parse(read('licenses/diagram-dependencies/manifest.json'));
  const rows = [],
    texts = {},
    covered = new Set();
  const record = (name, version, license, files) => {
    const hashes = files.map(({ bundled, sha256 }) => {
      const bytes = read(bundled),
        hash = digest(bytes);
      if (sha256 && hash !== sha256) throw Error('Changed license file ' + bundled);
      texts[hash] = bytes.toString('utf8');
      return hash;
    });
    if (!hashes.length) throw Error('Missing notice ' + name);
    rows.push({ name, version, license, hashes });
  };
  for (const entry of entries) {
    const { name, version, license, path, notices } = entry;
    if (path) {
      const pkg = lock[path];
      if (
        !pkg ||
        path.split('node_modules/').pop() !== name ||
        version !== pkg.version ||
        license !== pkg.license
      )
        throw Error('Lock mismatch ' + name);
      covered.add(path);
    } else if (version !== null || !entry.source) throw Error('Unknown embedded component ' + name);
    record(name, version, license ?? (name === 'khroma' ? 'MIT' : '—'), notices);
  }
  for (const [name, file] of [
    ['chokidar', 'licenses/chokidar-MIT.txt'],
    ['readdirp', 'licenses/readdirp-MIT.txt'],
    ['@vscode/ripgrep', 'licenses/vscode-ripgrep.txt'],
    ['electron', 'node_modules/electron/LICENSE'],
  ]) {
    const path = 'node_modules/' + name,
      pkg = lock[path];
    if (JSON.parse(read(path + '/package.json')).version !== pkg.version)
      throw Error('Installed version mismatch ' + name);
    record(name, pkg.version, pkg.license, [
      { bundled: file, sha256: digest(read(path + '/LICENSE')) },
    ]);
    covered.add(path);
  }
  for (const [path, pkg] of Object.entries(lock))
    if (path && !pkg.dev && !covered.has(path)) throw Error('Unlisted runtime dependency ' + path);
  record('Typilex', lock[''].version, lock[''].license, [{ bundled: 'LICENSE' }]);
  record('ripgrep', '15.0.0', 'MIT', [{ bundled: 'licenses/ripgrep-MIT.txt' }]);
  record('Unicode Case Folding', '17.0.0', 'Unicode-3.0', [
    { bundled: 'licenses/Unicode-3.0.txt' },
  ]);
  record('SCOWL', 'en-US-10-2', 'SCOWL', [{ bundled: 'licenses/README_en_US.txt' }]);
  rows.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { rows, texts, lockHash: digest(read('package-lock.json')) };
}
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = notices(root);
  mkdirSync(join(root, 'out'), { recursive: true });
  writeFileSync(join(root, 'out', 'legal.json'), JSON.stringify(result));
  console.log(
    result.rows.length +
      ' notice entries, ' +
      Object.keys(result.texts).length +
      ' distinct license texts',
  );
}
