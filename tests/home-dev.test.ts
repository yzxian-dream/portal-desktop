import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('original dev Home environment', () => {
  it('opens the prefixed dev authorization endpoint', async () => {
    vi.stubEnv('PORTAL_DESKTOP_HOME_URL', 'https://dev.beings.town/being-home');
    vi.resetModules();
    const { HomeClient } = await import('../desktop/main/home/client');
    const { HOME_BASE_URL, HOME_CALLBACK, HOME_CLIENT, HOME_REQUIRED_SCOPE } = await import('../desktop/main/home/protocol');
    const directory = await mkdtemp(path.join(os.tmpdir(), 'home-dev-login-')); directories.push(directory);
    const storage = {isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString()};
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      client_id: HOME_CLIENT, redirect_uris: [HOME_CALLBACK], audience: 'urn:being:home',
      scope: HOME_REQUIRED_SCOPE, authorization_endpoint: HOME_BASE_URL + '/oidc/oauth2/auth',
    }), {headers: {'Content-Type': 'application/json'}}));
    const openExternal = vi.fn(async (value: string) => {
      const url = new URL(value);
      expect(url.origin + url.pathname).toBe(HOME_BASE_URL + '/oidc/oauth2/auth');
      expect(url.searchParams.get('redirect_uri')).toBe(HOME_CALLBACK);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      client.cancelLogin();
    });
    const client = new HomeClient(directory, storage, openExternal, fetcher);
    await expect(client.login(() => {})).rejects.toThrow('登录已取消');
    expect(openExternal).toHaveBeenCalledOnce();
    expect(client.authenticating).toBe(false);
  });

  it('prefixes API and viewer paths without accepting a different environment', async () => {
    vi.stubEnv('PORTAL_DESKTOP_HOME_URL', 'https://dev.beings.town/being-home/');
    vi.resetModules();
    const { HOME_BASE_URL, HOME_ORIGIN, homeURL, ticketURL, viewerNavigation } = await import('../desktop/main/home/protocol');
    expect(HOME_BASE_URL).toBe('https://dev.beings.town/being-home');
    expect(HOME_ORIGIN).toBe('https://dev.beings.town');
    expect(homeURL('/v1/me/kit-catalog').href).toBe(HOME_BASE_URL + '/v1/me/kit-catalog');
    expect(homeURL('assets/icon.svg').href).toBe(HOME_BASE_URL + '/assets/icon.svg');
    expect(homeURL('/being-home/v1/me').href).toBe(HOME_BASE_URL + '/v1/me');
    for (const target of ['https://home.beings.town/v1/me', 'https://dev.beings.town/being-home-agent-sandbox/v1/me', '//dev.beings.town/oidc/', 'https://dev.beings.town/being-home/v1/me#fragment']) {
      expect(() => homeURL(target)).toThrow();
    }
    const ticket = {ticket: 'fixture', expires_at: new Date(Date.now() + 60_000).toISOString(), connect_url: HOME_BASE_URL + '/desktop/connect?ticket=fixture'};
    expect(ticketURL(ticket)).toBe(ticket.connect_url);
    expect(viewerNavigation(HOME_BASE_URL + '/desktop/fixture/', 'fixture')).toBe(true);
    expect(viewerNavigation('https://dev.beings.town/desktop/fixture/', 'fixture')).toBe(false);
  });

  it('does not load or send production credentials to dev', async () => {
    vi.stubEnv('PORTAL_DESKTOP_HOME_URL', 'https://dev.beings.town/being-home');
    vi.resetModules();
    const { HomeClient } = await import('../desktop/main/home/client');
    const directory = await mkdtemp(path.join(os.tmpdir(), 'home-dev-')); directories.push(directory);
    await mkdir(directory, {recursive: true});
    const storage = {isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString()};
    const fetcher = vi.fn();
    const saved = {version: 1, tokens: {access: 'fixture-access', refresh: 'fixture-refresh', subject: 'fixture', expires: Date.now() + 60_000}};
    for (const environment of [undefined, 'https://home.beings.town', 'https://dev.beings.town/being-home-agent-sandbox']) {
      await writeFile(path.join(directory, 'home-session.json'), JSON.stringify({credential: Buffer.from(JSON.stringify({...saved, home_url: environment})).toString('base64')}));
      const client = new HomeClient(directory, storage, async () => {}, fetcher);
      await client.load();
      expect(client.authenticated).toBe(false);
    }
    await writeFile(path.join(directory, 'home-session.json'), JSON.stringify({credential: Buffer.from(JSON.stringify({...saved, home_url: 'https://dev.beings.town/being-home'})).toString('base64')}));
    const client = new HomeClient(directory, storage, async () => {}, fetcher);
    await client.load();
    expect(client.authenticated).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps production as default', async () => {
    vi.stubEnv('PORTAL_DESKTOP_HOME_URL', '');
    vi.resetModules();
    const { HOME_BASE_URL, homeURL } = await import('../desktop/main/home/protocol');
    expect(HOME_BASE_URL).toBe('https://home.beings.town');
    expect(homeURL('/v1/me').href).toBe('https://home.beings.town/v1/me');
  });

  it('rejects untrusted environment overrides', async () => {
    vi.stubEnv('PORTAL_DESKTOP_HOME_URL', 'http://dev.beings.town/being-home');
    vi.resetModules();
    await expect(import('../desktop/main/home/protocol')).rejects.toThrow('不支持');
  });
});
