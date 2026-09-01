import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondClient } from '../../src/spond-client.js';

function stubFetch(responses: Record<string, unknown>) {
  const calls: { url: string; options: any }[] = [];
  const fn = (async (url: string, options: any) => {
    calls.push({ url, options });
    for (const [pattern, body] of Object.entries(responses)) {
      if (url.includes(pattern)) {
        return { ok: true, status: 200, text: async () => '', json: async () => body };
      }
    }
    throw new Error(`Unexpected URL in test: ${url}`);
  }) as unknown as typeof import('node-fetch').default;
  return { calls, fn };
}

describe('SpondClient.getChats', () => {
  test('bootstraps a chat session then fetches chats with the Auth header', async () => {
    const { calls, fn } = stubFetch({
      '/core/v1/chat': { url: 'https://api.spond.com/chat/v1', auth: 'chat-session-auth' },
      '/chats?max=': [{ id: 'chat1', type: 'GROUP', participants: [], newestTimestamp: 't', unread: true, muted: false, message: { chatId: 'chat1', msgNum: 1, user: 'u1', type: 'TEXT', timestamp: 't' } }]
    });
    const client = new SpondClient('test-token', fn);

    const result = await client.getChats(20);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('chat1');
    const chatsCall = calls.find(c => c.url.includes('/chats?max='));
    expect(chatsCall!.url).toBe('https://api.spond.com/chat/v1/chats?max=20');
    expect(chatsCall!.options.headers['Auth']).toBe('chat-session-auth');
  });

  test('reuses the cached session on a second call', async () => {
    const { calls, fn } = stubFetch({
      '/core/v1/chat': { url: 'https://api.spond.com/chat/v1', auth: 'chat-session-auth' },
      '/chats?max=': []
    });
    const client = new SpondClient('test-token', fn);

    await client.getChats(20);
    await client.getChats(20);

    const sessionCalls = calls.filter(c => c.url.includes('/core/v1/chat'));
    expect(sessionCalls).toHaveLength(1);
  });

  test('throws a clear error when the session bootstrap fails', async () => {
    const fn = (async () => ({ ok: false, status: 401, text: async () => 'unauthorized' })) as unknown as typeof import('node-fetch').default;
    const client = new SpondClient('test-token', fn);

    await expect(client.getChats(20)).rejects.toThrow(/Failed to fetch Spond chats/);
  });

  test('throws a clear error when the chats fetch itself fails', async () => {
    const fn = (async (url: string) => {
      if (url.includes('/core/v1/chat')) {
        return { ok: true, status: 200, text: async () => '', json: async () => ({ url: 'https://api.spond.com/chat/v1', auth: 'a' }) };
      }
      return { ok: false, status: 500, text: async () => 'server error' };
    }) as unknown as typeof import('node-fetch').default;
    const client = new SpondClient('test-token', fn);

    await expect(client.getChats(20)).rejects.toThrow(/Failed to fetch Spond chats/);
  });
});

describe('SpondClient.getChatMessages', () => {
  test('fetches messages for a chat with the Auth header', async () => {
    const { calls, fn } = stubFetch({
      '/core/v1/chat': { url: 'https://api.spond.com/chat/v1', auth: 'chat-session-auth' },
      '/messages?count=': [{ chatId: 'chat1', msgNum: 1, user: 'u1', text: 'hi', type: 'TEXT', timestamp: 't' }]
    });
    const client = new SpondClient('test-token', fn);

    const result = await client.getChatMessages('chat1', 10);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('hi');
    const msgCall = calls.find(c => c.url.includes('/messages?count='));
    expect(msgCall!.url).toBe('https://api.spond.com/chat/v1/chats/chat1/messages?count=10');
    expect(msgCall!.options.headers['Auth']).toBe('chat-session-auth');
  });
});
