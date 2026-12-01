import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { parseConnection } from '../desktop/main/chat/connection';
import type { HomeClient } from '../desktop/main/home/client';
import { HomeWebTools } from '../desktop/main/home/web-tools';
import { HomeError } from '../desktop/main/home/protocol';

const transport = vi.hoisted(() => ({ fixture: '', connects: vi.fn() }));
vi.mock('ws', async importOriginal => {
  const mod = await importOriginal<typeof import('ws')>();
  return {
    ...mod,
    default: class extends mod.default {
      constructor(url: URL, options: import('ws').ClientOptions) {
        transport.connects(url.href);
        super(transport.fixture, options);
      }
    },
  };
});

const connection = parseConnection('https://loom.example/test-being/?token=fixture');
const search = { name: 'web_search', description: 'Search public pages', inputSchema: { type: 'object' } };
const read = { name: 'web_read', description: 'Read public URLs', inputSchema: { type: 'object' } };
const calls: { type: string; hello?: Record<string, unknown>; call?: unknown; rpc_id?: string }[] = [];
let server: WebSocketServer | undefined;
let service: HomeWebTools | undefined;
let root: string | undefined;

async function fixture(options: { wrongBinding?: boolean; disconnectOnCall?: boolean } = {}) {
  root = await mkdtemp(path.join(os.tmpdir(), 'home-web-tools-'));
  const peer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server = peer;
  await new Promise<void>(resolve => peer.once('listening', resolve));
  const address = peer.address();
  if (typeof address === 'string' || address === null) throw Error('fixture failed');
  transport.fixture = `ws://127.0.0.1:${address.port}`;
  const upgrade = vi.fn();
  peer.on('connection', (socket, req) => {
    upgrade(req.headers);
    socket.on('message', bytes => {
      const message = JSON.parse(bytes.toString());
      calls.push(message);
      const send = (data: object) => socket.send(JSON.stringify(data));
      if (message.type === 'hello') {
        send({ type: 'welcome', context: message.hello });
        send({ type: 'ping', nonce: 'fixture-nonce' });
      }
      if (message.type === 'catalog') send({
        type: 'native_result', request_id: message.request_id,
        result: { result: 'catalog', page: { tools: [search, read, { ...read, name: 'unrelated_tool' }] } },
      });
      if (message.type === 'call') {
        if (options.disconnectOnCall) { socket.terminate(); return; }
        const text = message.call.call.name === 'web_read' ? 'fixture page text' : 'fixture search result';
        send({ type: 'native_result', request_id: message.request_id,
          result: { result: 'tool_result', value: { content: [{ type: 'text', text }] } } });
      }
    });
  });
  const client = {
    authenticated: true, sessionVersion: 1,
    withNativeAuthorization: (run: (access: string) => unknown) => run('fixture-home-oauth'),
    request: vi.fn(async (route: string) => {
      if (route === '/v1/me') return { user: { id: 'owner' }, being: { id: 'profile' } };
      if (route === '/v1/me/heart') return {
        configured: true, origin: 'https://loom.example',
        heart_being_id: options.wrongBinding ? 'different-being' : connection.being,
      };
      if (route === '/v1/me/kit-hosts/registrations') return { target_id: 'target', generation: 3 };
      throw Error('unexpected route');
    }),
  };
  const web = new HomeWebTools(client as unknown as HomeClient, root, () => connection);
  service = web;
  return { web, client, upgrade };
}

afterEach(async () => {
  service?.close();
  if (server) {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) => server!.close(e => e ? reject(e) : resolve()));
  }
  if (root) await rm(root, { recursive: true, force: true });
  service = undefined;
  server = undefined;
  root = undefined;
  calls.length = 0;
  transport.connects.mockClear();
});

describe('Portal Home web tools', () => {
  it('uses Loom once for discovery and both calls without a Home login, and renews at expiry', async () => {
    let now = 100_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const raw = vi.fn(async (route: string, _init: RequestInit) => {
      if (route.endsWith('/exchange')) return { token: 'fixture-short-grant', expires_in: 600 };
      if (route.endsWith('/catalog')) return [search, read, { ...read, name: 'feishu' }];
      return { content: [] };
    });
    service = new HomeWebTools({ authenticated: false, sessionVersion: 1, raw } as unknown as HomeClient,
      '', () => connection);
    const signal = new AbortController().signal;
    try {
      expect(JSON.parse(await service.execute('home-web-tools', '{}', signal))).toEqual([search, read]);
      await service.execute('web_search', '{"query":"Rust"}', signal);
      await service.execute('web_read', '{"urls":["https://example.org"]}', signal);
      expect(raw.mock.calls[0][1]).toMatchObject({
        headers: { Authorization: 'Bearer fixture' },
        body: JSON.stringify({ heart_origin: 'https://loom.example', being_id: 'test-being' }),
      });
      expect(raw.mock.calls.slice(1).map(([, init]) => (init.headers as Record<string, string>).Authorization))
        .toEqual(Array(3).fill('Bearer fixture-short-grant'));
      expect(raw.mock.calls.map(([route]) => route.split('/').at(-1))).toEqual(['exchange', 'catalog', 'call', 'call']);
      now += 600_000;
      await service.execute('home-web-tools', '{}', signal);
      expect(raw.mock.calls.filter(([route]) => route.endsWith('/exchange'))).toHaveLength(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('does not replay a denied call and exchanges again after the Being changes', async () => {
    const raw = vi.fn(async (route: string, _init: RequestInit) => {
      if (route.endsWith('/exchange')) return { token: 'fixture-short-grant', expires_in: 600 };
      if (route.endsWith('/catalog')) return [search, read];
      throw new HomeError(403, 'access_denied');
    });
    let active = connection;
    service = new HomeWebTools({ authenticated: false, sessionVersion: 1, raw } as unknown as HomeClient,
      '', () => active);
    const signal = new AbortController().signal;
    await expect(service.execute('web_search', '{"query":"Rust"}', signal)).rejects.toThrow();
    expect(raw.mock.calls.filter(([route]) => route.endsWith('/call'))).toHaveLength(1);
    active = parseConnection('https://loom.example/another-being/?token=other-fixture');
    await service.execute('home-web-tools', '{}', signal);
    expect(raw.mock.calls[2][1].headers).toMatchObject({ Authorization: 'Bearer other-fixture' });
  });

  it('discovers and invokes only the intended tools over native Home', async () => {
    const { web, upgrade } = await fixture();
    const signal = new AbortController().signal;
    expect(JSON.parse(await web.execute('home-web-tools', '{}', signal))).toEqual([search, read]);
    expect(await web.execute('web_search', '{"query":"Rust"}', signal)).toContain('fixture search result');
    expect(await web.execute('web_read', '{"urls":["https://example.org"]}', signal)).toContain('fixture page text');
    expect(transport.connects).toHaveBeenCalledExactlyOnceWith('wss://home.beings.town/v1/me/kit-hosts/channel');
    expect(upgrade).toHaveBeenCalledWith(expect.objectContaining({ authorization: 'Bearer fixture-home-oauth' }));
    expect(upgrade.mock.calls[0][0].origin).toBeUndefined();
    expect(calls[0].hello).toMatchObject({
      protocol: 'kit-home-host-v1', owner_id: 'owner', profile_id: 'profile',
      heart_slug: 'test-being', target_id: 'target', generation: 3,
    });
    expect(calls.some(call => call.type === 'pong')).toBe(true);
    const sent = calls.filter(call => call.type === 'call');
    expect(sent.map(call => call.call)).toEqual([
      { entry: 'alias', call: { name: 'web_search', arguments: { query: 'Rust' } } },
      { entry: 'alias', call: { name: 'web_read', arguments: { urls: ['https://example.org'] } } },
    ]);
    expect(sent[0].rpc_id).not.toBe(sent[1].rpc_id);
  });

  it('rejects a different Being before registering a device', async () => {
    const { web, client } = await fixture({ wrongBinding: true });
    await expect(web.execute('home-web-tools', '{}', new AbortController().signal)).rejects.toThrow('关联当前 Being');
    expect(client.request).toHaveBeenCalledTimes(2);
    expect(transport.connects).not.toHaveBeenCalled();
  });

  it('does not replay a paid call after losing the connection', async () => {
    const { web } = await fixture({ disconnectOnCall: true });
    await expect(web.execute('web_search', '{"query":"Rust"}', new AbortController().signal)).rejects.toThrow('结果未知');
    expect(calls.filter(call => call.type === 'call')).toHaveLength(1);
    expect(transport.connects).toHaveBeenCalledTimes(1);
  });
});
