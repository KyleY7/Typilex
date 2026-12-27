export const diagramChannels = {
  render: 'diagram:render',
  bootstrap: 'diagram-service:bootstrap',
  ready: 'diagram-service:ready',
  request: 'diagram-service:request',
  response: 'diagram-service:response',
} as const;
export interface DiagramServiceRequest {
  id: number;
  source: string;
}
export type DiagramServiceResponse =
  | { id: number; ok: true; svg: string; durationMs: number; cold: boolean }
  | { id: number; ok: false; error: string };
export interface DiagramServiceApi {
  bootstrap(): Promise<{ nonce: string }>;
  ready(): void;
  onRequest(listener: (request: DiagramServiceRequest) => void): () => void;
  respond(response: DiagramServiceResponse): void;
}
