import { ipcRenderer } from 'electron';
import {
  diagramChannels,
  type DiagramServiceApi,
  type DiagramServiceRequest,
} from '../shared/diagram-contracts';
export function diagramServiceApi(): DiagramServiceApi {
  return {
    bootstrap: () => ipcRenderer.invoke(diagramChannels.bootstrap),
    ready: () => ipcRenderer.send(diagramChannels.ready),
    onRequest(listener) {
      const handler = (_event: Electron.IpcRendererEvent, request: DiagramServiceRequest) =>
        listener(request);
      ipcRenderer.on(diagramChannels.request, handler);
      return () => ipcRenderer.removeListener(diagramChannels.request, handler);
    },
    respond: (response) => ipcRenderer.send(diagramChannels.response, response),
  };
}
