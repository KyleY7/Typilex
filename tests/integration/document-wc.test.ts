import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Text } from '@codemirror/state';
import { it, expect } from 'vitest';
import { countDocument } from '../../src/shared/document-count';

const binary = 'C:/Program Files/Git/usr/bin/wc.exe';
const env = { ...process.env, LC_ALL: 'C.UTF-8', POSIXLY_CORRECT: '1' };
const fixtures = [
  '',
  '  \t\n',
  'a b\nc\td',
  '汉字 𠮷 😀\n〇\tA',
  '汉字，中文。测试',
  'a\u3000b\u00a0c\u202fd\u2007e',
  'a\u0085b\u2060c\u200bd',
  '👩‍💻 🚀 ✈️',
  'café cafe\u0301 Δοκιμή こんにちは مرحبا',
  '# 标题\n\n> 引用\n\n- [ ] 项目\n',
  '| A | B |\n| --- | --- |\n| 甲 | 乙 |',
  'a'.repeat(100000) + '\n结尾',
];
it.skipIf(!existsSync(binary))(
  'matches Git for Windows GNU wc -w on UTF-8 logical Markdown',
  () => {
    for (const input of fixtures) {
      const task = countDocument(Text.of(input.split('\n')));
      let step = task.next();
      while (!step.done) step = task.next();
      const reference = Number(execFileSync(binary, ['-w'], { input, env, encoding: 'utf8' }));
      expect(step.value.words, input.slice(0, 64)).toBe(reference);
    }
  },
);
