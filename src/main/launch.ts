import path from 'node:path';

export function launchPaths(args: readonly string[], cwd: string) {
  const paths = new Set<string>();
  let literal = false;
  for (const arg of args) {
    if (!literal && arg === '--') {
      literal = true;
      continue;
    }
    if (
      !arg ||
      (!literal && arg.startsWith('-')) ||
      arg.includes('\0') ||
      (/^[a-z][a-z\d+.-]*:/i.test(arg) && !path.isAbsolute(arg))
    )
      continue;
    paths.add(path.resolve(cwd, arg));
    if (paths.size > 256) break;
  }
  return [...paths];
}
