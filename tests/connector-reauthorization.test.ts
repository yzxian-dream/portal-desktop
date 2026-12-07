import { describe, expect, it } from 'vitest';
import { connectorReauthorizationActivity } from '../desktop/renderer/chat/models/connector-connection';
import type { ActivityEntry } from '../desktop/renderer/chat/models/chat';

const releaseId = '12345678-1234-4234-8234-123456789abc';
const connectionId = 'abcdef12-abcd-4bcd-8bcd-abcdef123456';
const bytes = (id: string) => Buffer.from(id.replace(/-/g, ''), 'hex');

function reference(environment: number, expiresAt = Math.floor(Date.now() / 1000) + 60) {
  const timestamp = Buffer.alloc(4);
  timestamp.writeUInt32BE(expiresAt);
  const value = Buffer.concat([Buffer.of(environment), bytes(releaseId), bytes(connectionId), timestamp]);
  return JSON.stringify({ _reauthorization_v1: value.toString('base64url'), outcome: 'result_unknown' });
}

const act = (result: string): ActivityEntry => ({
  id: 'act',
  type: 'tool',
  name: 'act',
  done: true,
  error: true,
  inputDetail: JSON.stringify({ place: 'being-home', body: 'kit_call_tool name="feishu.create_calendar_event"' }),
  resultDetail: `[being-home] [act ✓ 1step completed] ${result}`.slice(0, 120),
});

describe('chat Feishu reauthorization', () => {
  it('preserves the bound release and original connection in the clipped tool receipt', () => {
    expect(connectorReauthorizationActivity(act(reference(0)))).toEqual({ releaseId, connectionId });
  });

  it('rejects other environments, expired references, and non-Connector tools', () => {
    expect(connectorReauthorizationActivity(act(reference(1)))).toBeUndefined();
    expect(connectorReauthorizationActivity(act(reference(0, 1)))).toBeUndefined();
    expect(connectorReauthorizationActivity({ ...act(reference(0)), name: 'portal_exec' })).toBeUndefined();
    expect(connectorReauthorizationActivity(act('{"error":{"code":"feishu_app_scope_required"}}'))).toBeUndefined();
  });
});
