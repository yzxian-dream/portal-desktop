import { useEffect, useState } from 'react';
import { chatConnectorConnection } from '../../shared/services/connector-resources';

export function ConnectorConnection({ releaseId }: { releaseId: string }) {
  const [app, setApp] = useState<Awaited<ReturnType<typeof chatConnectorConnection.read>>>();
  const [state, setState] = useState<'idle' | 'opening' | 'opened' | 'error'>('idle');

  useEffect(() => {
    const controller = new AbortController();
    void chatConnectorConnection.read(releaseId, controller.signal).then(app => {
      if (!controller.signal.aborted) setApp(app);
    }).catch(() => {});
    return () => controller.abort();
  }, [releaseId]);

  if (!app) return null;
  const open = async () => {
    setState('opening');
    try {
      await chatConnectorConnection.open(releaseId);
      setState('opened');
    } catch {
      setState('error');
    }
  };

  return <section className="connector-enablement-card" aria-label={`连接 ${app.name}`}>
    <strong>{app.name}</strong>
    {app.description && <p>{app.description}</p>}
    {state === 'opened' ? <p role="status">请按连接页面的提示完成连接，再返回聊天。</p> : <div>
      <button type="button" onClick={() => void open()} disabled={state === 'opening'}>
        {state === 'opening' ? '正在打开…' : `连接 ${app.name}`}
      </button>
    </div>}
    {state === 'error' && <p role="alert">无法打开连接流程，请重试。</p>}
  </section>;
}
