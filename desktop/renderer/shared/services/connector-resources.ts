import type { ConnectorContext, ConnectorResources } from '../../../shared/connector-resources';
import type { HomeConnectorCatalogItem, HomeConnectorTool } from '../../../shared/home';
import type { readEnablement, ToolEnablementCard, ToolEnablementRequest } from '../../chat/models/connector-tool-enablement';

function hostRequest<T>(request: object, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const revision = new URLSearchParams(location.search).get('revision');
    if (signal?.aborted) { reject(new Error('请求已取消')); return; }
    if (window.parent === window || !revision) { reject(new Error('请在桌面客户端中打开')); return; }
    const channel = new MessageChannel();
    const timer = setTimeout(() => finish(new Error('工作区请求超时，请重试。')), 65_000);
    const abort = () => finish(new Error('请求已取消'));
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      channel.port1.close();
      if (error) reject(error); else resolve(value as T);
    };
    signal?.addEventListener('abort', abort, { once: true });
    channel.port1.onmessage = event => event.data.error ? finish(new Error(event.data.error)) : finish(undefined, event.data.value);
    window.parent.postMessage({ ...request, revision }, '*', [channel.port2]);
  });
}
export const chatConnectorResources: ConnectorResources = {
  context: () => hostRequest<ConnectorContext>({ type: 'beings:connector-resource', operation: 'context', args: [] }),
  confirmDelete: () => hostRequest<boolean>({ type: 'beings:connector-resource', operation: 'confirm-delete', args: [] }),
  request: (context, path, method, body, signal) => hostRequest({ type: 'beings:connector-resource', operation: 'request', args: [context, path, method, body] }, signal),
};

export const chatConnectorToolEnablement = {
  read: (card: ToolEnablementRequest, signal: AbortSignal) => hostRequest<Awaited<ReturnType<typeof readEnablement>>>(
    { type: 'beings:connector-tool-enablement', operation: 'read', card }, signal,
  ),
  confirm: (card: ToolEnablementCard) => hostRequest<HomeConnectorTool>(
    { type: 'beings:connector-tool-enablement', operation: 'confirm', card },
  ),
};

export const chatConnectorConnection = {
  read: (releaseId: string, signal: AbortSignal, connectionId?: string) => hostRequest<Pick<HomeConnectorCatalogItem, 'name' | 'description'> | undefined>(
    { type: 'beings:connector-connection', operation: 'read', releaseId, connectionId }, signal,
  ),
  open: (releaseId: string, connectionId?: string) => hostRequest<boolean>(
    { type: 'beings:connector-connection', operation: 'open', releaseId, connectionId },
  ),
};
