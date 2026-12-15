import { SpondComment, SpondEvent, SpondEventsQueryParams, SpondPost, SpondPostsQueryParams, SpondGroup, SpondChat, AttendanceStatus, calculateRegistrationStatus, describeEventResponseError, REGISTRATION_STATUS_EXPLANATION, resolveMyMembers, resolveEventMembers, eventNeedsResponse, nameEventComments, namePostComments, postOwnerName, aggregateAttendanceStatus, EventMember, matchesSearchTerm, matchesFilename, isContentSearchable, getConverterCommand, FileResource, FileSearchResult } from './domain-types.js';
import { ISpondClient } from './spond-client-interface.js';
import { convertFileToText } from './file-converter.js';
import { createProcessWorkspaceDirSync, generateResourceId, resolveResourcePath } from './workspace-manager.js';
import { applyQuery } from './jmespath-query.js';
import { formatLocal } from './local-time.js';
import { promises as fs } from 'fs';
import { dirname } from 'path';

const PREVIEW_MAX_CHARS = 2000;

// searchAll fetches a window of raw posts per type and filters client-side —
// this window must stay decoupled from maxResults, same reasoning as
// SpondClient.searchEvents/searchPosts, otherwise a match past the front of
// the raw feed is silently invisible to a small maxResults request.
const SEARCH_ALL_POST_SCAN_WINDOW = 200;

// How far back mark-read looks for unread posts (per type) and chats. The
// chat API rejects max above 100.
const MARK_READ_SCAN_WINDOW = 200;
const MARK_READ_CHAT_SCAN_WINDOW = 100;

/** One item mark-read touched (or, with dryRun, would touch). */
export interface MarkReadItem {
  kind: 'post' | 'chat';
  id: string;
  title: string;
  groupName?: string;
}

export { CoreErrorCode, ToolCallResultType, CoreError } from './errors.js';
import { CoreErrorCode, ToolCallResultType, CoreError } from './errors.js';

/** Post-summary filters shared by the CLI flags and the MCP tool params. */
export interface EventFilter extends GroupFilter {
  /** Keep only events where registrationStatus is "open" and a managed member is "unanswered". */
  needsResponse?: boolean;
}

/** Group filters: each entry matches a groupId exactly or a groupName case-insensitively as a substring. */
export interface GroupFilter {
  excludeGroups?: string[];
  includeGroups?: string[];
}

function groupMatches(item: object, needle: string): boolean {
  const { groupId, groupName } = item as { groupId?: unknown; groupName?: unknown };
  const n = needle.toLowerCase();
  return (typeof groupId === 'string' && groupId === needle)
    || (typeof groupName === 'string' && groupName.toLowerCase().includes(n));
}

export function applyGroupFilter<T extends object>(items: T[], filter: GroupFilter): T[] {
  let result = items;
  if (filter.includeGroups?.length) {
    result = result.filter(item => filter.includeGroups!.some(g => groupMatches(item, g)));
  }
  if (filter.excludeGroups?.length) {
    result = result.filter(item => !filter.excludeGroups!.some(g => groupMatches(item, g)));
  }
  return result;
}

export function applyEventFilter<T extends { needsResponse: boolean }>(summaries: T[], filter: EventFilter): T[] {
  const byGroup = applyGroupFilter(summaries, filter);
  return filter.needsResponse ? byGroup.filter(s => s.needsResponse) : byGroup;
}

/** Normalised "what does this say" fields, the same on every timeline kind. */
function withTitlePreview<T extends Record<string, unknown>>(item: T, title: unknown, preview: unknown): T & { title: string; preview: string } {
  return { ...item, title: typeof title === 'string' ? title : '', preview: typeof preview === 'string' ? preview : '' };
}

function requireParams<T extends Record<string, unknown>>(params: T, ...names: (keyof T & string)[]): void {
  for (const name of names) {
    if (!params[name]) {
      throw new CoreError(CoreErrorCode.InvalidParams, `${name} is required`);
    }
  }
}

function requireString<T extends Record<string, unknown>>(params: T, name: keyof T & string): void {
  if (typeof params[name] !== 'string') {
    throw new CoreError(CoreErrorCode.InvalidParams, `${name} must be a string`);
  }
}

function validateMaxResults<T extends Record<string, unknown>>(params: T, name: keyof T & string, min: number, max: number): void {
  const value = params[name];
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new CoreError(CoreErrorCode.InvalidParams, `${name} must be a whole number`);
  }
  if (value < min || value > max) {
    throw new CoreError(CoreErrorCode.InvalidParams, `${name} must be between ${min} and ${max}`);
  }
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: any;
  annotations?: ToolAnnotations;
}

const READ_ONLY: ToolAnnotations = { readOnlyHint: true };
const IDEMPOTENT_MUTATION: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
const MUTATION: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };

export interface ResourceDefinition {
  uri: string;
  mimeType: string;
  name: string;
  description: string;
}

// Core interface types - return structured data instead of text
export type ToolCallResult = {
  data: any; // The actual data object (events, posts, groups, etc.)
  type?: ToolCallResultType; // Optional result type
  note?: string; // Optional side-channel note (e.g. truncation warning) — kept separate from `data` so the JSON shape stays unchanged
};

export type ResourceReadResult = {
  data: any; // The actual data object
  uri: string;
};

export class SpondCore {
  private spondClient: ISpondClient;
  private workspaceDir?: string;

  constructor(spondClient: ISpondClient, workspaceDir?: string) {
    this.spondClient = spondClient;
    this.workspaceDir = workspaceDir;
  }

  private getWorkspaceDir(): string {
    if (!this.workspaceDir) {
      this.workspaceDir = createProcessWorkspaceDirSync();
    }
    return this.workspaceDir;
  }

  async getGroups() {
    const groups = await this.spondClient.getGroups();
    return groups.map(group => this.createGroupSummary(group));
  }

  async getEvents(params: SpondEventsQueryParams = {}, filter: EventFilter = {}) {
    const events = await this.spondClient.getEvents(params);
    const userProfileId = await this.resolveUserProfileId();
    return applyEventFilter(events.map(event => this.createEventSummary(event, userProfileId)), filter);
  }

  async getEventById(eventId: string, includeMembers: boolean = false) {
    const rawEvent = await this.spondClient.getEventById(eventId);
    if (!rawEvent) return null;
    const event = { ...rawEvent, comments: nameEventComments(rawEvent) };

    if (!includeMembers && event.recipients?.group?.members) {
      return {
        ...event,
        recipients: {
          ...event.recipients,
          group: {
            ...event.recipients.group,
            members: []
          }
        }
      };
    }

    return event;
  }

  async getUpcomingEvents(maxResults: number = 20, addProfileInfo: boolean = false, filter: EventFilter = {}) {
    const events = await this.spondClient.getUpcomingEvents(maxResults, addProfileInfo);
    const userProfileId = await this.resolveUserProfileId();
    return applyEventFilter(events.map(event => this.createEventSummary(event, userProfileId)), filter);
  }

  async searchEvents(searchTerm: string, maxResults: number = 50) {
    const events = await this.spondClient.searchEvents(searchTerm, maxResults);
    const userProfileId = await this.resolveUserProfileId();
    return events.map(event => this.createEventSummary(event, userProfileId));
  }

  async getEventsByGroup(groupName: string, maxResults: number = 50, filterParams: Partial<SpondEventsQueryParams> = {}) {
    const events = await this.spondClient.getEventsByGroup(groupName, maxResults, filterParams);
    const userProfileId = await this.resolveUserProfileId();
    return events.map(event => this.createEventSummary(event, userProfileId));
  }

  async getMyMembers() {
    const groups = await this.spondClient.getGroups();
    const userProfileId = await this.spondClient.getCurrentUserProfileId();
    if (!userProfileId) {
      throw new CoreError(CoreErrorCode.InternalError, 'Could not determine the current user\'s profile ID');
    }
    return resolveMyMembers(groups, userProfileId);
  }

  async getPosts(params: SpondPostsQueryParams = {}) {
    const posts = await this.spondClient.getPosts(params);
    const groups = await this.spondClient.getGroups();
    return posts.map(post => this.createPostSummary(post, groups));
  }

  async getChats(maxResults: number = 20) {
    const chats = await this.spondClient.getChats(maxResults);
    const groups = await this.spondClient.getGroups();
    return chats.map(chat => this.createChatSummary(chat, groups));
  }

  async getChatMessages(chatId: string, maxResults: number = 20) {
    return this.spondClient.getChatMessages(chatId, maxResults);
  }

  async getPostById(postId: string) {
    const post = await this.spondClient.getPostById(postId);
    if (!post) return null;
    const group = (await this.spondClient.getGroups()).find(g => g.id === post.groupId);
    return { ...post, ownerName: postOwnerName(post, group), comments: namePostComments(post, group) };
  }

  async searchPosts(searchTerm: string, maxResults: number = 50) {
    const posts = await this.spondClient.searchPosts(searchTerm, maxResults);
    const groups = await this.spondClient.getGroups();
    return posts.map(post => this.createPostSummary(post, groups));
  }

  async searchAll(searchTerm: string, maxResults: number = 50) {
    const postTypes: Array<'PLAIN' | 'POLL' | 'PAYMENT'> = ['PLAIN', 'POLL', 'PAYMENT'];

    const [events, ...postLists] = await Promise.all([
      this.spondClient.searchEvents(searchTerm, maxResults),
      ...postTypes.map(type => this.spondClient.getPosts({ type, max: SEARCH_ALL_POST_SCAN_WINDOW }))
    ]);

    const [userProfileId, groups] = await Promise.all([
      this.resolveUserProfileId(),
      this.spondClient.getGroups()
    ]);

    const eventResults = events.map(event => {
      const summary = this.createEventSummary(event, userProfileId);
      return withTitlePreview({ kind: 'event' as const, ...summary }, summary.heading, summary.description);
    });

    const matchingPosts = postLists.flat().filter(post => matchesSearchTerm(post, searchTerm));
    const postResults = matchingPosts.map(post => {
      const summary = this.createPostSummary(post, groups);
      return withTitlePreview({ kind: 'post' as const, ...summary }, summary.title, summary.body);
    });

    const sortKey = (result: Record<string, unknown>) =>
      new Date((result.startTime ?? result.timestamp ?? 0) as string | number).getTime();

    return [...eventResults, ...postResults]
      .sort((a, b) => sortKey(b) - sortKey(a))
      .slice(0, maxResults);
  }

  async getLatest(
    maxResults: number = 50,
    options: { collapseChats?: boolean } & GroupFilter = {}
  ): Promise<Array<Record<string, unknown> & { kind: 'event' | 'post' | 'chat' | 'chat-message' }>> {
    const collapseChats = options.collapseChats ?? true;
    const groupFilter: GroupFilter = { excludeGroups: options.excludeGroups, includeGroups: options.includeGroups };
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const [pastEvents, upcomingEvents, posts, chats, userProfileId, groups] = await Promise.all([
      this.spondClient.getEvents({ max: maxResults, order: 'desc', maxEndTimestamp: nowIso }),
      this.spondClient.getEvents({ max: maxResults, order: 'asc', minEndTimestamp: nowIso }),
      this.spondClient.getPosts({ max: maxResults }),
      this.spondClient.getChats(maxResults),
      this.resolveUserProfileId(),
      this.spondClient.getGroups()
    ]);

    const timeOf = (item: { timelineTimestamp?: string }) =>
      new Date(item.timelineTimestamp ?? 0).getTime();

    // An event enters the timeline when its invite went out (falling back to
    // when it takes place) — sorting on startTime alone floods the feed with
    // far-future recurring trainings. Entries dated in the future (scheduled
    // invites, distant events) aren't "new" yet and are dropped.
    const seenEventIds = new Set<string>();
    const eventItems = [...pastEvents, ...upcomingEvents]
      .filter(event => {
        if (seenEventIds.has(event.id)) return false;
        seenEventIds.add(event.id);
        return true;
      })
      .map(event => {
        const summary = this.createEventSummary(event, userProfileId);
        const timelineTimestamp = event.inviteTime ?? event.startTimestamp;
        return withTitlePreview({
          kind: 'event' as const,
          timelineTimestamp,
          timelineTimestampLocal: formatLocal(timelineTimestamp),
          ...summary
        }, summary.heading, summary.description);
      })
      .filter(item => item.timelineTimestamp && timeOf(item) <= nowMs);
    const postItems = posts.map(post => {
      const summary = this.createPostSummary(post, groups);
      return withTitlePreview({
        kind: 'post' as const,
        timelineTimestamp: post.timestamp,
        timelineTimestampLocal: formatLocal(post.timestamp),
        ...summary
      }, summary.title, summary.body);
    });
    const chatItems = chats
      .map(chat => {
        const summary = this.createChatSummary(chat, groups);
        const text = summary.lastMessage.text ?? '';
        return withTitlePreview({
          kind: 'chat' as const,
          timelineTimestamp: summary.lastMessage.timestamp,
          timelineTimestampLocal: formatLocal(summary.lastMessage.timestamp),
          chatId: summary.id,
          chatType: summary.type,
          groupId: summary.groupId,
          groupName: summary.groupName,
          unread: summary.unread,
          from: summary.lastMessage.from,
          text,
          type: summary.lastMessage.type,
          timestamp: summary.lastMessage.timestamp,
          timestampLocal: formatLocal(summary.lastMessage.timestamp)
        }, summary.groupName ?? summary.lastMessage.from, text);
      })
      .filter(item => item.timelineTimestamp);

    type TimelineItem = Record<string, unknown> & { kind: 'event' | 'post' | 'chat' | 'chat-message'; timelineTimestamp?: string };
    const allItems: TimelineItem[] = [...eventItems, ...postItems, ...chatItems];
    const merged = applyGroupFilter(allItems, groupFilter)
      .sort((a, b) => timeOf(b) - timeOf(a));
    if (collapseChats) {
      return merged.slice(0, maxResults);
    }

    // Full firehose: expand chats into individual messages — but only chats
    // whose lastMessage is inside the current top-maxResults window. A chat's
    // lastMessage is by definition its newest, so anything older than the
    // cutoff cannot contribute, and expansion only pushes the cutoff inward,
    // so a single pass is enough.
    const top = merged.slice(0, maxResults);
    const cutoff = top.length === maxResults ? timeOf(top[top.length - 1]) : 0;
    const recentChats = applyGroupFilter(chatItems, groupFilter).filter(item => timeOf(item) >= cutoff);
    const expansions = await Promise.all(recentChats.map(async item => {
      const messages = await this.spondClient.getChatMessages(item.chatId, maxResults);
      return messages
        .filter(msg => new Date(msg.timestamp).getTime() >= cutoff)
        .map(msg => withTitlePreview({
          kind: 'chat-message' as const,
          timelineTimestamp: msg.timestamp,
          timelineTimestampLocal: formatLocal(msg.timestamp),
          chatId: item.chatId,
          groupId: item.groupId,
          groupName: item.groupName,
          from: msg.user,
          // Always a string: image/attachment-only messages have no text (see type).
          text: msg.text ?? '',
          type: msg.type,
          timestamp: msg.timestamp,
          timestampLocal: formatLocal(msg.timestamp)
        }, item.groupName ?? msg.user, msg.text ?? ''));
    }));

    return [...merged.filter(item => item.kind !== 'chat'), ...expansions.flat()]
      .sort((a, b) => timeOf(b) - timeOf(a))
      .slice(0, maxResults);
  }

  async getPostsByGroup(groupName: string, maxResults: number = 50) {
    const posts = await this.spondClient.getPostsByGroup(groupName, maxResults);
    const groups = await this.spondClient.getGroups();
    return posts.map(post => this.createPostSummary(post, groups));
  }

  private async resolveGroupIdByName(groupName: string): Promise<string | undefined> {
    const groups = await this.spondClient.getGroups();
    return groups.find(g => g.name?.toLowerCase().includes(groupName.toLowerCase()))?.id;
  }

  // Fetches one more item than requested to detect whether more results exist
  // beyond `limit`, without changing the underlying method's return shape —
  // MCP tools use this to surface a truncation note without breaking the
  // existing bare-array response shape for the data itself.
  private async withTruncationCheck<T>(
    fetchWithLimit: (limit: number) => Promise<T[]>,
    limit: number
  ): Promise<{ items: T[]; truncated: boolean }> {
    const items = await fetchWithLimit(limit + 1);
    const truncated = items.length > limit;
    return { items: truncated ? items.slice(0, limit) : items, truncated };
  }

  private static readonly TRUNCATION_NOTE = 'More results are available than shown — increase maxResults, narrow your search, or use query to filter/project server-side.';

  async getAttachment(url: string, groupId: string, filePath: string) {
    return await this.spondClient.fetchAttachmentToFile(url, filePath, groupId);
  }

  async getGroupFiles(groupId: string) {
    return await this.spondClient.getGroupFiles(groupId);
  }

  async getGroupFile(fileUrl: string, groupId: string, filePath: string) {
    return await this.spondClient.fetchGroupFileToFile(fileUrl, filePath, groupId);
  }

  async getFileAsResource(url: string, groupId: string): Promise<{ resourceId: string; sizeBytes: number; contentType: string }> {
    const resourceId = generateResourceId(url);
    const rawPath = resolveResourcePath(this.getWorkspaceDir(), 'raw', resourceId);
    const message = await this.getAttachment(url, groupId, rawPath);
    const stats = await this.statResource(rawPath, message);
    await this.storeContentType(resourceId, stats.contentType);
    return { resourceId, ...stats };
  }

  private async statResource(rawPath: string, downloadMessage: string): Promise<{ sizeBytes: number; contentType: string }> {
    const stat = await fs.stat(rawPath);
    const contentTypeMatch = downloadMessage.match(/Content type: (.+)$/m);
    return { sizeBytes: stat.size, contentType: contentTypeMatch?.[1] ?? 'unknown' };
  }

  private async storeContentType(resourceId: string, contentType: string): Promise<void> {
    const metaPath = resolveResourcePath(this.getWorkspaceDir(), 'meta', resourceId);
    await fs.mkdir(dirname(metaPath), { recursive: true });
    await fs.writeFile(metaPath, JSON.stringify({ contentType }), 'utf-8');
  }

  private async getStoredContentType(resourceId: string): Promise<string> {
    const metaPath = resolveResourcePath(this.getWorkspaceDir(), 'meta', resourceId);
    try {
      const raw = await fs.readFile(metaPath, 'utf-8');
      return (JSON.parse(raw) as { contentType: string }).contentType;
    } catch {
      throw new CoreError(CoreErrorCode.InvalidParams, `Unknown resourceId: ${resourceId}. Call get_file first.`);
    }
  }

  async convertResourceToText(resourceId: string) {
    const contentType = await this.getStoredContentType(resourceId);
    const command = getConverterCommand(contentType);
    if (!command) {
      throw new CoreError(CoreErrorCode.InvalidParams,
        `Cannot convert content type "${contentType}" to text. Supported: PDF, DOCX, XLSX/XLS.`);
    }

    const converters: Record<string, (inputPath: string, outputPath: string) => Promise<string>> = {
      pdftotext: (inputPath, outputPath) => this.convertPdfToText(inputPath, outputPath),
      docx2txt: (inputPath, outputPath) => this.convertDocxToText(inputPath, outputPath),
      ssconvert: (inputPath, outputPath) => this.convertXlsxToText(inputPath, outputPath)
    };

    return this.runResourceConversion(resourceId, converters[command]);
  }

  private async runResourceConversion(
    resourceId: string,
    convert: (inputPath: string, outputPath: string) => Promise<string>
  ): Promise<{ resourceId: string; sizeBytes: number; lineCount: number; preview: string }> {
    const rawPath = resolveResourcePath(this.getWorkspaceDir(), 'raw', resourceId);
    const textPath = resolveResourcePath(this.getWorkspaceDir(), 'text', resourceId);

    try {
      await fs.access(rawPath);
    } catch {
      throw new CoreError(CoreErrorCode.InvalidParams, `Unknown resourceId: ${resourceId}. Call get_file first.`);
    }

    await fs.mkdir(dirname(textPath), { recursive: true });
    await convert(rawPath, textPath);
    const text = await fs.readFile(textPath, 'utf-8');
    const lineCount = text.length === 0 ? 0 : text.split('\n').length;

    return {
      resourceId,
      sizeBytes: Buffer.byteLength(text, 'utf-8'),
      lineCount,
      preview: text.slice(0, PREVIEW_MAX_CHARS)
    };
  }

  async searchResourceText(resourceId: string, searchTerm: string, maxMatches: number = 50): Promise<{ matches: { lineNumber: number; line: string }[]; totalMatches: number; truncated: boolean }> {
    const textPath = resolveResourcePath(this.getWorkspaceDir(), 'text', resourceId);

    let text: string;
    try {
      text = await fs.readFile(textPath, 'utf-8');
    } catch {
      throw new CoreError(CoreErrorCode.InvalidParams, `Unknown resourceId: ${resourceId}. Call convert_resource_to_text on this resource first.`);
    }

    const lowerTerm = searchTerm.toLowerCase();
    const allMatches = text
      .split('\n')
      .map((line, index) => ({ lineNumber: index + 1, line }))
      .filter(({ line }) => line.toLowerCase().includes(lowerTerm));

    return {
      matches: allMatches.slice(0, maxMatches),
      totalMatches: allMatches.length,
      truncated: allMatches.length > maxMatches
    };
  }

  /** Mark one post (any type) or chat as read, by id. */
  async markRead(id: string): Promise<MarkReadItem[]> {
    const [chats, groups] = await Promise.all([
      this.spondClient.getChats(MARK_READ_CHAT_SCAN_WINDOW),
      this.spondClient.getGroups()
    ]);
    const chat = chats.find(c => c.id === id);
    if (chat) {
      await this.spondClient.markChatRead(chat.id, chat.message?.msgNum ?? 0);
      return [this.chatMarkItem(chat, groups)];
    }
    const post = await this.spondClient.getPostById(id);
    if (post) {
      await this.spondClient.markPostsSeen([post.id]);
      return [this.postMarkItem(post, groups)];
    }
    throw new CoreError(CoreErrorCode.InvalidParams,
      `No post or chat with id ${id} (chats are searched among the ${MARK_READ_CHAT_SCAN_WINDOW} most recent).`);
  }

  /**
   * Mark every unread post (plain, poll, payment) and chat as read, optionally
   * limited by group. Chats without a group (DMs, club messages) are left out by
   * includeGroups and kept by excludeGroups. dryRun only lists them.
   */
  async markAllRead(options: GroupFilter & { dryRun?: boolean } = {}): Promise<MarkReadItem[]> {
    const postTypes: Array<'PLAIN' | 'POLL' | 'PAYMENT'> = ['PLAIN', 'POLL', 'PAYMENT'];
    const [chats, groups, ...postLists] = await Promise.all([
      this.spondClient.getChats(MARK_READ_CHAT_SCAN_WINDOW),
      this.spondClient.getGroups(),
      ...postTypes.map(type => this.spondClient.getPosts({ type, includeReadStatus: true, max: MARK_READ_SCAN_WINDOW }))
    ]);
    const filter: GroupFilter = { excludeGroups: options.excludeGroups, includeGroups: options.includeGroups };
    const groupNameOf = (groupId?: string) => groupId ? groups.find(g => g.id === groupId)?.name : undefined;

    const unreadPosts = applyGroupFilter(
      postLists.flat().filter(p => p.unread).map(p => ({ post: p, groupId: p.groupId, groupName: groupNameOf(p.groupId) })),
      filter
    ).map(x => x.post);
    const unreadChats = applyGroupFilter(
      chats.filter(c => c.unread).map(c => ({ chat: c, groupId: c.groupId, groupName: groupNameOf(c.groupId) })),
      filter
    ).map(x => x.chat);

    if (!options.dryRun) {
      await this.spondClient.markPostsSeen([...new Set(unreadPosts.map(p => p.id))]);
      for (const chat of unreadChats) {
        await this.spondClient.markChatRead(chat.id, chat.message?.msgNum ?? 0);
      }
    }

    return [
      ...unreadPosts.map(p => this.postMarkItem(p, groups)),
      ...unreadChats.map(c => this.chatMarkItem(c, groups))
    ];
  }

  private postMarkItem(post: SpondPost, groups: SpondGroup[]): MarkReadItem {
    return { kind: 'post', id: post.id, title: post.title ?? '', groupName: groups.find(g => g.id === post.groupId)?.name };
  }

  private chatMarkItem(chat: SpondChat, groups: SpondGroup[]): MarkReadItem {
    return {
      kind: 'chat',
      id: chat.id,
      title: chat.message?.text ?? '',
      groupName: chat.groupId ? groups.find(g => g.id === chat.groupId)?.name : undefined
    };
  }

  async commentOnEvent(eventId: string, text: string): Promise<SpondComment> {
    if (!text.trim()) throw new CoreError(CoreErrorCode.InvalidParams, 'A comment cannot be empty');
    return this.spondClient.addEventComment(eventId, text);
  }

  /**
   * Accept for `memberId`, or — when omitted — for the single member the caller
   * is guardian for in the event's group. Returns the memberId used.
   */
  async acceptEvent(eventId: string, memberId?: string): Promise<string> {
    const resolved = memberId ?? (await this.resolveEventMember(eventId)).memberId;
    try {
      await this.spondClient.sendEventResponse(eventId, resolved, true);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new CoreError(CoreErrorCode.InternalError,
        `Failed to accept event: ${describeEventResponseError(msg)}`);
    }
    return resolved;
  }

  /** The managed member an eventId-only accept/decline resolves to; errors on 0 or >1 candidates. */
  async resolveEventMember(eventId: string): Promise<EventMember> {
    const event = await this.spondClient.getEventById(eventId);
    if (!event) {
      throw new CoreError(CoreErrorCode.InvalidParams, `Event ${eventId} not found`);
    }
    const userProfileId = await this.resolveUserProfileId();
    const candidates = userProfileId ? resolveEventMembers(event, userProfileId) : [];
    if (candidates.length === 1) {
      return candidates[0];
    }
    if (candidates.length === 0) {
      throw new CoreError(CoreErrorCode.InvalidParams,
        `No member you are guardian for is in this event's group (${event.recipients?.group?.name ?? 'unknown group'}) — pass a memberId explicitly.`);
    }
    const list = candidates.map(c => `${c.firstName} (${c.memberId}, ${c.attendanceStatus})`).join(', ');
    throw new CoreError(CoreErrorCode.InvalidParams,
      `Several members you are guardian for are in this event's group — pass one memberId: ${list}`);
  }

  async declineEvent(eventId: string, memberId?: string): Promise<string> {
    const resolved = memberId ?? (await this.resolveEventMember(eventId)).memberId;
    try {
      await this.spondClient.sendEventResponse(eventId, resolved, false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new CoreError(CoreErrorCode.InternalError,
        `Failed to decline event: ${describeEventResponseError(msg)}`);
    }
    return resolved;
  }

  getToolDefinitions(): ToolDefinition[] {
    return [
      {
        name: 'get_events',
        description: 'Get Spond events with optional filtering parameters. No date filtering is applied by default — results can include old/past events. For "what\'s coming up" queries, use get_upcoming_events instead, or set minEndTimestamp/order here explicitly. Cancelled events may still be returned (the scheduled param does not reliably exclude them) — check registrationStatus for "cancelled" and read cancelledReason.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            includeComments: {
              type: 'boolean',
              description: 'Include comments in the response',
              default: true
            },
            includeHidden: {
              type: 'boolean',
              description: 'Include hidden events',
              default: false
            },
            addProfileInfo: {
              type: 'boolean',
              description: 'Include profile information',
              default: true
            },
            scheduled: {
              type: 'boolean',
              description: 'Only include scheduled events',
              default: true
            },
            order: {
              type: 'string',
              enum: ['asc', 'desc'],
              description: 'Sort order for events',
              default: 'asc'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of events to return',
              default: 20,
              minimum: 1,
              maximum: 100
            },
            needsResponse: {
              type: 'boolean',
              description: 'Only events that need a response: registrationStatus "open" AND a member you are guardian for is "unanswered"',
              default: false
            },
            excludeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Drop events from these groups (groupId exact, or groupName case-insensitive substring)'
            },
            includeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Keep only events from these groups (groupId exact, or groupName case-insensitive substring)'
            },
            minEndTimestamp: {
              type: 'string',
              description: 'Minimum end timestamp (ISO 8601 format)',
              format: 'date-time'
            },
            maxEndTimestamp: {
              type: 'string',
              description: 'Maximum end timestamp (ISO 8601 format)',
              format: 'date-time'
            },
            groupId: {
              type: 'string',
              description: 'Filter events by specific group ID'
            },
            groupName: {
              type: 'string',
              description: 'Filter events by group name (partial match) instead of groupId — resolves the group(s) matching this name and returns their events'
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it — use this instead of fetching everything when you only need a subset. Examples: "[?registrationStatus==\'open\'].heading" (titles of events open for registration), "[0:5].{heading: heading, startTime: startTime}" (compact projection of the first 5 events).'
            }
          }
        }
      },
      {
        name: 'get_event_by_id',
        description: 'Get a specific Spond event by its ID, with its comments. Each comment (and reply) carries fromName and, for a parent, guardianOf (the children in the group they are guardian for), resolved from the event\'s own members and owners; fromName is null for someone outside the event.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            eventId: {
              type: 'string',
              description: 'The unique ID of the event'
            },
            includeMembers: {
              type: 'boolean',
              description: 'Include member/participant information in the response',
              default: false
            }
          },
          required: ['eventId']
        }
      },
      {
        name: 'get_upcoming_events',
        description: 'Get upcoming Spond events (events ending in the future). Note: addProfileInfo defaults to false here, unlike get_events where it defaults to true.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            maxResults: {
              type: 'number',
              description: 'Maximum number of events to return',
              default: 20,
              minimum: 1,
              maximum: 100
            },
            addProfileInfo: {
              type: 'boolean',
              description: 'Include profile information',
              default: false
            },
            needsResponse: {
              type: 'boolean',
              description: 'Only events that actually need a response: registrationStatus "open" AND some member you are guardian for is "unanswered". Use this instead of counting unanswered events — most unanswered events are "pending" (invite not sent yet) and cannot be answered.',
              default: false
            },
            excludeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Drop events from these groups (groupId exact, or groupName case-insensitive substring)'
            },
            includeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Keep only events from these groups (groupId exact, or groupName case-insensitive substring)'
            }
          }
        }
      },
      {
        name: 'search_events',
        description: 'Search Spond events by keyword in title, description, or group name. Prefer search_all with a query for more powerful filtering/projection across both events and posts at once; this narrower tool remains for a simple single-type lookup.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            searchTerm: {
              type: 'string',
              description: 'Search term to look for in events'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of events to return',
              default: 50,
              minimum: 1,
              maximum: 100
            }
          },
          required: ['searchTerm']
        }
      },
      {
        name: 'get_posts',
        description: 'Get Spond posts/messages with optional filtering parameters. Defaults to only 5 results (maxResults) — set it explicitly for more.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['PLAIN', 'POLL', 'PAYMENT'],
              description: 'Type of posts to fetch',
              default: 'PLAIN'
            },
            includeComments: {
              type: 'boolean',
              description: 'Include comments in the response',
              default: true
            },
            includeReadStatus: {
              type: 'boolean',
              description: 'Include read status information',
              default: true
            },
            includeSeenCount: {
              type: 'boolean',
              description: 'Include seen count information',
              default: true
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of posts to return',
              default: 5,
              minimum: 1,
              maximum: 100
            },
            groupId: {
              type: 'string',
              description: 'Filter posts by specific group ID'
            },
            groupName: {
              type: 'string',
              description: 'Filter posts by group name (partial match) instead of groupId'
            },
            createdAfter: {
              type: 'string',
              description: 'Only include posts created after this timestamp (ISO 8601 format)',
              format: 'date-time'
            },
            createdBefore: {
              type: 'string',
              description: 'Only include posts created before this timestamp (ISO 8601 format)',
              format: 'date-time'
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Examples: "[?type==\'POLL\' && !poll.expired].{title: title, options: poll.options}" (open polls with their options), "[?unread].title" (titles of unread posts — note backticks around numeric literals, e.g. `0`).'
            }
          }
        }
      },
      {
        name: 'get_chats',
        description: 'Get recent Spond chat conversations (group chats and direct messages) with a preview of the last message and an unread flag — separate from get_posts, which covers group announcements/polls/payments, not chat. Use this to answer "any new messages?".',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            maxResults: {
              type: 'number',
              description: 'Maximum number of chats to return, most recently active first',
              default: 20,
              minimum: 1,
              maximum: 100
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Example: "[?unread]" (only chats with unread messages).'
            }
          }
        }
      },
      {
        name: 'get_chat_messages',
        description: 'Get the message history for one Spond chat conversation (its id comes from get_chats). Returns the most recent messages first.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            chatId: {
              type: 'string',
              description: 'The chat id, from get_chats'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of messages to return',
              default: 20,
              minimum: 1,
              maximum: 100
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Example: "[?type==\'TEXT\'].text" (just the text of text messages).'
            }
          },
          required: ['chatId']
        }
      },
      {
        name: 'get_post_by_id',
        description: 'Get a specific Spond post by its ID, with ownerName and its comments. Each comment (and reply) carries fromName and, for a parent, guardianOf, resolved from the members of the post\'s group; null when unknown.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            postId: {
              type: 'string',
              description: 'The unique ID of the post'
            }
          },
          required: ['postId']
        }
      },
      {
        name: 'search_posts',
        description: 'Search Spond posts by keyword in title, text, or group name. Prefer search_all with a query for more powerful filtering/projection across both events and posts at once; this narrower tool remains for a simple single-type lookup.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            searchTerm: {
              type: 'string',
              description: 'Search term to look for in posts'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of posts to return',
              default: 50,
              minimum: 1,
              maximum: 100
            }
          },
          required: ['searchTerm']
        }
      },
      {
        name: 'get_latest',
        description: 'One unified timeline: the newest items across events, posts (incl. polls and payment requests), and chats, merged and sorted newest first, each tagged with kind ("event", "post", "chat"). Chats collapse to one entry per conversation (its last message); set fullChats=true to expand recent conversations into individual messages (kind "chat-message"). Prefer this for "anything new?" sweeps — a posts-only check misses chat-only messages.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            maxResults: {
              type: 'number',
              description: 'Maximum number of combined timeline items to return',
              default: 50,
              minimum: 1,
              maximum: 100
            },
            excludeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Drop items from these groups (groupId exact, or groupName case-insensitive substring)'
            },
            includeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'Keep only items from these groups (groupId exact, or groupName case-insensitive substring)'
            },
            fullChats: {
              type: 'boolean',
              description: 'Expand recent chats into individual messages instead of one collapsed entry per conversation',
              default: false
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the timeline before returning it. Example: "[?kind==\'chat\']" (only chat activity).'
            }
          }
        }
      },
      {
        name: 'search_all',
        description: 'Search across everything at once — events, plain posts, polls, and payment requests — by keyword. Each result is tagged with kind ("event" or "post") so you can tell them apart.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            searchTerm: {
              type: 'string',
              description: 'Search term to look for'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of combined results to return',
              default: 20,
              minimum: 1,
              maximum: 100
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the combined event+post result before returning it — strongly recommended over fetching everything when you only need a subset. Examples: "[?kind==\'event\']" (only events from the combined results), "[].{kind: kind, name: heading || title}" (compact name across both kinds — note events use heading, posts use title).'
            }
          },
          required: ['searchTerm']
        }
      },
      {
        name: 'search_files',
        description: 'Search group files by filename, across all your groups by default (or one group with groupName). Spond has no unified search including files, so this is separate from search_all. Set content=true to also download and text-search inside PDF/DOCX file contents — this is much slower since every candidate file is downloaded and converted, so it is opt-in and requires pdftotext/docx2txt to be installed.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            searchTerm: {
              type: 'string',
              description: 'Search term to look for in filenames (and file contents if content=true)'
            },
            groupName: {
              type: 'string',
              description: 'Restrict the search to groups whose name contains this (optional — searches all groups if omitted)'
            },
            content: {
              type: 'boolean',
              description: 'Also search inside PDF/DOCX file contents, not just filenames. Slower — downloads and converts each candidate file.',
              default: false
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of results to return',
              default: 50,
              minimum: 1,
              maximum: 100
            },
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Examples: "[?matchType==\'content\']" (only results matched by file content, not filename), "[].{name: name, groupName: groupName}" (compact name/group projection).'
            }
          },
          required: ['searchTerm']
        }
      },
      {
        name: 'get_groups',
        description: 'Get all Spond groups that the user is a member of',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Examples: "[?activity==\'Football\'].name" (names of football groups), "[?memberCount > `20`]" (groups with more than 20 members — note backticks around numeric literals).'
            }
          }
        }
      },
      {
        name: 'get_my_members',
        description: 'List every member the caller is a guardian for, across all groups, with names and group names attached — the fast path to a memberId before accept_event/decline_event, instead of digging through get_event_by_id\'s recipients.group.members[].',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Optional JMESPath expression to filter/project the result before returning it. Example: "[?groupName==\'U12 Boys\']" (members in one group).'
            }
          }
        }
      },
      {
        name: 'get_file',
        description: 'Fetch a file from Spond using authenticated requests — either a post attachment or a group file, both use the same signed-URL mechanism. Downloads it into a server-side workspace and returns a resourceId — pass that resourceId to convert_resource_to_text to read its contents (the content type is auto-detected, no need to know which converter applies).',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL of the file to fetch (a post attachment URL or a group file URL)'
            },
            groupId: {
              type: 'string',
              description: 'The Spond group ID that owns this file (required for authentication)'
            }
          },
          required: ['url', 'groupId']
        }
      },
      {
        name: 'get_group_files',
        description: 'Get files from a specific Spond group',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            groupId: {
              type: 'string',
              description: 'The unique ID of the group to fetch files from'
            }
          },
          required: ['groupId']
        }
      },
      {
        name: 'convert_resource_to_text',
        description: 'Convert a previously downloaded file (via get_file) to plain text — auto-detects PDF (pdftotext), DOCX (docx2txt), or XLSX/XLS (ssconvert, CSV output) from the file\'s content type. Returns a preview and a lineCount — use search_resource_text on the same resourceId to find specific content instead of reading the whole document.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            resourceId: {
              type: 'string',
              description: 'The resourceId returned by get_file'
            }
          },
          required: ['resourceId']
        }
      },
      {
        name: 'search_resource_text',
        description: 'Search the converted text of a resource (from convert_resource_to_text) for a term, returning only matching lines instead of the whole document — use this instead of re-reading the full preview when looking for something specific.',
        annotations: READ_ONLY,
        inputSchema: {
          type: 'object',
          properties: {
            resourceId: {
              type: 'string',
              description: 'The resourceId returned by convert_resource_to_text'
            },
            searchTerm: {
              type: 'string',
              description: 'Term to search for (case-insensitive substring match)'
            },
            maxMatches: {
              type: 'number',
              description: 'Maximum number of matching lines to return',
              default: 50,
              minimum: 1,
              maximum: 500
            }
          },
          required: ['resourceId', 'searchTerm']
        }
      },
      {
        name: 'comment_on_event',
        description: 'Write a comment on a Spond event as the logged-in user. Everyone invited to the event sees it, so only post text the user asked for. Not idempotent: calling twice posts twice.',
        annotations: MUTATION,
        inputSchema: {
          type: 'object',
          properties: {
            eventId: {
              type: 'string',
              description: 'The unique ID of the event'
            },
            text: {
              type: 'string',
              description: 'The comment text'
            }
          },
          required: ['eventId', 'text']
        }
      },
      {
        name: 'accept_event',
        description: `Accept a Spond event. memberId is optional: when omitted, the single member you are guardian for in the event's group is used (error listing candidates if there are several — pick one from the event's "members" array). IMPORTANT: Check the event's registrationStatus first — ${REGISTRATION_STATUS_EXPLANATION}`,
        annotations: IDEMPOTENT_MUTATION,
        inputSchema: {
          type: 'object',
          properties: {
            eventId: {
              type: 'string',
              description: 'The unique ID of the event'
            },
            memberId: {
              type: 'string',
              description: 'Optional. The member ID to respond for — from the event summary\'s members[].memberId. Omit when you manage exactly one member in the group.'
            }
          },
          required: ['eventId']
        }
      },
      {
        name: 'decline_event',
        description: `Decline a Spond event. memberId is optional: when omitted, the single member you are guardian for in the event's group is used (error listing candidates if there are several — pick one from the event's "members" array). IMPORTANT: Check the event's registrationStatus first — ${REGISTRATION_STATUS_EXPLANATION}`,
        annotations: IDEMPOTENT_MUTATION,
        inputSchema: {
          type: 'object',
          properties: {
            eventId: {
              type: 'string',
              description: 'The unique ID of the event'
            },
            memberId: {
              type: 'string',
              description: 'Optional. The member ID to respond for — from the event summary\'s members[].memberId. Omit when you manage exactly one member in the group.'
            }
          },
          required: ['eventId']
        }
      },
      {
        name: 'mark_read',
        description: 'Mark Spond posts (plain, polls, payment requests) and chats (group chats, direct messages, club messages) as read — the same calls the web client makes when you open them. Pass `id` (a post id or chat id, e.g. from get_latest/get_posts/get_chats) for one item, or `all: true` for everything currently unread, optionally narrowed with includeGroups/excludeGroups. Chats without a group (DMs, club messages) are dropped by includeGroups and kept by excludeGroups. Use `dryRun: true` with `all` to see what would be marked first. Events have no read state for members and are not touched. Returns {count, dryRun, items:[{kind, id, title, groupName}]}.',
        annotations: IDEMPOTENT_MUTATION,
        inputSchema: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'A post id or chat id to mark as read'
            },
            all: {
              type: 'boolean',
              description: 'Mark every unread post and chat as read (ignored when id is given)'
            },
            excludeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'With all: skip items in these groups (groupId exact or groupName substring, case-insensitive)'
            },
            includeGroups: {
              type: 'array',
              items: { type: 'string' },
              description: 'With all: only items in these groups (groupId exact or groupName substring, case-insensitive)'
            },
            dryRun: {
              type: 'boolean',
              description: 'With all: list what would be marked without marking anything',
              default: false
            }
          }
        }
      }
    ];
  }

  getResourceDefinitions(): ResourceDefinition[] {
    return [
      {
        uri: 'spond://events/upcoming',
        mimeType: 'application/json',
        name: 'Upcoming Events',
        description: 'All upcoming Spond events'
      },
      {
        uri: 'spond://events/all',
        mimeType: 'application/json',
        name: 'All Events',
        description: 'All Spond events (up to 100)'
      },
      {
        uri: 'spond://posts/recent',
        mimeType: 'application/json',
        name: 'Recent Posts',
        description: 'Recent Spond posts/messages'
      },
      {
        uri: 'spond://posts/all',
        mimeType: 'application/json',
        name: 'All Posts',
        description: 'All Spond posts/messages (up to 50)'
      },
      {
        uri: 'spond://groups/all',
        mimeType: 'application/json',
        name: 'All Groups',
        description: 'All Spond groups the user is a member of'
      }
    ];
  }

  async processToolCall(toolName: string, params: any): Promise<ToolCallResult> {
    try {
      switch (toolName) {
        case 'get_events': {
          const { query, groupName, maxResults, needsResponse, excludeGroups, includeGroups, ...rest } = params as SpondEventsQueryParams & { query?: string; groupName?: string; maxResults?: number; needsResponse?: boolean; excludeGroups?: string[]; includeGroups?: string[] };
          const limit = maxResults ?? 20;
          const filter: EventFilter = { needsResponse, excludeGroups, includeGroups };
          const { items, truncated } = groupName
            ? await this.withTruncationCheck(async scanLimit => applyEventFilter(await this.getEventsByGroup(groupName, scanLimit, rest), filter), limit)
            : await this.withTruncationCheck(scanLimit => this.getEvents({ ...rest, max: scanLimit }, filter), limit);
          return {
            data: applyQuery(items, query),
            type: ToolCallResultType.Success,
            ...(truncated ? { note: SpondCore.TRUNCATION_NOTE } : {})
          };
        }

        case 'get_event_by_id': {
          const { eventId, includeMembers = false } = params as { 
            eventId: string; 
            includeMembers?: boolean; 
          };
          requireParams(params, 'eventId');
          
          const event = await this.getEventById(eventId, includeMembers);
          return {
            data: event,
            type: event ? ToolCallResultType.Success : ToolCallResultType.NotFound
          };
        }

        case 'get_upcoming_events': {
          const { maxResults = 20, addProfileInfo = false, needsResponse = false, excludeGroups, includeGroups } = params as { 
            maxResults?: number; 
            addProfileInfo?: boolean; 
            needsResponse?: boolean;
            excludeGroups?: string[];
            includeGroups?: string[];
          };
          return {
            data: await this.getUpcomingEvents(maxResults, addProfileInfo, { needsResponse, excludeGroups, includeGroups }),
            type: ToolCallResultType.Success
          };
        }

        case 'search_events': {
          const { searchTerm, maxResults = 50 } = params as {
            searchTerm: string;
            maxResults?: number;
          };
          requireParams(params, 'searchTerm');
          requireString(params, 'searchTerm');
          validateMaxResults(params, 'maxResults', 1, 100);
          return {
            data: await this.searchEvents(searchTerm, maxResults),
            type: ToolCallResultType.Success
          };
        }

        case 'get_posts': {
          const { query, groupName, maxResults, ...rest } = params as SpondPostsQueryParams & { query?: string; groupName?: string; maxResults?: number };
          const limit = maxResults ?? 5;
          if (groupName) {
            const groupId = await this.resolveGroupIdByName(groupName);
            if (!groupId) {
              return { data: applyQuery([], query), type: ToolCallResultType.Success };
            }
            rest.groupId = groupId;
          }
          const { items, truncated } = await this.withTruncationCheck(scanLimit => this.getPosts({ ...rest, max: scanLimit }), limit);
          return {
            data: applyQuery(items, query),
            type: ToolCallResultType.Success,
            ...(truncated ? { note: SpondCore.TRUNCATION_NOTE } : {})
          };
        }

        case 'get_post_by_id': {
          const { postId } = params as { postId: string };
          requireParams(params, 'postId');
          const post = await this.getPostById(postId);
          return {
            data: post,
            type: post ? ToolCallResultType.Success : ToolCallResultType.NotFound
          };
        }

        case 'get_chats': {
          const { query, maxResults = 20 } = params as { query?: string; maxResults?: number };
          validateMaxResults(params, 'maxResults', 1, 100);
          return {
            data: applyQuery(await this.getChats(maxResults), query),
            type: ToolCallResultType.Success
          };
        }

        case 'get_chat_messages': {
          const { chatId, query, maxResults = 20 } = params as { chatId: string; query?: string; maxResults?: number };
          requireParams(params, 'chatId');
          validateMaxResults(params, 'maxResults', 1, 100);
          return {
            data: applyQuery(await this.getChatMessages(chatId, maxResults), query),
            type: ToolCallResultType.Success
          };
        }

        case 'search_posts': {
          const { searchTerm, maxResults = 50 } = params as {
            searchTerm: string;
            maxResults?: number;
          };
          requireParams(params, 'searchTerm');
          requireString(params, 'searchTerm');
          validateMaxResults(params, 'maxResults', 1, 100);
          return {
            data: await this.searchPosts(searchTerm, maxResults),
            type: ToolCallResultType.Success
          };
        }

        case 'get_latest': {
          const { maxResults = 50, fullChats = false, query, excludeGroups, includeGroups } = params as {
            maxResults?: number;
            fullChats?: boolean;
            query?: string;
            excludeGroups?: string[];
            includeGroups?: string[];
          };
          validateMaxResults(params, 'maxResults', 1, 100);
          const { items, truncated } = await this.withTruncationCheck(
            scanLimit => this.getLatest(scanLimit, { collapseChats: !fullChats, excludeGroups, includeGroups }),
            maxResults
          );
          return {
            data: applyQuery(items, query),
            type: ToolCallResultType.Success,
            ...(truncated ? { note: SpondCore.TRUNCATION_NOTE } : {})
          };
        }

        case 'search_all': {
          const { searchTerm, maxResults = 20, query } = params as {
            searchTerm: string;
            maxResults?: number;
            query?: string;
          };
          requireParams(params, 'searchTerm');
          requireString(params, 'searchTerm');
          validateMaxResults(params, 'maxResults', 1, 100);
          const { items, truncated } = await this.withTruncationCheck(scanLimit => this.searchAll(searchTerm, scanLimit), maxResults);
          return {
            data: applyQuery(items, query),
            type: ToolCallResultType.Success,
            ...(truncated ? { note: SpondCore.TRUNCATION_NOTE } : {})
          };
        }

        case 'search_files': {
          const { searchTerm, groupName, content = false, maxResults = 50, query } = params as {
            searchTerm: string;
            groupName?: string;
            content?: boolean;
            maxResults?: number;
            query?: string;
          };
          requireParams(params, 'searchTerm');
          const { items, truncated } = await this.withTruncationCheck(
            scanLimit => this.searchFiles(searchTerm, { groupName, content }, scanLimit),
            maxResults
          );
          return {
            data: applyQuery(items, query),
            type: ToolCallResultType.Success,
            ...(truncated ? { note: SpondCore.TRUNCATION_NOTE } : {})
          };
        }

        case 'get_groups': {
          const { query } = params as { query?: string };
          return {
            data: applyQuery(await this.getGroups(), query),
            type: ToolCallResultType.Success
          };
        }

        case 'get_my_members': {
          const { query } = params as { query?: string };
          return {
            data: applyQuery(await this.getMyMembers(), query),
            type: ToolCallResultType.Success
          };
        }

        case 'get_file': {
          const { url, groupId } = params as {
            url: string;
            groupId: string;
          };
          requireParams(params, 'url', 'groupId');
          return {
            data: await this.getFileAsResource(url, groupId),
            type: ToolCallResultType.Success
          };
        }

        case 'get_group_files': {
          const { groupId } = params as {
            groupId: string;
          };
          requireParams(params, 'groupId');
          return {
            data: await this.getGroupFiles(groupId),
            type: ToolCallResultType.Success
          };
        }

        case 'convert_resource_to_text': {
          const { resourceId } = params as { resourceId: string };
          requireParams(params, 'resourceId');
          return {
            data: await this.convertResourceToText(resourceId),
            type: ToolCallResultType.Success
          };
        }

        case 'search_resource_text': {
          const { resourceId, searchTerm, maxMatches = 50 } = params as {
            resourceId: string;
            searchTerm: string;
            maxMatches?: number;
          };
          requireParams(params, 'resourceId', 'searchTerm');
          return {
            data: await this.searchResourceText(resourceId, searchTerm, maxMatches),
            type: ToolCallResultType.Success
          };
        }

        case 'comment_on_event': {
          const { eventId, text } = params as { eventId: string; text: string };
          requireParams(params, 'eventId', 'text');
          return { data: await this.commentOnEvent(eventId, text), type: ToolCallResultType.Success };
        }
        case 'accept_event': {
          const { eventId, memberId } = params as { eventId: string; memberId?: string };
          requireParams(params, 'eventId');
          const member = memberId ? undefined : await this.resolveEventMember(eventId);
          const used = await this.acceptEvent(eventId, memberId ?? member!.memberId);
          return {
            data: { message: `Event ${eventId} accepted for member ${used}${member ? ` (${member.firstName})` : ''}` },
            type: ToolCallResultType.Success
          };
        }

        case 'decline_event': {
          const { eventId, memberId } = params as { eventId: string; memberId?: string };
          requireParams(params, 'eventId');
          const member = memberId ? undefined : await this.resolveEventMember(eventId);
          const used = await this.declineEvent(eventId, memberId ?? member!.memberId);
          return {
            data: { message: `Event ${eventId} declined for member ${used}${member ? ` (${member.firstName})` : ''}` },
            type: ToolCallResultType.Success
          };
        }

        case 'mark_read': {
          const { id, all, excludeGroups, includeGroups, dryRun = false } = params as {
            id?: string; all?: boolean; excludeGroups?: string[]; includeGroups?: string[]; dryRun?: boolean;
          };
          if (!id && !all) {
            throw new CoreError(CoreErrorCode.InvalidParams, 'Pass either id or all: true');
          }
          const items = id
            ? await this.markRead(id)
            : await this.markAllRead({ excludeGroups, includeGroups, dryRun });
          return {
            data: { count: items.length, dryRun: !id && dryRun, items },
            type: ToolCallResultType.Success
          };
        }

        default:
          throw new CoreError(CoreErrorCode.MethodNotFound, `Unknown tool: ${toolName}`);
      }
    } catch (error) {
      if (error instanceof CoreError) {
        throw error;
      }
      
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new CoreError(CoreErrorCode.InternalError, `Tool execution failed: ${errorMessage}`);
    }
  }

  async processResourceRead(uri: string) {
    try {
      switch (uri) {
        case 'spond://events/upcoming': {
          const events = await this.spondClient.getUpcomingEvents(50, false);
          const userProfileId = await this.resolveUserProfileId();
          const eventSummaries = events.map(event => this.createEventSummary(event, userProfileId));
          return {
            data: eventSummaries,
            uri,
          };
        }

        case 'spond://events/all': {
          const events = await this.spondClient.getEvents({ max: 100 });
          const userProfileId = await this.resolveUserProfileId();
          const eventSummaries = events.map(event => this.createEventSummary(event, userProfileId));
          return {
            data: eventSummaries,
            uri,
          };
        }

        case 'spond://posts/recent': {
          const posts = await this.spondClient.getPosts({ max: 10 });
          const groups = await this.spondClient.getGroups();
          const postSummaries = posts.map(post => this.createPostSummary(post, groups));
          return {
            data: postSummaries,
            uri,
          };
        }

        case 'spond://posts/all': {
          const posts = await this.spondClient.getPosts({ max: 50 });
          const groups = await this.spondClient.getGroups();
          const postSummaries = posts.map(post => this.createPostSummary(post, groups));
          return {
            data: postSummaries,
            uri,
          };
        }

        case 'spond://groups/all': {
          const groups = await this.spondClient.getGroups();
          return {
            data: groups,
            uri,
          };
        }

        default:
          throw new CoreError(CoreErrorCode.InvalidParams, `Unknown resource: ${uri}`);
      }
    } catch (error) {
      if (error instanceof CoreError) {
        throw error;
      }
      
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new CoreError(CoreErrorCode.InternalError, `Resource read failed: ${errorMessage}`);
    }
  }

  private async resolveUserProfileId(): Promise<string | undefined> {
    try {
      return await this.spondClient.getCurrentUserProfileId();
    } catch {
      return undefined;
    }
  }

  private createEventSummary(event: SpondEvent, userProfileId?: string) {
    if (!event) {
      throw new Error('Event is undefined or null');
    }

    // Members the caller is guardian for, with each one's own response, read
    // from the event payload itself (authoritative per event, no cache).
    const members: EventMember[] = userProfileId && event.responses ? resolveEventMembers(event, userProfileId) : [];
    const childAttendanceStatus: AttendanceStatus | undefined = aggregateAttendanceStatus(members);

    const registrationStatus = calculateRegistrationStatus(event);
    
    const summary = {
      id: event.id || 'unknown-id',
      heading: event.heading || 'Unknown Event',
      groupName: event.recipients?.group?.name || 'Unknown Group',
      groupId: event.recipients?.group?.id || 'unknown',
      startTime: event.startTimestamp || 'unknown',
      startTimeLocal: formatLocal(event.startTimestamp),
      endTime: event.endTimestamp || 'unknown', 
      endTimeLocal: formatLocal(event.endTimestamp),
      location: event.location?.feature || event.location?.address || 'Not specified',
      description: event.description?.length > 50 ? event.description.substring(0, 50) + '...' : (event.description || 'No description'),
      registrationStatus,
      inviteTime: event.inviteTime,
      members,
      needsResponse: eventNeedsResponse(registrationStatus, members),
      ...(event.cancelled ? { cancelledReason: event.cancelledReason } : {})
    };

    if (childAttendanceStatus !== undefined) {
      return { ...summary, attendanceStatus: childAttendanceStatus };
    }
    
    return summary;
  }

  private createChatSummary(chat: SpondChat, groups: SpondGroup[]) {
    if (!chat) {
      throw new Error('Chat is undefined or null');
    }

    const group = chat.groupId ? groups.find(g => g.id === chat.groupId) : undefined;

    return {
      id: chat.id,
      type: chat.type,
      groupId: chat.groupId,
      groupName: group?.name,
      participantCount: chat.participants?.length ?? 0,
      unread: chat.unread,
      muted: chat.muted,
      lastMessage: {
        from: chat.message?.user,
        text: chat.message?.text,
        type: chat.message?.type,
        timestamp: chat.message?.timestamp
      }
    };
  }

  private createPostSummary(post: SpondPost, groups: SpondGroup[]) {
    if (!post) {
      throw new Error('Post is undefined or null');
    }

    const group = groups.find(g => g.id === post.groupId);
    const title = post.title ?? post.poll?.question ?? post.clubPayment?.title;
    const body = post.body ?? post.poll?.description;

    const summary: Record<string, unknown> = {
      id: post.id,
      title,
      groupName: group?.name || 'Unknown Group',
      groupId: post.groupId,
      timestamp: post.timestamp,
      timestampLocal: formatLocal(post.timestamp),
      ownerId: post.ownerId,
      body: body && body.length > 100 ? body.substring(0, 100) + '...' : body,
      type: post.type,
      commentCount: post.comments?.length || 0,
      seenCount: post.seenCount || 0,
      unread: post.unread
    };

    if (post.poll) {
      summary.poll = {
        dueBy: post.poll.dueBy,
        expired: post.poll.expired,
        multipleChoice: post.poll.multipleChoice,
        options: post.poll.options.map(option => ({ text: option.text, voteCount: option.votes.length }))
      };
    }

    if (post.clubPayment) {
      summary.payment = {
        status: post.clubPayment.status,
        amountFormatted: post.clubPayment.amountFormatted,
        dueTimestamp: post.dueTimestamp
      };
    }

    return summary;
  }

  private createGroupSummary(group: SpondGroup) {
    if (!group) {
      throw new Error('Group is undefined or null');
    }
    return {
      id: group.id,
      name: group.name,
      activity: group.activity || 'Not specified',
      memberCount: group.members?.length || 0,
      createdTime: group.createdTime,
      contactPerson: group.contactPerson ? 
        `${group.contactPerson.firstName} ${group.contactPerson.lastName}` : 
        'Not specified',
      imageUrl: group.imageUrl
    };
  }

  async convertPdfToText(inputPath: string, outputPath: string): Promise<string> {
    return convertFileToText('pdftotext', 'PDF', inputPath, outputPath, 'Make sure pdftotext is installed (usually part of poppler-utils package).');
  }

  async convertDocxToText(inputPath: string, outputPath: string): Promise<string> {
    return convertFileToText('docx2txt', 'DOCX', inputPath, outputPath, 'Make sure docx2txt is installed.');
  }

  async convertXlsxToText(inputPath: string, outputPath: string): Promise<string> {
    return convertFileToText('ssconvert', 'XLSX', inputPath, outputPath, 'Make sure ssconvert is installed (part of the gnumeric package).', ['--export-type=Gnumeric_stf:stf_csv']);
  }

  async searchFiles(
    searchTerm: string,
    options: { groupName?: string; content?: boolean } = {},
    maxResults: number = 50
  ): Promise<FileSearchResult[]> {
    const allGroups = await this.spondClient.getGroups();
    const groups = options.groupName
      ? allGroups.filter(g => g.name?.toLowerCase().includes(options.groupName!.toLowerCase()))
      : allGroups;

    const results: FileSearchResult[] = [];

    for (const group of groups) {
      const listing = await this.spondClient.getGroupFiles(group.id);
      const resources: FileResource[] = listing?.resources ?? [];

      for (const resource of resources) {
        if (results.length >= maxResults) break;

        if (matchesFilename(resource.name, searchTerm)) {
          results.push(this.toFileSearchResult(resource, group, 'filename'));
          continue;
        }

        if (options.content && isContentSearchable(resource.mediaType)) {
          const text = await this.spondClient.extractFileText(resource, group.id);
          if (text && text.toLowerCase().includes(searchTerm.toLowerCase())) {
            results.push(this.toFileSearchResult(resource, group, 'content'));
          }
        }
      }

      if (results.length >= maxResults) break;
    }

    return results.slice(0, maxResults);
  }

  private toFileSearchResult(resource: FileResource, group: SpondGroup, matchType: 'filename' | 'content'): FileSearchResult {
    return {
      matchType,
      id: resource.id,
      name: resource.name,
      type: resource.type,
      url: resource.url,
      groupId: group.id,
      groupName: group.name
    };
  }
}