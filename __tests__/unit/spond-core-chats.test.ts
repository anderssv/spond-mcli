import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondCore } from '../../src/spond-core.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import type { SpondChat, SpondGroup } from '../../src/domain-types.js';

function makeChat(overrides: Partial<SpondChat> = {}): SpondChat {
  return {
    id: 'chat1',
    type: 'GROUP',
    groupId: 'group1',
    participants: ['user1', 'user2'],
    newestTimestamp: '2026-01-01T00:00:00Z',
    unread: true,
    muted: false,
    message: {
      chatId: 'chat1',
      msgNum: 5,
      user: 'user1',
      text: 'Hello there',
      type: 'TEXT',
      timestamp: '2026-01-01T00:00:00Z'
    },
    ...overrides
  };
}

function makeGroup(id: string, name: string): SpondGroup {
  return { id, name, createdTime: '2020-01-01T00:00:00Z', members: [] };
}

describe('SpondCore.getChats', () => {
  test('resolves groupName for GROUP-type chats via the groups lookup', async () => {
    const client = new SpondClientFake();
    client.addGroup(makeGroup('group1', 'U12 Boys'));
    client.addChat(makeChat({ groupId: 'group1' }));
    const core = new SpondCore(client);

    const result = await core.getChats();

    expect(result[0].groupName).toBe('U12 Boys');
  });

  test('leaves groupName undefined for non-GROUP (DM) chats', async () => {
    const client = new SpondClientFake();
    client.addChat(makeChat({ type: 'DM', groupId: undefined }));
    const core = new SpondCore(client);

    const result = await core.getChats();

    expect(result[0].groupName).toBeUndefined();
  });

  test('surfaces the last message preview', async () => {
    const client = new SpondClientFake();
    client.addChat(makeChat({ message: { chatId: 'chat1', msgNum: 1, user: 'user1', text: 'Hi!', type: 'TEXT', timestamp: '2026-01-01T00:00:00Z' } }));
    const core = new SpondCore(client);

    const result = await core.getChats();

    expect(result[0].lastMessage).toEqual({ from: 'user1', text: 'Hi!', type: 'TEXT', timestamp: '2026-01-01T00:00:00Z' });
  });
});

describe('SpondCore.getChatMessages', () => {
  test('passes chatId and maxResults through to the client', async () => {
    const client = new SpondClientFake();
    client.setChatMessages('chat1', [
      { chatId: 'chat1', msgNum: 1, user: 'user1', text: 'a', type: 'TEXT', timestamp: 't1' },
      { chatId: 'chat1', msgNum: 2, user: 'user2', text: 'b', type: 'TEXT', timestamp: 't2' }
    ]);
    const core = new SpondCore(client);

    const result = await core.getChatMessages('chat1', 1);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('a');
  });
});
