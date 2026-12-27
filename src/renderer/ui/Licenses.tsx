import { tr } from '../../shared/i18n';
import { useEffect, useState } from 'react';
import type { LicenseArchive } from '../../shared/contracts';

export function Licenses() {
  const [archive, setArchive] = useState<LicenseArchive>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let active = true;
    void window.desktop
      .licenses()
      .then((result) => {
        if (!active) return;
        if (result.ok) setArchive(result.value);
        else setError(result.error.message);
      })
      .catch(() => {
        if (active) setError(tr('无法读取许可清单。'));
      });
    return () => {
      active = false;
    };
  }, []);
  const [selected, pick] = useState<number>();
  if (error) return <p role="alert">{error}</p>;
  if (!archive) return <p>{tr('正在读取许可…')}</p>;
  const list = archive.rows.filter((row) =>
    (row.name + ' ' + row.license).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = list[selected ?? 0];
  return (
    <>
      <p>{tr('本地 Markdown 编辑器 · 无遥测')}</p>
      <input
        className="license-search"
        type="search"
        placeholder={tr('搜索组件或许可')}
        aria-label={tr('搜索组件或许可')}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          pick(0);
        }}
      />
      <div className="license-grid">
        <div>
          {list.map((row, index) => (
            <button
              key={index}
              type="button"
              aria-pressed={current === row}
              onClick={() => pick(index)}
            >
              {row.name}
              <small>
                {row.version ?? tr('嵌入组件')} · {row.license}
              </small>
            </button>
          ))}
        </div>
        {current ? (
          <pre tabIndex={0}>{current.hashes.map((hash) => archive.texts[hash]).join('\n\n')}</pre>
        ) : (
          <p>{tr('无匹配项')}</p>
        )}
      </div>
      <small>
        {tr('共')} {archive.rows.length}{' '}
        {tr('项，包含构建中可能未用到的依赖。Chromium 通知见发行包的 LICENSES.chromium.html。')}
      </small>
    </>
  );
}
