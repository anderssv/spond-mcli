import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondClient } from '../../src/spond-client.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import { SpondCore, CoreError } from '../../src/spond-core.js';
import type { SpondChat, SpondGroup, SpondPost } from '../../src/domain-types.js';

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

function makePost(overrides: Partial<SpondPost> = {}): SpondPost {
  return {
    id: 'post1',
    type: 'PLAIN',
    groupId: 'group1',
    subGroupIds: [],
    title: 'Training moved',
    body: 'Body',
    ownerId: 'owner1',
    timestamp: '2026-12-01T10:00:00.000Z',
    media: [],
    reactions: {},
    attachments: [],
    visibility: 'ALL',
    unread: true,
    commentsDisabled: false,
    muted: false,
    selectMemberPoll: false,
    ...overrides
  } as SpondPost;
}

function makeChat(overrides: Partial<SpondChat> = {}): SpondChat {
  return {
    id: 'chat1',
    type: 'GROUP',
    groupId: 'group1',
    participants: ['user1', 'user2'],
    newestTimestamp: '2026-12-01T00:00:00Z',
    unread: true,
    muted: false,
    message: { chatId: 'chat1', msgNum: 7, user: 'user1', text: 'Hello', type: 'TEXT', timestamp: '2026-12-01T00:00:00Z' },
    ...overrides
  };
}

function makeGroup(id: string, name: string): SpondGroup {
  return { id, name, createdTime: '2020-01-01T00:00:00Z', members: [] };
}

function fakeWithGroups(): SpondClientFake {
  const client = new SpondClientFake();
  client.addGroup(makeGroup('group1', 'Football G2016'));
  client.addGroup(makeGroup('group2', 'School class 5C'));
  return client;
}

describe('SpondClient mark-read calls', () => {
  test('markPostsSeen POSTs the post ids as a JSON array to /core/v1/seen/posts', async () => {
    const { calls, fn } = stubFetch({ '/core/v1/seen/posts': {} });
    const client = new SpondClient('test-token', fn);

    await client.markPostsSeen(['A', 'B']);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.spond.com/core/v1/seen/posts');
    expect(calls[0].options.method).toBe('POST');
    expect(JSON.parse(calls[0].options.body)).toEqual(['A', 'B']);
  });

  test('markPostsSeen with no ids makes no request', async () => {
    const { calls, fn } = stubFetch({});
    const client = new SpondClient('test-token', fn);

    await client.markPostsSeen([]);

    expect(calls).toHaveLength(0);
  });

  test('markChatRead PUTs to <chat url>/chats/<id>/<msgNum>/read with the chat Auth header', async () => {
    const { calls, fn } = stubFetch({
      '/core/v1/chat': { url: 'https://api.spond.com/chat/v1', auth: 'chat-session-auth' },
      '/read': {}
    });
    const client = new SpondClient('test-token', fn);

    await client.markChatRead('chat1', 7);

    const readCall = calls.find(c => c.url.endsWith('/read'))!;
    expect(readCall.url).toBe('https://api.spond.com/chat/v1/chats/chat1/7/read');
    expect(readCall.options.method).toBe('PUT');
    expect(readCall.options.headers['Auth']).toBe('chat-session-auth');
  });

  test('a failed mark-read call surfaces a clear error', async () => {
    const fn = (async () => ({ ok: false, status: 500, text: async () => 'boom' })) as unknown as typeof import('node-fetch').default;
    const client = new SpondClient('test-token', fn);

    await expect(client.markPostsSeen(['A'])).rejects.toThrow(/Failed to mark posts as read/);
  });
});

describe('SpondCore.markRead (one item)', () => {
  test('marks an unread post as read and reports it', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'post1', title: 'Training moved' }));
    const core = new SpondCore(client);

    const result = await core.markRead('post1');

    expect(result).toEqual([{ kind: 'post', id: 'post1', title: 'Training moved', groupName: 'Football G2016' }]);
    expect((await client.getPostById('post1'))!.unread).toBe(false);
  });

  test('marks a chat as read up to its newest message', async () => {
    const client = fakeWithGroups();
    client.addChat(makeChat({ id: 'chat1' }));
    const core = new SpondCore(client);

    const result = await core.markRead('chat1');

    expect(result).toEqual([{ kind: 'chat', id: 'chat1', title: 'Hello', groupName: 'Football G2016' }]);
    expect(client.readChats).toEqual([{ chatId: 'chat1', msgNum: 7 }]);
    expect((await client.getChats())[0].unread).toBe(false);
  });

  test('an id that is neither a post nor a chat is an InvalidParams error', async () => {
    const core = new SpondCore(fakeWithGroups());

    await expect(core.markRead('nope')).rejects.toThrow(CoreError);
    await expect(core.markRead('nope')).rejects.toThrow(/No post or chat with id nope/);
  });
});

describe('SpondCore.markAllRead', () => {
  test('nothing unread → nothing marked', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ unread: false }));
    client.addChat(makeChat({ unread: false }));
    const core = new SpondCore(client);

    const result = await core.markAllRead();

    expect(result).toEqual([]);
    expect(client.seenPostIds).toEqual([]);
    expect(client.readChats).toEqual([]);
  });

  test('marks every unread post (plain, poll, payment) and chat, leaving read ones alone', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'plain', type: 'PLAIN' }));
    client.addPost(makePost({ id: 'poll', type: 'POLL' }));
    client.addPost(makePost({ id: 'pay', type: 'CLUB_PAYMENT' }));
    client.addPost(makePost({ id: 'old', unread: false }));
    client.addChat(makeChat({ id: 'chatA' }));
    client.addChat(makeChat({ id: 'club', type: 'CLUB_MESSAGE', groupId: undefined, message: { chatId: 'club', msgNum: 0, type: 'CLUB_MESSAGE', text: 'Survey', timestamp: 't' } as SpondChat['message'] }));
    client.addChat(makeChat({ id: 'chatRead', unread: false }));
    const core = new SpondCore(client);

    const result = await core.markAllRead();

    expect(result.map(r => r.id).sort()).toEqual(['chatA', 'club', 'pay', 'plain', 'poll']);
    expect([...client.seenPostIds].sort()).toEqual(['pay', 'plain', 'poll']);
    expect(client.readChats).toEqual([{ chatId: 'chatA', msgNum: 7 }, { chatId: 'club', msgNum: 0 }]);
  });

  test('includeGroups keeps only matching groups (chats without a group are left out)', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'football', groupId: 'group1' }));
    client.addPost(makePost({ id: 'school', groupId: 'group2' }));
    client.addChat(makeChat({ id: 'dm', type: 'DM', groupId: undefined }));
    const core = new SpondCore(client);

    const result = await core.markAllRead({ includeGroups: ['football'] });

    expect(result.map(r => r.id)).toEqual(['football']);
  });

  test('excludeGroups skips matching groups but keeps ungrouped chats', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'football', groupId: 'group1' }));
    client.addPost(makePost({ id: 'school', groupId: 'group2' }));
    client.addChat(makeChat({ id: 'dm', type: 'DM', groupId: undefined }));
    const core = new SpondCore(client);

    const result = await core.markAllRead({ excludeGroups: ['group2'] });

    expect(result.map(r => r.id).sort()).toEqual(['dm', 'football']);
  });

  test('dryRun lists what would be marked without marking anything', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'plain' }));
    client.addChat(makeChat({ id: 'chatA' }));
    const core = new SpondCore(client);

    const result = await core.markAllRead({ dryRun: true });

    expect(result.map(r => r.id).sort()).toEqual(['chatA', 'plain']);
    expect(client.seenPostIds).toEqual([]);
    expect(client.readChats).toEqual([]);
  });
});

describe('mark_read MCP tool', () => {
  test('marks one item by id', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'post1' }));
    const core = new SpondCore(client);

    const result = await core.processToolCall('mark_read', { id: 'post1' });

    expect(result.data).toEqual({
      count: 1,
      dryRun: false,
      items: [{ kind: 'post', id: 'post1', title: 'Training moved', groupName: 'Football G2016' }]
    });
  });

  test('all: true with excludeGroups marks the rest', async () => {
    const client = fakeWithGroups();
    client.addPost(makePost({ id: 'football', groupId: 'group1' }));
    client.addPost(makePost({ id: 'school', groupId: 'group2' }));
    const core = new SpondCore(client);

    const result = await core.processToolCall('mark_read', { all: true, excludeGroups: ['School'] });

    expect((result.data as { items: Array<{ id: string }> }).items.map((i: { id: string }) => i.id)).toEqual(['football']);
  });

  test('neither id nor all is an error', async () => {
    const core = new SpondCore(fakeWithGroups());

    await expect(core.processToolCall('mark_read', {})).rejects.toThrow(/id or all/);
  });
});
