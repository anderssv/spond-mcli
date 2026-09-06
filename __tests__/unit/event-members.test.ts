import { describe, test, expect, jest } from '@jest/globals';

jest.mock('node-fetch', () => ({
  default: jest.fn()
}));

import { SpondCore, CoreError } from '../../src/spond-core.js';
import { SpondClientFake } from '../../src/spond-client-fake.js';
import { SpondEventBuilder, SpondEventGroupMother } from '../helpers/object-mothers.js';
import { resolveEventMembers, eventNeedsResponse, AttendanceStatus, RegistrationStatus } from '../../src/domain-logic.js';
import { SpondEvent } from '../../src/domain-types.js';

const ME = 'fake-user-profile-id';
const SOMEONE_ELSE = 'other-parent';

function guardian(profileId: string) {
  return { id: `g-${profileId}`, firstName: 'Parent', lastName: 'X', profile: { id: profileId } as any };
}

function member(id: string, firstName: string, guardianProfileId: string) {
  return { id, firstName, lastName: 'Sveen', respondent: true, guardians: [guardian(guardianProfileId)] };
}

function eventWith(opts: {
  id: string;
  members: ReturnType<typeof member>[];
  responses?: Partial<NonNullable<SpondEvent['responses']>>;
  inviteTime?: string | null;
}): SpondEvent {
  const group = SpondEventGroupMother.createActiveEventGroup();
  group.members = opts.members;
  const event = SpondEventBuilder.anEvent().withId(opts.id).withGroup(group)
    .withInviteTime(opts.inviteTime === undefined ? null : opts.inviteTime).build();
  event.responses = {
    acceptedIds: [], declinedIds: [], unansweredIds: [], waitinglistIds: [], unconfirmedIds: [],
    ...opts.responses
  };
  return event;
}

describe('resolveEventMembers', () => {
  test('is empty when none of the group members are managed by me', () => {
    const event = eventWith({ id: 'e1', members: [member('m1', 'Kid', SOMEONE_ELSE)] });

    expect(resolveEventMembers(event, ME)).toEqual([]);
  });

  test('lists every member I am guardian for with their own attendance status', () => {
    const event = eventWith({
      id: 'e1',
      members: [member('m1', 'Andreas', ME), member('m2', 'Marius', ME), member('m3', 'Other', SOMEONE_ELSE)],
      responses: { acceptedIds: ['m1'], unansweredIds: ['m2', 'm3'] }
    });

    expect(resolveEventMembers(event, ME)).toEqual([
      { memberId: 'm1', firstName: 'Andreas', attendanceStatus: AttendanceStatus.ACCEPTED },
      { memberId: 'm2', firstName: 'Marius', attendanceStatus: AttendanceStatus.UNANSWERED }
    ]);
  });

  test('a member in no response list is unanswered', () => {
    const event = eventWith({ id: 'e1', members: [member('m1', 'Andreas', ME)] });

    expect(resolveEventMembers(event, ME)[0].attendanceStatus).toBe(AttendanceStatus.UNANSWERED);
  });
});

describe('eventNeedsResponse', () => {
  const unanswered = [{ memberId: 'm1', firstName: 'A', attendanceStatus: AttendanceStatus.UNANSWERED }];
  const accepted = [{ memberId: 'm1', firstName: 'A', attendanceStatus: AttendanceStatus.ACCEPTED }];

  test('true only when registration is open and some managed member is unanswered', () => {
    expect(eventNeedsResponse(RegistrationStatus.OPEN, unanswered)).toBe(true);
    expect(eventNeedsResponse(RegistrationStatus.PENDING, unanswered)).toBe(false);
    expect(eventNeedsResponse(RegistrationStatus.OPEN, accepted)).toBe(false);
    expect(eventNeedsResponse(RegistrationStatus.OPEN, [])).toBe(false);
  });

  test('one unanswered member is enough even if another has answered', () => {
    expect(eventNeedsResponse(RegistrationStatus.OPEN, [...accepted, ...unanswered])).toBe(true);
  });
});

describe('event summaries expose members and needsResponse', () => {
  const future = new Date(Date.now() + 7 * 86400000).toISOString();

  function coreWith(events: SpondEvent[]) {
    const fake = new SpondClientFake();
    events.forEach(e => fake.addEvent(e));
    return { core: new SpondCore(fake), fake };
  }

  test('upcoming lists managed members with per-member status and a needsResponse flag', async () => {
    const { core } = coreWith([
      eventWith({ id: 'open-unanswered', members: [member('m1', 'Andreas', ME)] })
    ]);

    const [summary] = await core.getUpcomingEvents() as any[];

    expect(summary.members).toEqual([{ memberId: 'm1', firstName: 'Andreas', attendanceStatus: 'unanswered' }]);
    expect(summary.needsResponse).toBe(true);
    expect(summary.attendanceStatus).toBe('unanswered');
  });

  test('members is an empty array and needsResponse false for groups where I manage nobody', async () => {
    const { core } = coreWith([eventWith({ id: 'adult', members: [member('m9', 'Someone', SOMEONE_ELSE)] })]);

    const [summary] = await core.getUpcomingEvents() as any[];

    expect(summary.members).toEqual([]);
    expect(summary.needsResponse).toBe(false);
    expect(summary.attendanceStatus).toBeUndefined();
  });

  test('--needs-response keeps only open + unanswered events', async () => {
    const { core } = coreWith([
      eventWith({ id: 'open-unanswered', members: [member('m1', 'Andreas', ME)] }),
      eventWith({ id: 'pending-unanswered', members: [member('m1', 'Andreas', ME)], inviteTime: future }),
      eventWith({ id: 'open-accepted', members: [member('m1', 'Andreas', ME)], responses: { acceptedIds: ['m1'] } }),
      eventWith({ id: 'not-mine', members: [member('m9', 'Someone', SOMEONE_ELSE)] })
    ]);

    const all = await core.getUpcomingEvents(20, false) as any[];
    const needing = await core.getUpcomingEvents(20, false, { needsResponse: true }) as any[];

    expect(all.map(e => e.id).sort()).toEqual(['not-mine', 'open-accepted', 'open-unanswered', 'pending-unanswered']);
    expect(needing.map(e => e.id)).toEqual(['open-unanswered']);
  });

  test('getEvents supports the same filter', async () => {
    const { core } = coreWith([
      eventWith({ id: 'open-unanswered', members: [member('m1', 'Andreas', ME)] }),
      eventWith({ id: 'open-accepted', members: [member('m1', 'Andreas', ME)], responses: { acceptedIds: ['m1'] } })
    ]);

    const needing = await core.getEvents({}, { needsResponse: true }) as any[];

    expect(needing.map(e => e.id)).toEqual(['open-unanswered']);
  });

  test('MCP get_upcoming_events accepts needsResponse', async () => {
    const { core } = coreWith([
      eventWith({ id: 'open-unanswered', members: [member('m1', 'Andreas', ME)] }),
      eventWith({ id: 'open-accepted', members: [member('m1', 'Andreas', ME)], responses: { acceptedIds: ['m1'] } })
    ]);

    const result = await core.processToolCall('get_upcoming_events', { needsResponse: true });

    expect((result.data as any[]).map(e => e.id)).toEqual(['open-unanswered']);
  });
});

describe('accept/decline without memberId', () => {
  function coreWith(events: SpondEvent[]) {
    const fake = new SpondClientFake();
    events.forEach(e => fake.addEvent(e));
    return { core: new SpondCore(fake), fake };
  }

  test('infers the member when exactly one managed member is in the event group', async () => {
    const { core, fake } = coreWith([
      eventWith({ id: 'e1', members: [member('m1', 'Andreas', ME), member('m9', 'Someone', SOMEONE_ELSE)] })
    ]);

    const used = await core.acceptEvent('e1');

    expect(used).toBe('m1');
    expect(fake.sentResponses).toEqual([{ eventId: 'e1', memberId: 'm1', accepted: true }]);
  });

  test('still honours an explicit memberId', async () => {
    const { core, fake } = coreWith([eventWith({ id: 'e1', members: [member('m1', 'Andreas', ME)] })]);

    await core.declineEvent('e1', 'm-explicit');

    expect(fake.sentResponses).toEqual([{ eventId: 'e1', memberId: 'm-explicit', accepted: false }]);
  });

  test('fails and lists candidates when two managed members are in the group', async () => {
    const { core, fake } = coreWith([
      eventWith({ id: 'e1', members: [member('m1', 'Andreas', ME), member('m2', 'Marius', ME)] })
    ]);

    await expect(core.acceptEvent('e1')).rejects.toThrow(/Andreas \(m1.*Marius \(m2/);
    expect(fake.sentResponses).toEqual([]);
  });

  test('fails when no managed member is in the group', async () => {
    const { core } = coreWith([eventWith({ id: 'e1', members: [member('m9', 'Someone', SOMEONE_ELSE)] })]);

    await expect(core.acceptEvent('e1')).rejects.toThrow(CoreError);
  });

  test('fails when the event does not exist', async () => {
    const { core } = coreWith([]);

    await expect(core.acceptEvent('nope')).rejects.toThrow(/not found/i);
  });

  test('MCP accept_event works with eventId only and reports the member used', async () => {
    const { core } = coreWith([eventWith({ id: 'e1', members: [member('m1', 'Andreas', ME)] })]);

    const result = await core.processToolCall('accept_event', { eventId: 'e1' });

    expect(result.data).toEqual({ message: 'Event e1 accepted for member m1 (Andreas)' });
  });
});

describe('group filters on event lists', () => {
  function coreWith(events: SpondEvent[]) {
    const fake = new SpondClientFake();
    events.forEach(e => fake.addEvent(e));
    return new SpondCore(fake);
  }
  function inGroup(event: SpondEvent, id: string, name: string): SpondEvent {
    return { ...event, recipients: { ...event.recipients, group: { ...event.recipients.group, id, name } } };
  }

  test('upcoming honours excludeGroups (case-insensitive name substring) and includeGroups (id)', async () => {
    const core = coreWith([
      inGroup(eventWith({ id: 'a', members: [member('m1', 'Andreas', ME)] }), 'g-fotball', 'Bøler IF Fotball G2016'),
      inGroup(eventWith({ id: 'b', members: [member('m2', 'Marius', ME)] }), 'g-junior', 'BØLER JUNIORKLUBB')
    ]);

    const excluded = await core.getUpcomingEvents(20, false, { excludeGroups: ['juniorklubb'] }) as any[];
    const included = await core.getUpcomingEvents(20, false, { includeGroups: ['g-junior'] }) as any[];

    expect(excluded.map(e => e.id)).toEqual(['a']);
    expect(included.map(e => e.id)).toEqual(['b']);
  });

  test('MCP get_upcoming_events accepts excludeGroups', async () => {
    const core = coreWith([
      inGroup(eventWith({ id: 'a', members: [member('m1', 'Andreas', ME)] }), 'g-fotball', 'Bøler IF Fotball G2016'),
      inGroup(eventWith({ id: 'b', members: [member('m2', 'Marius', ME)] }), 'g-junior', 'BØLER JUNIORKLUBB')
    ]);

    const result = await core.processToolCall('get_upcoming_events', { excludeGroups: ['Juniorklubb'] });

    expect((result.data as any[]).map(e => e.id)).toEqual(['a']);
  });
});
