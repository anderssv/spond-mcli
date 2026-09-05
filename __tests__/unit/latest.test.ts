import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondCore } from '../../src/spond-core.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import type { SpondChat, SpondChatMessage, SpondEvent, SpondGroup, SpondPost } from '../../src/domain-types.js';
import { SpondEventMother } from '../helpers/object-mothers.js';

function makeGroup(id: string, name: string): SpondGroup {
  return { id, name, createdTime: '2020-01-01T00:00:00Z', members: [] };
}

function makeEvent(id: string, heading: string, inviteTime: string | null): SpondEvent {
  return { ...SpondEventMother.createOpenRegistrationEvent(), id, heading, inviteTime };
}

function makePost(id: string, title: string, timestamp: string): SpondPost {
  return {
    id,
    type: 'PLAIN',
    groupId: 'group1',
    title,
    body: 'body',
    ownerId: 'owner-1',
    timestamp,
    visibility: 'ALL',
    unread: false,
    commentsDisabled: false,
    muted: false,
    selectMemberPoll: false
  };
}

function makeChatMessage(chatId: string, msgNum: number, text: string, timestamp: string): SpondChatMessage {
  return { chatId, msgNum, user: 'user1', text, type: 'TEXT', timestamp };
}

function makeChat(id: string, lastMessage: SpondChatMessage): SpondChat {
  return {
    id,
    type: 'GROUP',
    groupId: 'group1',
    participants: ['user1', 'user2'],
    newestTimestamp: lastMessage.timestamp,
    unread: false,
    muted: false,
    message: lastMessage
  };
}

function buildClient(): SpondClientFake {
  const client = new SpondClientFake();
  client.addGroup(makeGroup('group1', 'U12 Boys'));
  return client;
}

describe('SpondCore.getLatest', () => {
  test('merges events, posts, and chat last-messages newest first, tagged with kind', async () => {
    const client = buildClient();
    client.addEvent(makeEvent('e1', 'Match', '2026-09-03T12:00:00Z'));
    client.addPost(makePost('p1', 'Dugnad', '2026-09-04T12:00:00Z'));
    client.addChat(makeChat('c1', makeChatMessage('c1', 1, 'Kampen går', '2026-09-05T12:00:00Z')));
    const core = new SpondCore(client);

    const result = await core.getLatest();

    expect(result.map(r => r.kind)).toEqual(['chat', 'post', 'event']);
  });

  test('events enter the timeline at inviteTime, not startTime', async () => {
    const client = buildClient();
    // Mother events start in the future; only the old invite should place it.
    client.addEvent(makeEvent('e1', 'Future training', '2026-09-02T12:00:00Z'));
    client.addPost(makePost('p1', 'Newer post', '2026-09-04T12:00:00Z'));
    const core = new SpondCore(client);

    const result = await core.getLatest();

    expect(result.map(r => r.id)).toEqual(['p1', 'e1']);
  });

  test('excludes events whose invite has not been sent yet', async () => {
    const client = buildClient();
    const futureInvite = new Date(Date.now() + 86400000).toISOString();
    client.addEvent(makeEvent('e1', 'Scheduled invite', futureInvite));
    client.addPost(makePost('p1', 'Post', '2026-09-04T12:00:00Z'));
    const core = new SpondCore(client);

    const result = await core.getLatest();

    expect(result.map(r => r.id)).toEqual(['p1']);
  });

  test('falls back to startTime for events without an inviteTime', async () => {
    const client = buildClient();
    const pastStart = new Date(Date.now() - 3600000).toISOString();
    client.addEvent({ ...makeEvent('e1', 'No invite', null), startTimestamp: pastStart });
    const core = new SpondCore(client);

    const result = await core.getLatest();

    expect(result.map(r => r.id)).toEqual(['e1']);
  });

  test('respects maxResults across sources', async () => {
    const client = buildClient();
    client.addPost(makePost('p1', 'One', '2026-09-04T12:00:00Z'));
    client.addPost(makePost('p2', 'Two', '2026-09-03T12:00:00Z'));
    client.addPost(makePost('p3', 'Three', '2026-09-02T12:00:00Z'));
    const core = new SpondCore(client);

    const result = await core.getLatest(2);

    expect(result).toHaveLength(2);
    expect(result.map(r => r.id)).toEqual(['p1', 'p2']);
  });

  test('collapsed mode (default) shows one entry per chat and fetches no chat histories', async () => {
    const client = buildClient();
    client.addChat(makeChat('c1', makeChatMessage('c1', 3, 'Third', '2026-09-05T12:00:00Z')));
    client.setChatMessages('c1', [
      makeChatMessage('c1', 3, 'Third', '2026-09-05T12:00:00Z'),
      makeChatMessage('c1', 2, 'Second', '2026-09-05T11:00:00Z'),
      makeChatMessage('c1', 1, 'First', '2026-09-05T10:00:00Z')
    ]);
    const spy = jest.spyOn(client, 'getChatMessages');
    const core = new SpondCore(client);

    const result = await core.getLatest();

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: 'chat', chatId: 'c1', text: 'Third', groupName: 'U12 Boys' });
    expect(spy).not.toHaveBeenCalled();
  });

  test('full mode expands recent chats into individual messages', async () => {
    const client = buildClient();
    client.addChat(makeChat('c1', makeChatMessage('c1', 3, 'Third', '2026-09-05T12:00:00Z')));
    client.setChatMessages('c1', [
      makeChatMessage('c1', 3, 'Third', '2026-09-05T12:00:00Z'),
      makeChatMessage('c1', 2, 'Second', '2026-09-05T11:00:00Z'),
      makeChatMessage('c1', 1, 'First', '2026-09-05T10:00:00Z')
    ]);
    const core = new SpondCore(client);

    const result = await core.getLatest(50, { collapseChats: false });

    expect(result.filter(r => r.kind === 'chat-message')).toHaveLength(3);
    expect(result.map(r => r.text)).toEqual(['Third', 'Second', 'First']);
  });

  test('full mode skips chats whose last message is older than the cutoff', async () => {
    const client = buildClient();
    // Two posts fill the top-2 window; the chat's last message is older than both.
    client.addPost(makePost('p1', 'Newest', '2026-09-05T12:00:00Z'));
    client.addPost(makePost('p2', 'Cutoff', '2026-09-04T12:00:00Z'));
    client.addChat(makeChat('c1', makeChatMessage('c1', 1, 'Old news', '2026-09-01T12:00:00Z')));
    client.setChatMessages('c1', [makeChatMessage('c1', 1, 'Old news', '2026-09-01T12:00:00Z')]);
    const spy = jest.spyOn(client, 'getChatMessages');
    const core = new SpondCore(client);

    const result = await core.getLatest(2, { collapseChats: false });

    expect(spy).not.toHaveBeenCalled();
    expect(result.map(r => r.id)).toEqual(['p1', 'p2']);
  });

  test('full mode only keeps chat messages within the cutoff window', async () => {
    const client = buildClient();
    client.addPost(makePost('p1', 'Cutoff', '2026-09-05T11:30:00Z'));
    client.addChat(makeChat('c1', makeChatMessage('c1', 2, 'Recent', '2026-09-05T12:00:00Z')));
    client.setChatMessages('c1', [
      makeChatMessage('c1', 2, 'Recent', '2026-09-05T12:00:00Z'),
      makeChatMessage('c1', 1, 'Ancient', '2026-09-01T10:00:00Z')
    ]);
    const core = new SpondCore(client);

    const result = await core.getLatest(2, { collapseChats: false });

    expect(result.map(r => r.text ?? r.id)).toEqual(['Recent', 'p1']);
  });
});
