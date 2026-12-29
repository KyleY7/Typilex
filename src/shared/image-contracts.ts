export const imageChannel = 'image:load';
export const cancelPreviewChannel = 'image:cancel-previews';
export interface UploadResult {
  urls: (string | null)[];
  errors: string[];
  cancelled: boolean;
}
export interface ImageAction {
  id: string;
  source: string;
  action: 'move' | 'rename' | 'trash' | 'reveal' | 'copy';
  png?: Uint8Array;
}
export const maxImageBytes = 16 * 1024 * 1024;
export interface ImageRequest {
  id: string;
  source: string;
}
/** Image bytes are displayed only in an img element, never inserted as source HTML. */
export interface ImageResource {
  data: string;
  mime: string;
  bytes: number;
}

/** Large preview images travel as binary. Export still receives an embedded data URL. */
export type ImagePreview =
  | ImageResource
  | { data: ArrayBuffer; mime: string; bytes: number; version: string }
  | { data: null };
