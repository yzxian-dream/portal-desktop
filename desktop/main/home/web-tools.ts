import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import type { Connection } from '../chat/connection';
import type { HomeClient } from './client';
import { HomeError, homeURL } from './protocol';
import type { HomeMe } from './service';

const tools = ['web_search', 'web_read'] as const;
type ToolName = typeof tools[number];
type WebTool = { name: string; description: string; inputSchema: object };
type LoomCredential = { token: string; expiresAt: number };
type NativeResult =
  | { result: 'catalog'; page: { tools: { name: string; description: string; inputSchema: object }[] } }
  | { result: 'tool_result'; value: unknown }
  | { result: 'rejected'; code: string };
type Pending = Map<string, { resolve: (result: NativeResult) => void; reject: (error: Error) => void }>;

export class HomeWebTools {
  private readonly incarnation = randomUUID();
  private device?: Promise<string>;
  private active?: { key: string; signal: AbortController; ready: Promise<WebSocket>; pending: Pending };
  private loom?: { key: string; controller: AbortController; credential?: LoomCredential; flight?: Promise<LoomCredential> };

  constructor(private readonly client: HomeClient, private readonly directory: string,
    private readonly connection: () => Connection | null) {}

  close() {
    this.active?.signal.abort();
    this.active = undefined;
    this.loom?.controller.abort();
    this.loom = undefined;
  }

  private async deviceId() {
    const file = path.join(this.directory, 'home-web-tools-device');
    try { await writeFile(file, randomUUID(), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const id = await readFile(file, 'utf8');
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Home 网页工具设备标识无效。');
    return id;
  }

  private async connect(connection: Connection, signal: AbortSignal, pending: Pending): Promise<WebSocket> {
    signal.throwIfAborted();
    const me = await this.client.request<HomeMe>('/v1/me');
    signal.throwIfAborted();
    const binding = await this.client.request<{ configured: boolean; conflicted?: boolean; origin?: string; heart_being_id?: string }>('/v1/me/heart');
    const origin = new URL(connection.endpoint).origin;
    if (!me.being || !binding.configured || binding.conflicted ||
        binding.origin !== origin || binding.heart_being_id !== connection.being) {
      throw new Error('请在桌面端关联当前 Being 的 Home 账号。');
    }
    const operatingSystem = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform as string];
    const architecture = { x64: 'x86_64', arm64: 'aarch64' }[process.arch as string];
    if (!operatingSystem || !architecture) throw new Error('当前平台不支持 Home 网页工具。');
    this.device ??= this.deviceId();
    const device = await this.device;
    signal.throwIfAborted();
    const receipt = await this.client.request<{ target_id: string; generation: number }>('/v1/me/kit-hosts/registrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: randomUUID(), device_id: device, incarnation_id: this.incarnation,
        capabilities: {
          runtime: 'local', executor: 'native_program', operating_system: operatingSystem, architecture,
          preserve_tool_errors: true, features: [], trusts: ['user_computer'],
          account_channels: [], transports: [], protocol_versions: [], result_types: ['text'], external: {},
        },
      }),
    });
    signal.throwIfAborted();
    const heartId = 'heart_' + createHash('sha256').update(JSON.stringify({
      being_id: connection.being, domain: 'home-kit-heart-v1', origin,
    })).digest('hex');
    const hello = {
      protocol: 'kit-home-host-v1', owner_id: me.user.id, profile_id: me.being.id,
      heart_origin: origin, heart_slug: connection.being, heart_id: heartId,
      target_id: receipt.target_id, generation: receipt.generation, incarnation_id: this.incarnation,
    };
    return this.client.withNativeAuthorization(async token => {
      signal.throwIfAborted();
      const url = homeURL('/v1/me/kit-hosts/channel');
      url.protocol = 'wss:';
      const socket = new WebSocket(url, {
        headers: { Authorization: `Bearer ${token}` },
        handshakeTimeout: 6000, maxPayload: 16 * 1024 * 1024 + 256 * 1024,
        perMessageDeflate: false,
      });
      return new Promise<WebSocket>((resolve, reject) => {
        let ready = false;
        const timeout = setTimeout(() => socket.terminate(), 8500);
        const abort = () => socket.terminate();
        signal.addEventListener('abort', abort, { once: true });
        socket.on('error', () => socket.terminate());
        socket.once('unexpected-response', (_request, response) => {
          reject(new HomeError(response.statusCode ?? 502, 'kit_host_channel_unavailable'));
          response.destroy();
          socket.terminate();
        });
        socket.once('close', () => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          reject(new Error('Home 网页工具通道未就绪。'));
          for (const call of pending.values()) call.reject(new Error('Home 工具连接中断，已发出的调用结果未知。'));
          pending.clear();
        });
        socket.once('open', () => socket.send(JSON.stringify({ type: 'hello', hello })));
        socket.on('message', raw => {
          try {
            const frame = JSON.parse(raw.toString());
            if (!ready && frame.type === 'welcome') {
              const ctx = frame.context;
              if (ctx.owner_id !== hello.owner_id || ctx.profile_id !== hello.profile_id ||
                  ctx.heart_id !== hello.heart_id || ctx.target_id !== hello.target_id ||
                  ctx.generation !== hello.generation) throw new Error('Home 通道身份不匹配。');
              ready = true;
              clearTimeout(timeout);
              resolve(socket);
            } else if (ready && frame.type === 'ping') {
              socket.send(JSON.stringify({ type: 'pong', nonce: frame.nonce }));
            } else if (ready && frame.type === 'native_result') {
              pending.get(frame.request_id)?.resolve(frame.result);
            } else {
              // This target advertises no component execution capability.
              socket.terminate();
            }
          } catch { socket.terminate(); }
        });
      });
    });
  }

  private async exchangeLoom(connection: Connection, signal: AbortSignal): Promise<LoomCredential> {
    const issuedAt = Date.now();
    const response = await this.client.raw<{ token: string; expires_in: number }>('/v1/subagent/web-tools/exchange', {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ heart_origin: new URL(connection.endpoint).origin, being_id: connection.being }),
    });
    if (typeof response.token !== 'string' || !response.token || response.expires_in !== 600) {
      throw new Error('Home 返回的网页工具凭证无效。');
    }
    return { token: response.token, expiresAt: issuedAt + response.expires_in * 1000 };
  }

  private async executeLoom(verb: 'home-web-tools' | ToolName, args: object, connection: Connection, signal: AbortSignal): Promise<string> {
    const key = JSON.stringify([this.client.sessionVersion, connection.endpoint, connection.being,
      createHash('sha256').update(connection.token).digest('hex')]);
    if (this.loom?.key !== key) {
      this.close();
      this.loom = { key, controller: new AbortController() };
    }
    const active = this.loom;
    const requestSignal = AbortSignal.any([signal, active.controller.signal]);
    const current = () => {
      requestSignal.throwIfAborted();
      const now = this.connection();
      if (this.loom !== active || this.client.authenticated || now?.endpoint !== connection.endpoint ||
          now.being !== connection.being || now.token !== connection.token) {
        throw new Error('Home 账号或 Being 已切换。');
      }
    };
    if (!active.credential || active.credential.expiresAt <= Date.now() + 5000) {
      active.flight ??= this.exchangeLoom(connection, active.controller.signal)
        .then(credential => { active.credential = credential; return credential; })
        .finally(() => { active.flight = undefined; });
      await active.flight;
    }
    current();
    const credential = active.credential!;
    const headers = { Authorization: `Bearer ${credential.token}`, 'Content-Type': 'application/json' };
    try {
      if (verb === 'home-web-tools') {
        const result = await this.client.raw<WebTool[]>('/v1/subagent/web-tools/catalog', { headers, signal: requestSignal });
        current();
        return JSON.stringify(result.filter(tool => tools.includes(tool.name as ToolName)));
      }
      const result = await this.client.raw<unknown>('/v1/subagent/web-tools/call', {
        method: 'POST', headers, signal: requestSignal,
        body: JSON.stringify({ request_id: randomUUID(), name: verb, arguments: args }),
      }, undefined, 32_000);
      current();
      return JSON.stringify(result);
    } catch (error) {
      if (error instanceof HomeError && (error.status === 401 || error.status === 403)
          && active.credential === credential) active.credential = undefined;
      if (verb !== 'home-web-tools' && error instanceof HomeError && error.status === 0) {
        throw new Error('Home 网页工具连接中断，已发出的调用结果未知。');
      }
      throw error;
    }
  }

  async execute(verb: 'home-web-tools' | ToolName, args: string, signal: AbortSignal): Promise<string> {
    const connection = this.connection();
    if (!connection) throw new Error('请先连接 Being。');
    signal.throwIfAborted();
    const parsed: unknown = JSON.parse(args);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('无效的网页工具参数。');
    if (!this.client.authenticated) return this.executeLoom(verb, parsed, connection, signal);
    if (this.loom) this.close();
    const session = this.client.sessionVersion;
    const key = JSON.stringify([session, connection.endpoint]);
    const current = () => {
      signal.throwIfAborted();
      if (this.client.sessionVersion !== session || this.connection()?.endpoint !== connection.endpoint)
        throw new Error('Home 账号或 Being 已切换。');
    };
    current();
    if (this.active?.key !== key) {
      this.close();
      const controller = new AbortController();
      const pending: Pending = new Map();
      const ready = this.connect(connection, controller.signal, pending);
      const active = { key, signal: controller, ready, pending };
      this.active = active;
      void ready.then(socket => {
        socket.once('close', () => { if (this.active === active) this.active = undefined; });
      }, () => { if (this.active === active) this.active = undefined; });
    }
    const active = this.active;
    const socket = await active.ready;
    current();
    if (active !== this.active) throw new Error('Home 网页工具通道已切换。');
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Home 网页工具通道未就绪。');
    const pending = active.pending;
    if (pending.size >= 4) throw new Error('Home 网页工具繁忙。');
    const requestId = randomUUID();
    const envelope = { request_id: requestId, session_id: 'portal-subagent-web' };
    const frame = verb === 'home-web-tools'
      ? { type: 'catalog', ...envelope }
      : { type: 'call', ...envelope, rpc_id: requestId, call: { entry: 'alias', call: { name: verb, arguments: parsed } } };
    const result = await new Promise<NativeResult>((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener('abort', abort);
        reject(new Error('Home 网页工具调用已取消，已发出的调用不会自动重试。'));
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error('Home 网页工具调用超时，结果未知。'));
        // Release the remote slot via channel teardown if no result ever arrives.
        socket.terminate();
      }, 32_000);
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      };
      pending.set(requestId, {
        resolve: value => { finish(); pending.delete(requestId); resolve(value); },
        reject: error => { finish(); pending.delete(requestId); reject(error); },
      });
      signal.addEventListener('abort', abort, { once: true });
      socket.send(JSON.stringify(frame), error => { if (error) pending.get(requestId)?.reject(error); });
    });
    current();
    if (result.result === 'rejected') throw new Error(result.code);
    if (verb === 'home-web-tools' && result.result === 'catalog') {
      return JSON.stringify(result.page.tools.filter(tool => tools.includes(tool.name as ToolName)));
    }
    if (verb !== 'home-web-tools' && result.result === 'tool_result') return JSON.stringify(result.value);
    throw new Error('Home 返回了无效的网页工具结果。');
  }
}
