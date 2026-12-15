import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondClient } from '../../src/spond-client.js';
import { nameEventComments, namePostComments, postOwnerName } from '../../src/domain-logic.js';
import { SpondCore } from '../../src/spond-core.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import { SpondEventBuilder, SpondEventGroupMother, SpondGroupMother } from '../helpers/object-mothers.js';
import { SpondEvent, SpondGroup, SpondPost } from '../../src/domain-types.js';

function eventWith(opts: { members?: SpondEvent['recipients']['group']['members']; comments?: SpondEvent['comments'] }): SpondEvent {
  const group = SpondEventGroupMother.createActiveEventGroup();
  group.members = opts.members ?? [];
  const event = SpondEventBuilder.anEvent().withId('e1').withGroup(group).build();
  event.owners = [];
  event.comments = opts.comments;
  return event;
}

function child(id: string, firstName: string, guardians: Array<{ profileId: string; firstName: string; lastName: string }>) {
  return {
    id, firstName, lastName: 'Kid', respondent: true,
    guardians: guardians.map(g => ({ id: `g-${g.profileId}`, firstName: g.firstName, lastName: g.lastName, profile: { id: g.profileId } as any }))
  };
}

function comment(id: string, fromProfileId: string, text: string) {
  return { id, fromProfileId, timestamp: '2026-12-15T10:00:56.432Z', text };
}

function recordingFetch(urls: string[]) {
  return (async (url: string) => {
    urls.push(url);
    return { ok: true, status: 200, text: async () => '', json: async () => ({ id: 'e1' }), headers: new Map() };
  }) as unknown as typeof import('node-fetch').default;
}

describe('SpondClient.getEventById', () => {
  test('asks the API for the event comments', async () => {
    const urls: string[] = [];
    const client = new SpondClient('test-token', recordingFetch(urls));

    await client.getEventById('e1');

    expect(new URL(urls[0]).searchParams.get('includeComments')).toBe('true');
  });
});

describe('nameEventComments', () => {
  test('an event without comments has no named comments', () => {
    const event = eventWith({});

    expect(nameEventComments(event)).toEqual([]);
  });

  test('a comment from a guardian carries the guardian name and the child they are guardian for', () => {
    const event = eventWith({
      members: [child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])],
      comments: [comment('c1', 'p-turid', 'Kan ta sekreteriat her')]
    });

    expect(nameEventComments(event)).toEqual([{
      id: 'c1', fromProfileId: 'p-turid', fromName: 'Turid Hansen', guardianOf: ['Sam'],
      timestamp: '2026-12-15T10:00:56.432Z', text: 'Kan ta sekreteriat her'
    }]);
  });

  test('a comment from an adult member carries the member name and no guardianOf', () => {
    const coach = { id: 'm9', firstName: 'Kari', lastName: 'Trener', respondent: true, profile: { id: 'p-kari' } as any };
    const event = eventWith({ members: [coach], comments: [comment('c1', 'p-kari', 'Husk drakter')] });

    expect(nameEventComments(event)).toEqual([{
      id: 'c1', fromProfileId: 'p-kari', fromName: 'Kari Trener',
      timestamp: '2026-12-15T10:00:56.432Z', text: 'Husk drakter'
    }]);
  });

  test('a comment from an event owner carries the owner name', () => {
    const event = eventWith({ comments: [comment('c1', 'p-owner', 'Oppmøte 16:30')] });
    event.owners = [{ id: 'p-owner', response: 'accepted', firstName: 'Ola', lastName: 'Lagleder', appUser: true, unableToReach: false }];

    expect(nameEventComments(event)[0].fromName).toBe('Ola Lagleder');
  });

  test('a guardian whose name Spond leaves blank has no name rather than a blank one', () => {
    const event = eventWith({
      members: [child('m1', 'Marius', [{ profileId: 'p-me', firstName: '', lastName: '' }])],
      comments: [comment('c1', 'p-me', 'Jeg kan ta sekretariatet')]
    });

    expect(nameEventComments(event)[0]).toEqual(expect.objectContaining({ fromName: null, guardianOf: ['Marius'] }));
  });

  test('a comment from a profile not in the event has no name', () => {
    const event = eventWith({ comments: [comment('c1', 'p-stranger', 'Hei')] });

    expect(nameEventComments(event)[0].fromName).toBeNull();
  });

  test('replies to a comment are named too', () => {
    const event = eventWith({
      members: [child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])],
      comments: [{ ...comment('c1', 'p-stranger', 'Hvem tar 14.2?'), children: [comment('r1', 'p-turid', 'Vi tar den')] }]
    });

    expect(nameEventComments(event)[0].replies).toEqual([{
      id: 'r1', fromProfileId: 'p-turid', fromName: 'Turid Hansen', guardianOf: ['Sam'],
      timestamp: '2026-12-15T10:00:56.432Z', text: 'Vi tar den'
    }]);
  });

  test('a guardian of two children in the group lists both', () => {
    const turid = { profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' };
    const event = eventWith({
      members: [child('m1', 'Sam', [turid]), child('m2', 'Tore', [turid])],
      comments: [comment('c1', 'p-turid', 'Vi tar 17.1')]
    });

    expect(nameEventComments(event)[0].guardianOf).toEqual(['Sam', 'Tore']);
  });
});

describe('SpondCore.getEventById comments', () => {
  test('carries named comments even when the members are left out', async () => {
    const fake = new SpondClientFake();
    fake.addEvent(eventWith({
      members: [child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])],
      comments: [comment('c1', 'p-turid', 'Kan ta sekreteriat her')]
    }));
    const core = new SpondCore(fake);

    const event = await core.getEventById('e1');

    expect(event?.recipients.group.members).toEqual([]);
    expect(event?.comments).toEqual([expect.objectContaining({ fromName: 'Turid Hansen', guardianOf: ['Sam'] })]);
  });
});

function groupWith(members: SpondEvent['recipients']['group']['members']): SpondGroup {
  const group = SpondGroupMother.createActiveGroup();
  group.id = 'g1';
  group.members = members as SpondGroup['members'];
  return group;
}

function postWith(opts: { ownerId?: string; comments?: SpondPost['comments'] }): SpondPost {
  return { id: 'p1', type: 'PLAIN', groupId: 'g1', ownerId: opts.ownerId ?? 'p-nobody', title: 'fordeling av hallvakter', comments: opts.comments } as SpondPost;
}

describe('namePostComments', () => {
  test('a comment from a guardian in the post group carries the guardian name and children', () => {
    const group = groupWith([child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])]);
    const post = postWith({ comments: [comment('c1', 'p-turid', 'Vi tar 14.2')] });

    expect(namePostComments(post, group)).toEqual([{
      id: 'c1', fromProfileId: 'p-turid', fromName: 'Turid Hansen', guardianOf: ['Sam'],
      timestamp: '2026-12-15T10:00:56.432Z', text: 'Vi tar 14.2'
    }]);
  });

  test('a post without comments has no named comments', () => {
    expect(namePostComments(postWith({}), groupWith([]))).toEqual([]);
  });

  test('a post whose group is unknown names no one', () => {
    const post = postWith({ comments: [comment('c1', 'p-turid', 'Vi tar 14.2')] });

    expect(namePostComments(post, undefined)[0].fromName).toBeNull();
  });
});

describe('postOwnerName', () => {
  test('names the guardian who wrote the post', () => {
    const group = groupWith([child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])]);

    expect(postOwnerName(postWith({ ownerId: 'p-turid' }), group)).toBe('Turid Hansen');
  });
});

describe('SpondCore.getPostById names', () => {
  test('carries the owner name and named comments from the post group', async () => {
    const fake = new SpondClientFake();
    fake.addGroup(groupWith([child('m1', 'Sam', [{ profileId: 'p-turid', firstName: 'Turid', lastName: 'Hansen' }])]));
    fake.addPost(postWith({ ownerId: 'p-turid', comments: [comment('c1', 'p-turid', 'Bytt innbyrdes')] }));
    const core = new SpondCore(fake);

    const post = await core.getPostById('p1');

    expect(post?.ownerName).toBe('Turid Hansen');
    expect(post?.comments).toEqual([expect.objectContaining({ fromName: 'Turid Hansen', guardianOf: ['Sam'] })]);
  });
});
