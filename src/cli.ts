#!/usr/bin/env node

import { spawn } from 'child_process';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { parseArgs, isHelpFlag, extractGlobalOptions, USAGE, CliCommand } from './cli-args.js';
import { setTimeZone } from './local-time.js';
import { SpondCore, CoreError } from './spond-core.js';
import { REGISTRATION_STATUS_EXPLANATION } from './domain-types.js';
import { getTokenWithFileFallback, readStoredTokens, tokensFile, setConfigDir } from './token-config.js';
import { buildSpondClient } from './client-factory.js';
import { performBrowserLogin, performPasswordLogin, performTokenRefresh, ensureTokenFileFresh } from './login.js';
import { promptText, promptPassword } from './prompt.js';
import { readMembersCache, writeMembersCache, membersEqual, isCacheFresh, membersCacheFile } from './members-cache.js';

const AGENT_HELP = `\
Spond CLI - Agent Guide

Output: every command prints JSON to stdout on success. Errors go to
stderr and the process exits non-zero.

Times: all timestamps are UTC (Z); use the *Local twins (startTimeLocal,
timestampLocal, ...) when reporting to humans. Zone: --tz > $SPOND_TZ >
system. Search covers past and upcoming events (200 each side of now).

Auth: reads SPOND_TOKEN, falling back to ~/.config/spond/tokens.json
(access + refresh token in one file; --config-dir <dir> or
SPOND_CONFIG_DIR picks another dir = another independent login).
Run 'spond-mcli login' to populate that file via
email/password (from SPOND_USERNAME/SPOND_PASSWORD, or an interactive
prompt), or 'spond-mcli login --browser' for 2FA accounts. Set
SPOND_TOKEN="mock-data" for mock data instead.
The token file is refreshed automatically before it expires (using the
refresh token saved by 'spond-mcli login'), so you shouldn't normally
see a token-expired error. If you do (e.g. the refresh token itself
expired after ~3 months), run 'spond-mcli refresh', or 'spond-mcli
login' again if that also fails.

What's new: spond-mcli latest [--max <n>] is one unified timeline of the
newest events, posts, and chats, sorted newest first and tagged with
kind. Chats collapse to one entry per conversation; --full-chats
expands recent conversations into individual messages. Prefer this for
"anything new?" sweeps — it can't miss chat-only messages the way a
posts-only check does.

Search: spond-mcli search <term> searches everything at once — events,
plain posts, polls, and payment requests — tagging each result with
kind ("event" or "post"). Prefer it over search-events/search-posts
unless you specifically only want one type.

File search is separate (Spond has no unified search including files):
spond-mcli search-files <term> [--group <name>] [--content]
Matches filenames across all your groups by default. Add --content to
also download and text-search inside PDF/DOCX files — slower, opt-in,
requires pdftotext/docx2txt.

Chats/messages are also separate (not covered by search or search-files
— they're Spond's own "Messages" feature, group chats and DMs, distinct
from posts): spond-mcli chats [--max <n>] lists recent conversations
with a last-message preview and unread flag; spond-mcli chat-messages
<chatId> [--max <n>] gets one conversation's message history.

Mark as read (this changes the account — the user's unread markers are
theirs, so ask before clearing them): spond-mcli mark-read <itemId>
marks one post or chat (id from latest/posts/chats).
spond-mcli mark-read --all [--dry-run] [--exclude-group <g>]...
[--include-group <g>]... marks every unread post (plain, poll, payment)
and chat (group, DM, club message); run --dry-run first to list them.
Chats without a group are dropped by --include-group, kept by
--exclude-group. Events have no member read state and are not touched.

Accept/decline an event:
  1. spond-mcli upcoming
  2. Check that event's registrationStatus. ${REGISTRATION_STATUS_EXPLANATION}
  3. spond-mcli my-members (memberIds for everyone you're a guardian for,
     across all groups), or spond-mcli event <eventId> --include-members
     to look at just that event's recipients.group.members[]
     (memberId differs per group).
  4. spond-mcli accept-event <eventId> <memberId>
     spond-mcli decline-event <eventId> <memberId>

MCP server: run 'spond-mcli mcp' to start it over stdio.

Run 'spond-mcli --help' for the full command and flag reference.
`;

type ApiCommand = Exclude<CliCommand, { command: 'login' } | { command: 'refresh' } | { command: 'agentHelp' } | { command: 'mcp' } | { command: 'myMembers' }>;

async function executeCommand(core: SpondCore, cmd: ApiCommand): Promise<{ data: unknown; notFound?: boolean }> {
  switch (cmd.command) {
    case 'getEvents':
      return { data: await core.getEvents(cmd.params, { needsResponse: cmd.needsResponse, excludeGroups: cmd.excludeGroups, includeGroups: cmd.includeGroups }) };
    case 'getEventById': {
      const event = await core.getEventById(cmd.eventId, cmd.includeMembers);
      return { data: event, notFound: !event };
    }
    case 'getUpcomingEvents':
      return { data: await core.getUpcomingEvents(cmd.maxResults, false, { needsResponse: cmd.needsResponse, excludeGroups: cmd.excludeGroups, includeGroups: cmd.includeGroups }) };
    case 'searchEvents':
      return { data: await core.searchEvents(cmd.searchTerm, cmd.maxResults) };
    case 'searchAll':
      return { data: await core.searchAll(cmd.searchTerm, cmd.maxResults) };
    case 'getLatest':
      return { data: await core.getLatest(cmd.maxResults, { collapseChats: !cmd.fullChats, excludeGroups: cmd.excludeGroups, includeGroups: cmd.includeGroups }) };
    case 'searchFiles':
      return { data: await core.searchFiles(cmd.searchTerm, { groupName: cmd.groupName, content: cmd.content }, cmd.maxResults) };
    case 'getEventsByGroup':
      return { data: await core.getEventsByGroup(cmd.groupName, cmd.maxResults) };
    case 'getPosts':
      return { data: await core.getPosts(cmd.params) };
    case 'getPostById': {
      const post = await core.getPostById(cmd.postId);
      return { data: post, notFound: !post };
    }
    case 'searchPosts':
      return { data: await core.searchPosts(cmd.searchTerm, cmd.maxResults) };
    case 'getPostsByGroup':
      return { data: await core.getPostsByGroup(cmd.groupName, cmd.maxResults) };
    case 'getChats':
      return { data: await core.getChats(cmd.maxResults) };
    case 'getChatMessages':
      return { data: await core.getChatMessages(cmd.chatId, cmd.maxResults) };
    case 'getGroups':
      return { data: await core.getGroups() };
    case 'getGroupFiles':
      return { data: await core.getGroupFiles(cmd.groupId) };
    case 'getGroupFile':
      return { data: { message: await core.getGroupFile(cmd.fileUrl, cmd.groupId, cmd.filePath) } };
    case 'getAttachment':
      return { data: { message: await core.getAttachment(cmd.url, cmd.groupId, cmd.filePath) } };
    case 'acceptEvent': {
      const memberId = await core.acceptEvent(cmd.eventId, cmd.memberId);
      return { data: { message: `Event ${cmd.eventId} accepted for member ${memberId}` } };
    }
    case 'declineEvent': {
      const memberId = await core.declineEvent(cmd.eventId, cmd.memberId);
      return { data: { message: `Event ${cmd.eventId} declined for member ${memberId}` } };
    }
    case 'commentOnEvent':
      return { data: await core.commentOnEvent(cmd.eventId, cmd.text) };
    case 'markRead': {
      const items = await core.markRead(cmd.id);
      return { data: { count: items.length, dryRun: false, items } };
    }
    case 'markAllRead': {
      const items = await core.markAllRead({ dryRun: cmd.dryRun, excludeGroups: cmd.excludeGroups, includeGroups: cmd.includeGroups });
      return { data: { count: items.length, dryRun: cmd.dryRun, items } };
    }
    case 'convertPdfToText':
      return { data: { message: await core.convertPdfToText(cmd.inputPath, cmd.outputPath) } };
    case 'convertDocxToText':
      return { data: { message: await core.convertDocxToText(cmd.inputPath, cmd.outputPath) } };
    case 'convertXlsxToText':
      return { data: { message: await core.convertXlsxToText(cmd.inputPath, cmd.outputPath) } };
  }
}

async function main(): Promise<void> {
  let argv = process.argv.slice(2);
  try {
    const extracted = extractGlobalOptions(argv);
    argv = extracted.argv;
    if (extracted.configDir) setConfigDir(extracted.configDir);
    if (extracted.timeZone) setTimeZone(extracted.timeZone);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }

  if (isHelpFlag(argv)) {
    console.log(USAGE);
    return;
  }

  const parsed = parseArgs(argv);
  if (!parsed) {
    console.error(USAGE);
    process.exit(1);
  }

  if (parsed.command === 'agentHelp') {
    console.log(AGENT_HELP);
    return;
  }

  if (parsed.command === 'mcp') {
    if (parsed.http) {
      const { startHttpServer } = await import('./http-server.js');
      const port = parsed.port ?? (Number(process.env.PORT) || 8080);
      await startHttpServer(port);
      return;
    }

    const indexJsPath = join(dirname(fileURLToPath(import.meta.url)), 'index.js');
    const child = spawn(process.execPath, [indexJsPath], { stdio: 'inherit' });
    const exitCode = await new Promise<number>((resolve) => {
      child.on('exit', (code) => resolve(code ?? 1));
    });
    process.exit(exitCode);
  }

  if (parsed.command === 'login') {
    try {
      if (parsed.browser) {
        await performBrowserLogin();
      } else {
        const email = parsed.username || process.env.SPOND_USERNAME || await promptText('Spond email: ');
        const password = parsed.passwordFile
          ? readFileSync(parsed.passwordFile, 'utf-8').trim()
          : process.env.SPOND_PASSWORD || await promptPassword('Spond password: ');
        await performPasswordLogin(email, password);
      }
    } catch (error) {
      console.error(`Login failed: ${(error as Error).message}`);
      process.exit(1);
    }
    return;
  }

  if (parsed.command === 'refresh') {
    try {
      const stored = readStoredTokens();
      if (!stored?.refreshToken) {
        throw new Error(`No refresh token found in ${tokensFile()}. Run 'spond-mcli login' first.`);
      }
      await performTokenRefresh(stored.refreshToken);
    } catch (error) {
      console.error(`Refresh failed: ${(error as Error).message}`);
      process.exit(1);
    }
    return;
  }

  await ensureTokenFileFresh();
  const config = getTokenWithFileFallback();
  const client = buildSpondClient(config.token, config.fetchFn);

  const core = new SpondCore(client);

  if (parsed.command === 'myMembers') {
    try {
      const cached = readMembersCache();
      let members = cached?.members;

      if (!isCacheFresh(cached)) {
        members = await core.getMyMembers();
        const changed = !cached || !membersEqual(cached.members, members);
        writeMembersCache(members); // always refresh fetchedAt, resetting the TTL window
        if (changed) {
          console.error(`Members cache updated: ${membersCacheFile()}`);
        }
      }

      console.log(JSON.stringify(members, null, 2));
    } catch (error) {
      if (error instanceof CoreError) {
        console.error(`Error: ${error.message}`);
        process.exit(1);
      }
      throw error;
    }
    return;
  }

  try {
    const result = await executeCommand(core, parsed as ApiCommand);
    if (result.notFound) {
      console.error('Not found');
      process.exit(1);
    }
    console.log(JSON.stringify(result.data, null, 2));
  } catch (error) {
    if (error instanceof CoreError) {
      console.error(`Error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
