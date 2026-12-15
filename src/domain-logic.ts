import type { SpondComment, SpondCommentReply, SpondEvent, SpondGroup, SpondPost } from './domain-types.js';

export function matchesSearchTerm(post: SpondPost, searchTerm: string): boolean {
  const haystack = [
    post.title,
    post.body,
    post.poll?.question,
    post.poll?.description,
    post.clubPayment?.title
  ].filter((part): part is string => !!part).join(' ').toLowerCase();

  return haystack.includes(searchTerm.toLowerCase());
}

export function matchesFilename(resourceName: string, searchTerm: string): boolean {
  return resourceName.toLowerCase().includes(searchTerm.toLowerCase());
}

const CONTENT_CONVERTERS: Record<string, string> = {
  'application/pdf': 'pdftotext',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx2txt',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'ssconvert',
  'application/vnd.ms-excel': 'ssconvert'
};

export function getConverterCommand(mediaType?: string): string | null {
  if (!mediaType) return null;
  return CONTENT_CONVERTERS[mediaType] ?? null;
}

export function isContentSearchable(mediaType?: string): boolean {
  return getConverterCommand(mediaType) !== null;
}

export function sanitizeResourceIdHint(hint: string, maxLength = 120): string {
  return hint
    .replace(/\0/g, '')
    .split(/[/\\]/)
    .pop()!
    .replace(/\.\./g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, maxLength);
}

export interface MyMember {
  memberId: string;
  firstName: string;
  lastName: string;
  groupId: string;
  groupName: string;
}

export function resolveMyMembers(groups: SpondGroup[], myProfileId: string): MyMember[] {
  const result: MyMember[] = [];

  for (const group of groups) {
    for (const member of group.members ?? []) {
      const isMyMember = member.guardians?.some(guardian => guardian.profile?.id === myProfileId) ?? false;
      if (isMyMember) {
        result.push({
          memberId: member.id,
          firstName: member.firstName,
          lastName: member.lastName,
          groupId: group.id,
          groupName: group.name
        });
      }
    }
  }

  return result;
}

// Fields from a /auth2/login response that are safe to surface in an error
// message. Anything outside this set (notably 2FA challenge tokens and
// phoneNumber) is dropped to avoid leaking sensitive data into logs.
const SAFE_LOGIN_ERROR_FIELDS = ['error', 'errorKey', 'errorCode', 'message'] as const;

export function extractRefreshToken(loginResult: Record<string, unknown>): string | undefined {
  const refreshToken = loginResult.refreshToken;
  if (refreshToken && typeof refreshToken === 'object') {
    const token = (refreshToken as Record<string, unknown>).token;
    if (typeof token === 'string' && token) {
      return token;
    }
  }
  return undefined;
}

export function extractAccessToken(loginResult: Record<string, unknown>): string {
  const accessToken = loginResult.accessToken;
  if (accessToken && typeof accessToken === 'object') {
    const token = (accessToken as Record<string, unknown>).token;
    if (typeof token === 'string' && token) {
      return token;
    }
  }

  const safeFields: Record<string, unknown> = {};
  for (const field of SAFE_LOGIN_ERROR_FIELDS) {
    if (field in loginResult) {
      safeFields[field] = loginResult[field];
    }
  }

  const diagnostic = Object.keys(safeFields).length > 0
    ? JSON.stringify(safeFields)
    : '(no recognised diagnostic fields in response)';
  throw new Error(`Login failed. ${diagnostic}`);
}

// Spond's own /login/refresh response distinguishes access (type 11) from
// refresh (type 15) tokens via this JWT payload field — not documented
// anywhere, reverse-engineered by decoding a real token pair.
const SPOND_REFRESH_TOKEN_TYPE = 15;

function decodeTokenPayload(token: string): Record<string, unknown> | null {
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf-8');
    const payloadSegment = decoded.split('.')[1];
    return JSON.parse(Buffer.from(payloadSegment, 'base64').toString('utf-8'));
  } catch {
    return null;
  }
}

export function getTokenExpiration(token: string): Date | null {
  const payload = decodeTokenPayload(token);
  if (!payload || typeof payload.exp !== 'number') {
    return null;
  }
  return new Date(payload.exp * 1000);
}

export function isTokenExpiringSoon(token: string, bufferMs: number, now: Date): boolean {
  const expiration = getTokenExpiration(token);
  if (!expiration) {
    return false;
  }
  return expiration.getTime() - now.getTime() <= bufferMs;
}

export function isRefreshToken(token: string): boolean {
  const payload = decodeTokenPayload(token);
  return payload?.type === SPOND_REFRESH_TOKEN_TYPE;
}

export enum AttendanceStatus {
  ACCEPTED = 'accepted',
  DECLINED = 'declined',
  UNANSWERED = 'unanswered',
  WAITLISTED = 'waitlisted',
  UNCONFIRMED = 'unconfirmed'
}

export enum RegistrationStatus {
  PENDING = 'pending',
  OPEN = 'open',
  CLOSED = 'closed',
  CANCELLED = 'cancelled'
}

/** A member the caller is guardian for, as seen on one event, with that member's own response. */
export interface EventMember {
  memberId: string;
  firstName: string;
  attendanceStatus: AttendanceStatus;
}

export function memberAttendanceStatus(memberId: string, responses: SpondEvent['responses']): AttendanceStatus {
  if (responses?.acceptedIds?.includes(memberId)) return AttendanceStatus.ACCEPTED;
  if (responses?.declinedIds?.includes(memberId)) return AttendanceStatus.DECLINED;
  if (responses?.waitinglistIds?.includes(memberId)) return AttendanceStatus.WAITLISTED;
  if (responses?.unconfirmedIds?.includes(memberId)) return AttendanceStatus.UNCONFIRMED;
  return AttendanceStatus.UNANSWERED;
}

/**
 * The members of this event's group that the caller is guardian for, each with
 * their own attendance status. Read straight off the event payload
 * (recipients.group.members[].guardians + responses), so it is authoritative
 * per event and needs no cache. Empty for groups where the caller manages
 * nobody (e.g. groups they are in as an adult).
 */
export function resolveEventMembers(event: SpondEvent, myProfileId: string): EventMember[] {
  const members = event.recipients?.group?.members ?? [];
  return members
    .filter(member => member.guardians?.some(guardian => guardian.profile?.id === myProfileId))
    .map(member => ({
      memberId: member.id,
      firstName: member.firstName,
      attendanceStatus: memberAttendanceStatus(member.id, event.responses)
    }));
}

/** An event needs a response when it is open AND at least one managed member has not answered. */
export function eventNeedsResponse(registrationStatus: RegistrationStatus, members: EventMember[]): boolean {
  return registrationStatus === RegistrationStatus.OPEN
    && members.some(member => member.attendanceStatus === AttendanceStatus.UNANSWERED);
}

/** Aggregate status across managed members (first match wins): accepted > declined > waitlisted > unconfirmed > unanswered. */
export function aggregateAttendanceStatus(members: EventMember[]): AttendanceStatus | undefined {
  if (members.length === 0) return undefined;
  const order = [AttendanceStatus.ACCEPTED, AttendanceStatus.DECLINED, AttendanceStatus.WAITLISTED, AttendanceStatus.UNCONFIRMED];
  return order.find(status => members.some(m => m.attendanceStatus === status)) ?? AttendanceStatus.UNANSWERED;
}

// Shared across the CLI's agent help text and the MCP accept_event/decline_event
// tool descriptions, so the explanation of registrationStatus can't drift between
// the two interfaces the way it did before.
export const REGISTRATION_STATUS_EXPLANATION = 'Only "open" can be responded to right now. "pending" means the invite hasn\'t gone out yet (see inviteTime), "closed" means the event expired, "cancelled" means the organizer cancelled it (see cancelledReason). Responding to a non-open event fails with an explanatory error.';

export function calculateRegistrationStatus(
  event: { inviteTime?: string | null; expired?: boolean; cancelled?: boolean },
  currentTime: Date = new Date()
): RegistrationStatus {
  // If event is cancelled, registration is cancelled regardless of other state
  if (event.cancelled) {
    return RegistrationStatus.CANCELLED;
  }

  // If event is expired, registration is closed
  if (event.expired) {
    return RegistrationStatus.CLOSED;
  }
  
  // If inviteTime is null, registration is immediately open
  if (event.inviteTime === null || event.inviteTime === undefined) {
    return RegistrationStatus.OPEN;
  }
  
  // Compare current time with invite time
  const inviteDate = new Date(event.inviteTime);
  
  if (currentTime >= inviteDate) {
    return RegistrationStatus.OPEN;
  } else {
    return RegistrationStatus.PENDING;
  }
}

const EVENT_RESPONSE_ERROR_MESSAGES: Record<string, string> = {
  inviteNotSent: "This event isn't open for responses yet — its invite hasn't been sent out. It should become open closer to the event, matching its pending registration status."
};

const GENERIC_REGISTRATION_HINT = "Check the event's registration status — it may not be open for responses yet.";

export function describeEventResponseError(rawError: string): string {
  const jsonStart = rawError.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const body = JSON.parse(rawError.slice(jsonStart)) as { message?: unknown; errorKey?: unknown };
      const errorKey = typeof body.errorKey === 'string' ? body.errorKey : undefined;
      if (errorKey && EVENT_RESPONSE_ERROR_MESSAGES[errorKey]) {
        return EVENT_RESPONSE_ERROR_MESSAGES[errorKey];
      }
      if (typeof body.message === 'string') {
        return `${body.message}. ${GENERIC_REGISTRATION_HINT}`;
      }
    } catch {
      // Not a JSON body — fall through to the generic hint below
    }
  }

  return `${rawError}. ${GENERIC_REGISTRATION_HINT}`;
}
export interface NamedComment {
  id: string;
  fromProfileId: string;
  fromName: string | null;
  guardianOf?: string[];
  timestamp: string;
  text: string;
  replies?: NamedComment[];
}

interface Commenter {
  name: string;
  guardianOf?: string[];
}

type Person = { id: string; firstName: string; lastName: string };
type GroupMember = {
  firstName: string;
  lastName: string;
  profile?: { id: string };
  guardians?: Array<{ firstName: string; lastName: string; profile?: { id: string } }>;
};

function namesByProfile(owners: Person[], members: GroupMember[]): Map<string, Commenter> {
  const profiles = new Map<string, Commenter>();
  for (const owner of owners) {
    profiles.set(owner.id, { name: `${owner.firstName} ${owner.lastName}` });
  }
  for (const member of members) {
    if (member.profile?.id) {
      profiles.set(member.profile.id, { name: `${member.firstName} ${member.lastName}` });
    }
    for (const guardian of member.guardians ?? []) {
      if (!guardian.profile?.id) continue;
      const known = profiles.get(guardian.profile.id);
      profiles.set(guardian.profile.id, {
        name: `${guardian.firstName} ${guardian.lastName}`,
        guardianOf: [...(known?.guardianOf ?? []), member.firstName]
      });
    }
  }
  return profiles;
}

function nameComments(comments: SpondComment[] | undefined, profiles: Map<string, Commenter>): NamedComment[] {
  const name = (comment: SpondCommentReply): NamedComment => {
    const profile = profiles.get(comment.fromProfileId);
    return {
      id: comment.id,
      fromProfileId: comment.fromProfileId,
      fromName: profile?.name.trim() || null,
      ...(profile?.guardianOf ? { guardianOf: profile.guardianOf } : {}),
      timestamp: comment.timestamp,
      text: comment.text
    };
  };
  return (comments ?? []).map(comment => ({
    ...name(comment),
    ...(comment.children?.length ? { replies: comment.children.map(name) } : {})
  }));
}

export function nameEventComments(event: SpondEvent): NamedComment[] {
  return nameComments(event.comments, namesByProfile(event.owners ?? [], event.recipients.group.members));
}

export function namePostComments(post: SpondPost, group: SpondGroup | undefined): NamedComment[] {
  return nameComments(post.comments, namesByProfile([], group?.members ?? []));
}

export function postOwnerName(post: SpondPost, group: SpondGroup | undefined): string | null {
  return namesByProfile([], group?.members ?? []).get(post.ownerId)?.name ?? null;
}
