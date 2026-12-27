import type { Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

// Only intercept the pinned optional asset collection, never the diagram engine.
export function neutralServiceIcons(): Plugin {
  const entry = createRequire(resolve('package.json')).resolve('@zenuml/core');
  const file = resolve(dirname(entry), 'cloud-icons-eHuugVSv.js');
  const source = readFileSync(file, 'utf8');
  const table = source.slice(source.indexOf('w7 = {'), source.indexOf('}, Z7 ='));
  const keys = [...table.matchAll(/^ {2}(\w+): \w+,?$/gm)].map((match) => match[1]);
  const names = source.slice(source.lastIndexOf('export {')).matchAll(/ as (\w+)/g);
  if (keys.length < 400 || [...names].map((m) => m[1]).join('') !== 'ACabcdefghij')
    throw Error('Check ZenUML icon exports before updating the build.');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><g fill="none" stroke="#526479" stroke-width="2"><rect x="5" y="6" width="30" height="12" rx="3"/><rect x="5" y="22" width="30" height="12" rx="3"/><path d="M10 12h4m-4 16h4M20 18v4"/></g></svg>';
  return {
    name: 'typilex-neutral-service-icons',
    enforce: 'pre',
    load(id) {
      if (!id.includes('cloud-icons-') || resolve(id.split('?')[0]) !== file) return null;
      return (
        'const icon=' +
        JSON.stringify(svg) +
        '; const group={default:icon};export const C={cloudIcons:Object.fromEntries(' +
        JSON.stringify(keys) +
        '.map(k=>[k,icon]))};export {icon as a,icon as b,icon as c,icon as d,icon as e,icon as i,group as A,group as f,group as g,group as h,group as j};'
      );
    },
  };
}
