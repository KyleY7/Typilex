import type { ImageDocument } from '../image-context';
import type { Result } from '../../../shared/contracts';
import type { ImageResource } from '../../../shared/image-contracts';

export type Preview = ImageResource | { data: Blob; version: string; bytes: number };
interface Cached {
  context: ImageDocument;
  resource: Preview;
  expires: number;
}

// One bounded cache per renderer, shared by the view plugins created on tab switches.
// A new context invalidates even an identical path (explicit reload or Save As).
const entries = new Map<string, Cached>();
let bytes = 0;
function remove(key: string) {
  const old = entries.get(key);
  if (old) bytes -= old.resource.bytes;
  entries.delete(key);
}
export function releaseImagePreviews(id: string) {
  for (const [key, item] of entries) if (item.context.id === id) remove(key);
}

export async function loadPreview(
  context: ImageDocument,
  source: string,
  current: () => boolean,
): Promise<Result<Preview>> {
  const remote = /^https?:/i.test(source);
  const key = context.id + '\0' + source;
  const old = entries.get(key);
  const cached = old?.context === context ? old.resource : undefined;
  if (remote && cached && old && old.expires > performance.now()) {
    entries.delete(key);
    entries.set(key, old);
    return { ok: true, value: cached };
  }
  // Reopen local files and validate identity, length and timestamps before reuse.
  const known = cached && 'version' in cached ? cached.version : undefined;
  const result = await window.desktop.loadImage({
    id: context.id,
    source,
    preview: true,
    ...(known ? { known } : {}),
  });
  if (!result.ok) return result;
  const value = result.value;
  let resource: Preview;
  if (value.data === null) {
    if (!cached) throw Error('Missing image preview');
    resource = cached;
  } else if ('version' in value) {
    resource = {
      data: new Blob([value.data], { type: value.mime }),
      version: value.version,
      bytes: value.bytes,
    };
  } else resource = value;
  if (current() && (remote || 'version' in resource)) {
    remove(key);
    entries.set(key, { context, resource, expires: performance.now() + 30000 });
    bytes += resource.bytes;
    while (bytes > 32 * 1024 * 1024 || entries.size > 128) remove(entries.keys().next().value!);
  }
  return { ok: true, value: resource };
}
