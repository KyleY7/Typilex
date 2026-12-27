import { tr } from '../shared/i18n';
import { watch, type FSWatcher } from 'node:fs';
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse, generate, walk } from 'css-tree';
import type { ThemeList, CustomTheme } from '../shared/appearance';

const colors = new Set(
  'paper sidebar subtle hover selection line border ink secondary muted accent inverse shadow highlight error error-bg'
    .split(' ')
    .map((s) => '--' + s),
);
const properties = new Set(
  'color background-color font-size font-weight font-family font-style line-height letter-spacing text-decoration text-align text-indent border-radius border-color border-width border-style padding padding-inline padding-block margin-block margin-inline'.split(
    ' ',
  ),
);
export function themeCSS(source: string) {
  if (!source.trim() || source.length > 65536 || /[\\<>]/.test(source))
    throw Error(tr('样式为空、过大或含不支持的字符'));
  const tree = parse(source, {
    parseCustomProperty: true,
    onParseError(error) {
      throw error;
    },
  });
  if (tree.type !== 'StyleSheet') throw Error(tr('需要 CSS 样式表'));
  const rules: string[] = [];
  for (const rule of tree.children.toArray()) {
    if (rule.type !== 'Rule' || rule.prelude.type !== 'SelectorList')
      throw Error(tr('不支持导入或外部资源'));
    const selectors = rule.prelude.children.toArray().map((s) => {
      const selector = generate(s);
      if (selector === ':root') return ':root[data-palette]';
      if (
        !/^(?:\.cm-[\w-]+|h[1-6]|blockquote|pre|code|p|ul|ol|li|td|th|table|a|strong|em)(?:[ .][\w-]+)*$/.test(
          selector,
        )
      )
        throw Error(tr('请选择编辑器元素'));
      return '.workspace[data-mode] .cm-editor ' + selector;
    });
    const values: string[] = [];
    for (const entry of rule.block.children.toArray()) {
      if (entry.type !== 'Declaration' || entry.value.type !== 'Value')
        throw Error(tr('无效的 CSS 声明'));
      const prop = entry.property;
      if (!colors.has(prop) && (!properties.has(prop) || selectors.includes(':root[data-palette]')))
        throw Error(tr('不支持 ') + prop);
      walk(entry.value, (n) => {
        if (
          n.type === 'Url' ||
          n.type === 'Raw' ||
          (n.type === 'Function' &&
            !/^(rgb|rgba|hsl|hsla|var|calc|clamp|min|max|light-dark)$/i.test(n.name))
        )
          throw Error(tr('禁止加载资源或执行动态内容'));
      });
      const value = generate(entry.value);
      if (!value || /[;{}]/.test(value)) throw Error(tr('属性值无效'));
      values.push(prop + ':' + value + (entry.important ? '!important' : ''));
    }
    rules.push(selectors.join(',') + '{' + values.join(';') + '}');
  }
  if (!rules.length) throw Error(tr('请添加样式规则'));
  return rules.join('\n');
}

export class ThemeFolder {
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private cached = new Map<string, CustomTheme>();
  private revision = 0;
  constructor(
    readonly directory: string,
    private notify: (list: ThemeList) => void,
  ) {}
  private async ensure() {
    await mkdir(this.directory, { recursive: true });
    if (!(await lstat(this.directory)).isDirectory()) throw Error(tr('主题文件夹不能是链接。'));
  }
  async load(): Promise<ThemeList> {
    await this.ensure();
    if (!this.watcher) {
      this.watcher = watch(this.directory, { persistent: false }, () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(
          () =>
            void this.load().then(this.notify, () =>
              this.notify({
                themes: [...this.cached.values()],
                warnings: [tr('无法重新读取主题。')],
              }),
            ),
          180,
        );
      });
      this.watcher.on('error', () => {
        this.close();
        this.notify({
          themes: [...this.cached.values()],
          warnings: [tr('主题监听中断，请重新打开外观设置。')],
        });
      });
    }
    const rev = ++this.revision;
    const warnings: string[] = [],
      themes: CustomTheme[] = [];
    const names = (await readdir(this.directory))
      .filter((n) => /^[\p{L}\p{N} ._-]{1,96}\.css$/iu.test(n))
      .sort();
    if (names.length > 32) warnings.push(tr('仅载入前 32 个主题。'));
    for (const name of names.slice(0, 32)) {
      const id = 'user:' + name;
      try {
        const file = path.join(this.directory, name);
        const stat = await lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)
          throw Error(tr('请使用 64 KiB 以内的普通文件'));
        const css = themeCSS(await readFile(file, 'utf8'));
        themes.push({
          id,
          name: name.replace(/(?:\.dark)?\.css$/i, ''),
          mode: /\.dark\.css$/i.test(name) ? 'dark' : 'light',
          css,
        });
      } catch (e) {
        warnings.push(name + ' · ' + String(e).slice(0, 140));
        const previous = this.cached.get(id);
        if (previous) themes.push(previous);
      }
    }
    if (rev === this.revision) this.cached = new Map(themes.map((theme) => [theme.id, theme]));
    return { themes: [...this.cached.values()], warnings };
  }
  close() {
    clearTimeout(this.timer);
    this.watcher?.close();
    this.watcher = undefined;
  }
}
