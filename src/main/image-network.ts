import { tr } from '../shared/i18n';
import { net, type Session } from 'electron';
import type { ImageFetch } from './images';
import { maxImageBytes } from '../shared/image-contracts';
import { DocumentError } from '../shared/contracts';

/** Electron 42 fetch rejects manual redirects. Expose each hop through public ClientRequest. */
export function imageNetwork(session: Session): ImageFetch {
  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const request = net.request({
        url,
        session,
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'manual',
        cache: 'no-store',
      });
      let settled = false;
      const finish = (value: Response | Error): void => {
        if (settled) return;
        settled = true;
        init.signal?.removeEventListener('abort', abort);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      const abort = () => {
        finish(new DocumentError('IMAGE_UNAVAILABLE', tr('图片加载已取消或超时。')));
        request.abort();
      };
      init.signal?.addEventListener('abort', abort, { once: true });
      request.on('error', (error) => finish(error));
      request.on('redirect', (status, _method, target) => {
        finish(new Response(null, { status, headers: { location: target } }));
        request.abort();
      });
      request.on('response', (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('end', () => {
          if (settled) return;
          try {
            const headers = new Headers();
            const runtimeHeaders: Record<string, string | string[]> = response.headers;
            for (const [key, values] of Object.entries(runtimeHeaders))
              for (const value of Array.isArray(values) ? values : [values])
                headers.append(key, value);
            const body = [204, 205, 304].includes(response.statusCode)
              ? null
              : new Uint8Array(Buffer.concat(chunks, size));
            finish(new Response(body, { status: response.statusCode, headers }));
          } catch {
            finish(new DocumentError('IMAGE_UNAVAILABLE', tr('图片响应无效。')));
          }
        });
        response.on('error', (error) => finish(error));
        response.on('aborted', () =>
          finish(new DocumentError('IMAGE_UNAVAILABLE', tr('图片响应已中断。'))),
        );
        response.on('data', (chunk) => {
          if (settled) return;
          size += chunk.length;
          if (size > maxImageBytes) {
            finish(new DocumentError('IMAGE_UNAVAILABLE', tr('图片超过 16 MiB。')));
            request.abort();
            return;
          }
          chunks.push(chunk);
        });
        const declaredHeader: string | string[] | undefined = response.headers['content-length'];
        const declared = Number(Array.isArray(declaredHeader) ? declaredHeader[0] : declaredHeader);
        if (declared > maxImageBytes) {
          finish(new DocumentError('IMAGE_UNAVAILABLE', tr('图片超过 16 MiB。')));
          request.abort();
        }
      });
      // In pinned Electron 42 the request 'close' precedes the response and even
      // redirect event. Only the incoming response lifecycle can complete it.
      if (init.signal?.aborted) abort();
      else request.end();
    });
}
