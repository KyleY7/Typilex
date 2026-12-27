import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { codeMirrorWindowsInput } from './codemirror-windows-input';
import { neutralServiceIcons } from './zenuml-icons';

export default defineConfig({
  main: { build: { sourcemap: true } },
  preload: { build: { sourcemap: true } },
  renderer: {
    plugins: [
      react(),
      neutralServiceIcons(),
      codeMirrorWindowsInput(resolve('src/shared/input-window.ts')),
    ],
    worker: { format: 'es' },
    build: {
      minify: true,
      sourcemap: true,
      assetsInlineLimit: 0,
      rolldownOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          diagram: resolve('src/renderer/diagram.html'),
        },
      },
    },
  },
});
