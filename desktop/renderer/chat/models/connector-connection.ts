import { marked } from 'marked';
import { HOME_DEV, HOME_ORIGIN, HOME_PATH_PREFIX, type HomeAppDetail } from '../../../shared/home';
import type { ActivityEntry } from './chat';

const release = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const releaseId = new RegExp(`^${release}$`, 'i');
const reference = new RegExp(`^\\{\\s*"_connection_v1"\\s*:\\s*"(being-home(?:-dev)?)/(${release})"\\s*[,}]`, 'i');
const currentPlace = HOME_DEV ? 'being-home-dev' : 'being-home';
const linkPrefix = '#kit-connector/';

export function validConnectorRelease(value: unknown): value is string {
  return typeof value === 'string' && releaseId.test(value);
}

export function connectorConnectionLink(text: string): string | undefined {
  if (!text.includes(HOME_ORIGIN) || !text.includes(linkPrefix)) return;
  const candidates = new Set<string>();
  marked.walkTokens(marked.lexer(text), token => {
    const href = token.type === 'link' ? token.href : token.type === 'codespan' ? token.text.trim() : '';
    if (!href.startsWith(HOME_ORIGIN + '/') || /[\s<>"'`]/.test(href)) return;
    const url = new URL(href);
    if (url.origin !== HOME_ORIGIN || url.pathname.replace(/\/$/, '') !== HOME_PATH_PREFIX ||
      url.search || !url.hash.startsWith(linkPrefix)) return;
    const id = url.hash.slice(linkPrefix.length);
    if (validConnectorRelease(id)) candidates.add(id.toLowerCase());
  });
  if (candidates.size === 1) return candidates.values().next().value;
}

export function connectorConnectionActivity(entry: ActivityEntry): string | undefined {
  if (entry.type !== 'tool' || !entry.done || entry.error) return;
  if (entry.name !== 'kit_market_search' && entry.name !== 'act') return;
  let input: { place?: string; body?: string };
  try { input = JSON.parse(entry.inputDetail || '{}') || {}; }
  catch { return; }
  const result = (entry.resultDetail || entry.result || '').trimStart();
  const envelope = /^\[(being-home(?:-dev)?)\]\s+/.exec(result);
  if ((input.place && input.place !== currentPlace) || (envelope && envelope[1] !== currentPlace)) return;
  let body = result.slice(envelope?.[0].length || 0);
  if (entry.name === 'act') {
    const completed = /^\[act ✓ 1step completed\]\s+/.exec(body);
    if (!envelope || !completed || input.place !== currentPlace || typeof input.body !== 'string' ||
      !/^kit_market_search(?:\s|$)/.test(input.body.trim())) return;
    body = body.slice(completed[0].length);
  }
  const match = reference.exec(body);
  if (match?.[1] === currentPlace) return match[2].toLowerCase();
}

export function connectorReauthorizationActivity(entry: ActivityEntry) {
  if (entry.type !== 'tool' || !entry.done) return;
  const result = (entry.resultDetail || entry.result || '').trimStart();
  const envelope = /^\[(being-home(?:-dev)?)\]\s+/.exec(result);
  if (envelope && envelope[1] !== currentPlace) return;
  let input: { place?: string; body?: string };
  try { input = JSON.parse(entry.inputDetail || '{}') || {}; }
  catch { return; }
  if (input.place && input.place !== currentPlace) return;
  let body = result.slice(envelope?.[0].length || 0);
  if (entry.name === 'act') {
    const status = /^\[act [^\]\r\n]+\]\s+/.exec(body);
    if (!envelope || !status || input.place !== currentPlace ||
      typeof input.body !== 'string' || !/^kit_call_tool(?:\s|$)/.test(input.body.trim())) return;
    body = body.slice(status[0].length);
  } else if (entry.name !== 'kit_call_tool') return;
  const reference = /^\{\s*"_reauthorization_v1"\s*:\s*"([A-Za-z0-9_-]{50})"/.exec(body)?.[1];
  if (!reference) return;
  const packed = atob(reference.replace(/-/g, '+').replace(/_/g, '/'));
  if (packed.charCodeAt(0) !== (HOME_DEV ? 1 : 0)) return;
  const expiry = new DataView(Uint8Array.from(packed, ch => ch.charCodeAt(0)).buffer).getUint32(33);
  if (expiry * 1000 <= Date.now()) return;
  const uuidAt = (offset: number) => {
    const hex = Array.from(packed.slice(offset, offset + 16), ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  };
  return { releaseId: uuidAt(1), connectionId: uuidAt(17) };
}

export function reauthorizableApp(detail: HomeAppDetail, requestedRelease: string, connectionId: string) {
  if (detail.kind !== 'cloud_connector' || detail.app.release_id !== requestedRelease ||
    detail.app.availability !== 'listed' || !detail.app.account_providers.includes('feishu') ||
    !detail.connector.methods.some(method => method.method === 'oauth2')) return;
  const account = detail.connector.accounts.find(item => item.id === connectionId);
  if (!account || account.auth_type !== 'oauth2' || !account.installation_ids.length ||
    !['active', 'reauth_required'].includes(account.status)) return;
  return detail.app;
}

export function connectableApp(detail: HomeAppDetail, requestedRelease: string) {
  if (detail.kind !== 'cloud_connector' || detail.app.release_id !== requestedRelease ||
    detail.app.availability !== 'listed' || !detail.app.requires_accounts ||
    !detail.app.runtimes.includes('shared') || detail.app.installation_ids.length ||
    detail.connector.accounts.some(account => account.installation_ids.length) ||
    !detail.connector.methods.length) return;
  return detail.app;
}
