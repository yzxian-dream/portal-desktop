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

export function connectableApp(detail: HomeAppDetail, requestedRelease: string) {
  if (detail.kind !== 'cloud_connector' || detail.app.release_id !== requestedRelease ||
    detail.app.availability !== 'listed' || !detail.app.requires_accounts ||
    !detail.app.runtimes.includes('shared') || detail.app.installation_ids.length ||
    detail.connector.accounts.some(account => account.installation_ids.length) ||
    !detail.connector.methods.length) return;
  return detail.app;
}
