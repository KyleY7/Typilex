import fs from 'node:fs';
import { rgPath } from '@vscode/ripgrep';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));

if (['linux', 'darwin', 'win32'].includes(process.platform)) {
  const root = path.resolve(scriptDirectory, '..');
  const output = path.join(root, 'out', 'native');
  if (fs.existsSync(path.dirname(output)) && fs.lstatSync(path.dirname(output)).isSymbolicLink())
    throw Error('Build output must not be a link');
  const stat = fs.existsSync(output) ? fs.lstatSync(output) : null;
  if (stat?.isSymbolicLink()) throw Error('Native build output must not be a link');
  fs.mkdirSync(output, { recursive: true });
  const rg = path.join(output, path.basename(rgPath));
  if (fs.existsSync(rg) && fs.lstatSync(rg).isSymbolicLink()) throw Error('Unsafe rg target');
  fs.copyFileSync(rgPath, rg);
  if (process.platform !== 'win32') fs.chmodSync(rg, 0o755);
  const target = path.join(
    output,
    process.platform === 'win32' ? 'windows-directory.exe' : 'posix-move',
  );
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())
    throw Error('Native executable must not be a link');
  if (process.platform !== 'win32') {
    execFileSync(
      'cc',
      ['-O2', '-o', target, path.join(scriptDirectory, 'native', 'posix-move.c')],
      { stdio: 'inherit' },
    );
  } else {
    const compiler = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    if (!fs.existsSync(compiler))
      throw Error('Windows .NET Framework C# compiler is required to build directory attributes');
    execFileSync(
      compiler,
      [
        '/nologo',
        '/target:exe',
        '/platform:x64',
        '/optimize+',
        '/out:' + target,
        path.join(scriptDirectory, 'native', 'windows-directory.cs'),
      ],
      { windowsHide: true, stdio: 'inherit' },
    );
  }
}
