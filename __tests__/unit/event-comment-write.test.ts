import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondClient } from '../../src/spond-client.js';
import { SpondCore } from '../../src/spond-core.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import { SpondEventBuilder } from '../helpers/object-mothers.js';

type Recorded = { url: string; method?: string; body?: string };

function fetchAnswering(status: number, body: unknown, requests: Recorded[]) {
  return (async (url: string, init?: { method?: string; body?: string }) => {
    requests.push({ url, method: init?.method, body: init?.body });
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(body),
      json: async () => body,
      headers: new Map()
    };
  }) as unknown as typeof import('node-fetch').default;
}

const created = { id: 'c1', fromProfileId: 'p-me', timestamp: '2026-12-15T20:32:16.286Z', text: 'Jeg kan ta sekretariatet', reactions: {} };

describe('SpondClient.addEventComment', () => {
  test('posts the text to the event comments and returns the created comment', async () => {
    const requests: Recorded[] = [];
    const client = new SpondClient('test-token', fetchAnswering(200, created, requests));

    const comment = await client.addEventComment('e1', 'Jeg kan ta sekretariatet');

    expect(requests).toEqual([{
      url: 'https://api.spond.com/core/v1/sponds/e1/comments',
      method: 'POST',
      body: JSON.stringify({ text: 'Jeg kan ta sekretariatet' })
    }]);
    expect(comment).toEqual(created);
  });

  test('fails with the status when the API refuses the comment', async () => {
    const client = new SpondClient('test-token', fetchAnswering(403, { error: 'forbidden' }, []));

    await expect(client.addEventComment('e1', 'Hei')).rejects.toThrow(/Failed to comment on event e1: HTTP 403/);
  });
});

function coreWithEvent() {
  const fake = new SpondClientFake('p-me');
  fake.addEvent(SpondEventBuilder.anEvent().withId('e1').build());
  return new SpondCore(fake);
}

describe('SpondCore.commentOnEvent', () => {
  test('adds the comment to the event and returns it', async () => {
    const core = coreWithEvent();

    const comment = await core.commentOnEvent('e1', 'Jeg kan ta sekretariatet');

    expect(comment).toEqual(expect.objectContaining({ fromProfileId: 'p-me', text: 'Jeg kan ta sekretariatet' }));
    expect((await core.getEventById('e1'))?.comments).toEqual([expect.objectContaining({ id: comment.id, text: 'Jeg kan ta sekretariatet' })]);
  });

  test('commenting on an unknown event fails', async () => {
    await expect(coreWithEvent().commentOnEvent('nope', 'Hei')).rejects.toThrow(/nope/);
  });

  test('refuses an empty comment', async () => {
    await expect(coreWithEvent().commentOnEvent('e1', '   ')).rejects.toThrow(/empty/);
  });
});

describe('MCP comment_on_event', () => {
  test('adds the comment and returns it', async () => {
    const core = coreWithEvent();

    const result = await core.processToolCall('comment_on_event', { eventId: 'e1', text: 'Jeg kan ta sekretariatet' });

    expect(result.data).toEqual(expect.objectContaining({ text: 'Jeg kan ta sekretariatet', fromProfileId: 'p-me' }));
  });

  test('is listed as a non-idempotent write', () => {
    const tool = coreWithEvent().getToolDefinitions().find(t => t.name === 'comment_on_event');

    expect(tool?.annotations).toEqual(expect.objectContaining({ readOnlyHint: false, idempotentHint: false }));
  });
});
