import { tr } from '../../shared/i18n';
import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

const plain = new LanguageSupport(
  StreamLanguage.define({
    token(stream) {
      stream.skipToEnd();
      return null;
    },
  }),
);
export interface CodeLanguageMetadata {
  readonly name: string;
  readonly fence: string;
  readonly aliases: readonly string[];
}
const commonAliases: Readonly<Record<string, string>> = {
  py: 'Python',
  rs: 'Rust',
  golang: 'Go',
  cs: 'C#',
  csharp: 'C#',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  shell: 'Shell',
  yml: 'YAML',
  md: 'Markdown',
  ps1: 'PowerShell',
  powershell: 'PowerShell',
  'text/javascript': 'JavaScript',
  'application/javascript': 'JavaScript',
  'application/json': 'JSON',
  'text/css': 'CSS',
  'text/html': 'HTML',
};
/** Public descriptions only. A module is loaded by the Markdown parser on first use. */
export class CodeLanguageRegistry {
  readonly metadata: readonly CodeLanguageMetadata[];
  private descriptions = new Map<string, LanguageDescription>();
  private pending = new Map<LanguageDescription, Promise<LanguageSupport>>();
  private guards = new Set<() => boolean>();
  private publications = new Set<() => void>();
  private generation = 0;
  private errors = new Map<string, string>();
  constructor(source: readonly LanguageDescription[] = languages) {
    this.metadata = Object.freeze(
      source.map((original) => {
        const fence =
          original.alias.find((alias) => !/\s/.test(alias)) ??
          original.name.toLowerCase().replaceAll(/\s+/g, '-');
        const description = LanguageDescription.of({
          name: original.name,
          alias: original.alias,
          extensions: original.extensions,
          filename: original.filename,
          load: async () => {
            let support: LanguageSupport;
            try {
              support = await original.load();
            } catch (error) {
              this.errors.set(
                original.name,
                error instanceof Error ? error.message.slice(0, 300) : tr('语言模块未能加载'),
              );
              support = plain;
            }
            await this.publication();
            return support;
          },
        });
        const load = description.load.bind(description);
        description.load = () => {
          if (description.support) return Promise.resolve(description.support);
          const existing = this.pending.get(description);
          if (existing) return existing;
          const promise = load()
            .then((support) => {
              this.generation++;
              return support;
            })
            .finally(() => this.pending.delete(description));
          this.pending.set(description, promise);
          return promise;
        };
        const aliases = Object.freeze([...new Set([...original.alias, fence])]);
        for (const alias of aliases)
          if (!this.descriptions.has(alias.toLowerCase()))
            this.descriptions.set(alias.toLowerCase(), description);
        return Object.freeze({ name: original.name, fence, aliases });
      }),
    );
    for (const [alias, name] of Object.entries(commonAliases)) {
      const description = this.descriptions.get(name.toLowerCase());
      if (description) this.descriptions.set(alias, description);
    }
  }
  resolve = (info: string): LanguageDescription | null =>
    this.descriptions.get(info.trim().split(/\s+/)[0]?.toLowerCase() ?? '') ?? null;
  /** Undefined while a skipping parser may still be in the syntax tree. */
  cacheVersion = (): number | undefined => (this.pending.size ? undefined : this.generation);
  error(info: string): string | undefined {
    const description = this.resolve(info);
    return description ? this.errors.get(description.name) : undefined;
  }
  guard(blocked: () => boolean): () => void {
    this.guards.add(blocked);
    return () => {
      this.guards.delete(blocked);
      queueMicrotask(() => this.flush());
    };
  }
  flush(): void {
    if ([...this.guards].some((blocked) => blocked())) return;
    for (const resolve of this.publications) resolve();
    this.publications.clear();
  }
  private publication(): Promise<void> {
    if (![...this.guards].some((blocked) => blocked())) return Promise.resolve();
    return new Promise((resolve) => this.publications.add(resolve));
  }
}
export const codeLanguageRegistry = new CodeLanguageRegistry();
