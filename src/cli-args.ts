import docopt from 'docopt';
import { SpondEventsQueryParams, SpondPostsQueryParams } from './domain-types.js';

export type CliCommand =
  | { command: 'getEvents'; params: SpondEventsQueryParams; needsResponse?: boolean; excludeGroups?: string[]; includeGroups?: string[] }
  | { command: 'getEventById'; eventId: string; includeMembers: boolean }
  | { command: 'getUpcomingEvents'; maxResults?: number; needsResponse?: boolean; excludeGroups?: string[]; includeGroups?: string[] }
  | { command: 'searchEvents'; searchTerm: string; maxResults?: number }
  | { command: 'searchAll'; searchTerm: string; maxResults?: number }
  | { command: 'getLatest'; maxResults?: number; fullChats: boolean; excludeGroups?: string[]; includeGroups?: string[] }
  | { command: 'searchFiles'; searchTerm: string; groupName?: string; content: boolean; maxResults?: number }
  | { command: 'getEventsByGroup'; groupName: string; maxResults?: number }
  | { command: 'getPosts'; params: SpondPostsQueryParams }
  | { command: 'getPostById'; postId: string }
  | { command: 'searchPosts'; searchTerm: string; maxResults?: number }
  | { command: 'getPostsByGroup'; groupName: string; maxResults?: number }
  | { command: 'getChats'; maxResults?: number }
  | { command: 'getChatMessages'; chatId: string; maxResults?: number }
  | { command: 'getGroups' }
  | { command: 'getGroupFiles'; groupId: string }
  | { command: 'getGroupFile'; fileUrl: string; groupId: string; filePath: string }
  | { command: 'getAttachment'; url: string; groupId: string; filePath: string }
  | { command: 'acceptEvent'; eventId: string; memberId?: string }
  | { command: 'commentOnEvent'; eventId: string; text: string }
  | { command: 'declineEvent'; eventId: string; memberId?: string }
  | { command: 'markRead'; id: string }
  | { command: 'markAllRead'; dryRun: boolean; excludeGroups?: string[]; includeGroups?: string[] }
  | { command: 'convertPdfToText'; inputPath: string; outputPath: string }
  | { command: 'convertDocxToText'; inputPath: string; outputPath: string }
  | { command: 'convertXlsxToText'; inputPath: string; outputPath: string }
  | { command: 'login'; browser: boolean; username?: string; passwordFile?: string }
  | { command: 'refresh' }
  | { command: 'agentHelp' }
  | { command: 'mcp'; http: boolean; port?: number }
  | { command: 'myMembers' };

const USAGE = `\
Spond CLI - Command line interface for the Spond API.

Usage:
  spond-mcli latest [--max <n>] [--full-chats] [--exclude-group <g>]... [--include-group <g>]...
  spond-mcli search <searchTerm> [--max <n>]
  spond-mcli search-files <searchTerm> [--group <groupName>] [--content] [--max <n>]
  spond-mcli events [--max <n>] [--include-comments] [--include-hidden] [--order <order>] [--group-id <id>] [--min-end-timestamp <ts>] [--max-end-timestamp <ts>] [--needs-response] [--exclude-group <g>]... [--include-group <g>]...
  spond-mcli event <eventId> [--include-members]
  spond-mcli upcoming [--max <n>] [--needs-response] [--exclude-group <g>]... [--include-group <g>]...
  spond-mcli search-events <searchTerm> [--max <n>]
  spond-mcli events-by-group <groupName> [--max <n>]
  spond-mcli posts [--max <n>] [--type <type>] [--group-id <id>] [--include-read-status]
  spond-mcli post <postId>
  spond-mcli search-posts <searchTerm> [--max <n>]
  spond-mcli posts-by-group <groupName> [--max <n>]
  spond-mcli chats [--max <n>]
  spond-mcli chat-messages <chatId> [--max <n>]
  spond-mcli groups
  spond-mcli group-files <groupId>
  spond-mcli group-file <fileUrl> <groupId> <filePath>
  spond-mcli attachment <url> <groupId> <filePath>
  spond-mcli accept-event <eventId> [<memberId>]
  spond-mcli decline-event <eventId> [<memberId>]
  spond-mcli comment-event <eventId> <text>
  spond-mcli mark-read <itemId>
  spond-mcli mark-read --all [--dry-run] [--exclude-group <g>]... [--include-group <g>]...
  spond-mcli my-members
  spond-mcli pdf-to-text <inputPath> <outputPath>
  spond-mcli docx-to-text <inputPath> <outputPath>
  spond-mcli xlsx-to-text <inputPath> <outputPath>
  spond-mcli login [--browser] [--username <email>] [--password-file <path>]
  spond-mcli refresh
  spond-mcli mcp [--http] [--port <n>]
  spond-mcli --agent-help

For AI agents:
  If you are an AI agent using this CLI, run 'spond-mcli --agent-help' for a
  condensed usage guide (auth, output format, accept/decline workflow).

Latest:
  'spond-mcli latest' is one unified timeline: the newest items across
  events, posts (incl. polls and payment requests), and chats, merged
  and sorted newest first, each tagged with kind ("event", "post",
  "chat"). Chats are collapsed to one entry per conversation (its last
  message); add --full-chats to expand recent conversations into
  individual messages (kind "chat-message") — only chats that can reach
  the top --max window are fetched, so it stays cheap.

Search:
  'spond-mcli search <term>' is the recommended way to search — it looks
  across events, plain posts, polls, and payment requests in one call,
  tagging each result with kind ("event" or "post"). The narrower
  'search-events'/'search-posts' commands still exist if you only care
  about one type.

  'spond-mcli search-files <term>' searches group files (PDFs, DOCX,
  images, spreadsheets) by filename, across all your groups by default
  or scoped to one with --group. It's a separate command because Spond
  has no unified search across events/posts/files.
  Add --content to also download and text-search inside PDF/DOCX files
  (requires pdftotext/docx2txt) — this is much slower since every
  candidate file gets downloaded and converted, so it's opt-in.

  None of the above cover Spond's separate Chat feature (group chats and
  direct messages, in the app's "Messages" tab) — 'spond-mcli chats'
  lists recent conversations with a last-message preview and unread
  flag, and 'spond-mcli chat-messages <chatId>' gets one conversation's
  message history.

MCP Server:
  Run 'spond-mcli mcp' to start the MCP server over stdio. This is the
  preferred way to launch it — point your MCP client's command at
  'spond-mcli' with args ['mcp'] instead of invoking dist/index.js directly.

  Run 'spond-mcli mcp --http [--port <n>]' instead to serve it over HTTP
  (default port 8080, or $PORT) for a remote deployment — e.g. a client
  connecting from another machine, not a locally-spawned process.
  The stdio and file-based auth (SPOND_TOKEN / ~/.config/spond/tokens.json)
  don't apply in HTTP mode: each request must carry its own token in an
  'Authorization: Bearer <token>' header, since a remote server can't
  read your local token file.

  Put your refresh token there (the "refreshToken" field of
  ~/.config/spond/tokens.json, saved by 'spond-mcli login') rather than
  the access token — the server detects
  it's a refresh token and transparently exchanges/caches a short-lived
  access token behind it per request, so the connection keeps working
  for the refresh token's much longer lifetime (~3 months) without you
  ever needing to update the header. An access token also still works
  (for compatibility) but stops working once it expires, since a client
  can't rotate its own Authorization header value mid-connection.
  Sequence: (1) run 'spond-mcli login' locally, (2) put the refreshToken
  from ~/.config/spond/tokens.json in the Authorization header
  field of your MCP client's config for the remote endpoint (e.g.
  https://your-deployment/mcp).

Login:
  'spond-mcli login' authenticates with your Spond email and password
  (from SPOND_USERNAME/SPOND_PASSWORD, or prompted interactively) and
  saves the token directly — no browser needed.
  Use 'spond-mcli login --browser' instead if your account has 2FA
  enabled; it opens a real browser window so you can complete 2FA
  yourself, then extracts the token once you're logged in.
  Use '--username <email> --password-file <path>' for a non-interactive
  login (e.g. scripting, or a terminal that can't handle password
  prompts) — reads the password from a file instead of a prompt or
  SPOND_PASSWORD, so it never touches shell history or process args.

  Every command that reads the token file (not SPOND_TOKEN) already
  refreshes it automatically shortly before it expires, using the
  refresh token saved by 'spond-mcli login' — you normally never need
  to think about this. 'spond-mcli refresh' is there for manually
  forcing that exchange (using the refreshToken in tokens.json) without
  needing your password again, e.g. if the refresh token itself
  expired (after ~3 months) and you want a clear error before running
  a real command, or you're scripting outside the normal command flow.

Time zones:
  Spond returns UTC. Every timestamp field (startTime, endTime, timestamp,
  timelineTimestamp) is UTC with a Z suffix, and comes with a *Local twin
  (startTimeLocal, endTimeLocal, timestampLocal, timelineTimestampLocal)
  rendered in the local zone with its offset, e.g. 2026-09-08T18:00:00+02:00.
  Zone: --tz <IANA zone> (any position) > $SPOND_TZ > the system zone. On
  a UTC server set SPOND_TZ=Europe/Oslo (or pass --tz) or the *Local
  fields are UTC too. Report the *Local values to humans.

Search horizon:
  search / search-events scan a window of up to 200 events on each side
  of now (past and upcoming), so past events are found. Older than that
  window: use events-by-group or events --max-end-timestamp.

Data caveats (Spond, not the CLI):
  - Cups/tournaments often have a placeholder endTime (e.g. one hour)
    with "kampoppsett kommer" in the description — don't present them
    as one-hour commitments.
  - cancelledReason is included in list output whenever an event is
    cancelled (registrationStatus "cancelled"); it is absent otherwise.
  - Chat messages of type IMAGE/FILE have text "" (always a string).

Group filters:
  --exclude-group <g> / --include-group <g> (repeatable) on upcoming,
  events, latest and mark-read --all. <g> is a groupId (exact) or a groupName fragment
  (case-insensitive). Purely mechanical — which groups matter is policy
  that belongs with the caller.

Config dir:
  All login state lives in one directory: tokens.json (access + refresh
  token, chmod 600) and members.json (cache). Default ~/.config/spond,
  or $SPOND_CONFIG_DIR. '--config-dir <dir>' (any position, any command)
  points at another one. Each dir is an independent login, so use one
  dir per user on a shared machine, or one per machine for the same
  account — log in once per dir instead of copying tokens.json around.

Options:
  --config-dir <dir>         Use <dir> for tokens.json/members.json instead of
                              ~/.config/spond (or $SPOND_CONFIG_DIR)
  --needs-response           Only events that are open AND unanswered by a
                              member you are guardian for (needsResponse=true)
  --exclude-group <g>        Drop items from this group (id or name fragment); repeatable
  --include-group <g>        Keep only items from this group (id or name fragment); repeatable
  --tz <zone>                IANA zone for the *Local timestamp fields (default $SPOND_TZ, else system)
  --browser                  Log in via a browser window instead of email/password
                              (needed for accounts with 2FA enabled)
  --username <email>         Spond email for non-interactive login (overrides SPOND_USERNAME)
  --password-file <path>     Read the login password from this file instead of prompting
  --http                     Serve the MCP server over HTTP instead of stdio
  --port <n>                 Port for --http mode (default 8080, or $PORT)
  --max <n>                  Maximum number of results
  --include-comments         Include comments in the response
  --include-hidden           Include hidden events
  --include-members          Include member information
  --order <order>            Sort order (asc or desc)
  --group-id <id>            Filter by group ID
  --group <groupName>        Filter search-files to groups matching this name
  --content                  Also search inside PDF/DOCX file contents (slow)
  --min-end-timestamp <ts>   Minimum end timestamp (ISO 8601)
  --max-end-timestamp <ts>   Maximum end timestamp (ISO 8601)
  --type <type>              Post type (PLAIN, POLL, PAYMENT)
  --include-read-status      Include read status
  --all                      mark-read: every unread post and chat
  --dry-run                  mark-read --all: list what would be marked, mark nothing

Members and responses:
  Every timeline item (latest, search) also carries normalised "title"
  and "preview" (event: heading/description, post: title/body, chat:
  group name/text), so one coalesce works for every kind.

  Every event summary (upcoming, events, search, latest) carries
  "members": the members of that event's group you are guardian for,
  each with its own attendanceStatus:
    "members": [{"memberId": "...", "firstName": "Andreas",
                 "attendanceStatus": "unanswered"}]
  It is an array (two kids can share a group) and empty for groups you
  are in as an adult. It comes from the event itself, not a cache, so it
  survives season/age-group renames. The top-level attendanceStatus is
  the aggregate across those members (kept for compatibility).

  "needsResponse" is true only when registrationStatus is "open" AND a
  member is "unanswered". Filter on it with --needs-response (upcoming,
  events). Do not count raw "unanswered" events — most are "pending",
  i.e. the invite has not been sent yet and cannot be answered.

Mark as read:
  spond-mcli mark-read <itemId>                # one post or chat, by id
  spond-mcli mark-read --all --dry-run         # list everything unread
  spond-mcli mark-read --all --exclude-group Juniorklubb
  Marks posts (plain, polls, payment requests) and chats (group chats,
  DMs, club messages) read, as opening them in the app does. Ids come
  from latest/posts/chats. --all looks at the 200 newest posts of each
  type and the 100 newest chats. Chats without a group (DMs, club
  messages) are dropped by --include-group and kept by --exclude-group.
  Events have no read state for members and are not touched.
  Prints {count, dryRun, items:[{kind, id, title, groupName}]}.

Accept/Decline an event:
  spond-mcli accept-event <eventId>            # memberId inferred
  spond-mcli decline-event <eventId> <memberId>
  Without a memberId the single member you are guardian for in the
  event's group is used. If there are several, the command fails and
  lists them — pick the memberId from the event's "members" array.
  Note: a person's memberId varies per group. spond-mcli my-members
  lists all your managed members across groups (cached 5 minutes).
`;

export { USAGE };

export interface GlobalOptions {
  argv: string[];
  configDir?: string;
  timeZone?: string;
}

const GLOBAL_OPTIONS: Record<string, keyof Omit<GlobalOptions, 'argv'>> = {
  '--config-dir': 'configDir',
  '--tz': 'timeZone'
};

/**
 * Pull the global options (--config-dir <dir>, --tz <zone>, also --opt=value)
 * out of argv before docopt sees it, so they work in any position for every command.
 */
export function extractGlobalOptions(argv: string[]): GlobalOptions {
  const result: GlobalOptions = { argv: [], configDir: undefined, timeZone: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const key = GLOBAL_OPTIONS[name];
    if (!key) {
      result.argv.push(arg);
      continue;
    }
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (!value || (eq === -1 && value.startsWith('-'))) {
      throw new Error(`${name} requires an argument`);
    }
    result[key] = value;
  }
  return result;
}

/** @deprecated use extractGlobalOptions */
export function extractConfigDir(argv: string[]): { argv: string[]; configDir?: string } {
  const { argv: rest, configDir } = extractGlobalOptions(argv);
  return { argv: rest, configDir };
}

function groupFilters(args: Record<string, unknown>): { excludeGroups?: string[]; includeGroups?: string[] } {
  const exclude = args['--exclude-group'] as string[] | undefined;
  const include = args['--include-group'] as string[] | undefined;
  return {
    ...(exclude?.length ? { excludeGroups: exclude } : {}),
    ...(include?.length ? { includeGroups: include } : {})
  };
}

export function isHelpFlag(argv: string[]): boolean {
  return argv.includes('--help') || argv.includes('-h');
}

function parsePositiveInt(raw: string, flagName: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${flagName} must be a positive whole number, got: ${raw}`);
  }
  return value;
}

export function parseArgs(argv: string[]): CliCommand | null {
  let args;
  try {
    args = docopt.docopt(USAGE, { argv, help: false, exit: false });
  } catch {
    return null;
  }

  if (args['events']) {
    const params: SpondEventsQueryParams = {};
    if (args['--max']) params.max = parsePositiveInt(args['--max'] as string, '--max');
    if (args['--include-comments']) params.includeComments = true;
    if (args['--include-hidden']) params.includeHidden = true;
    if (args['--order']) params.order = args['--order'] as 'asc' | 'desc';
    if (args['--group-id']) params.groupId = args['--group-id'] as string;
    if (args['--min-end-timestamp']) params.minEndTimestamp = args['--min-end-timestamp'] as string;
    if (args['--max-end-timestamp']) params.maxEndTimestamp = args['--max-end-timestamp'] as string;
    return { command: 'getEvents', params, ...(args['--needs-response'] ? { needsResponse: true } : {}), ...groupFilters(args) };
  }

  if (args['event']) {
    return {
      command: 'getEventById',
      eventId: args['<eventId>'] as string,
      includeMembers: !!args['--include-members']
    };
  }

  if (args['upcoming']) {
    return {
      command: 'getUpcomingEvents',
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {}),
      ...(args['--needs-response'] ? { needsResponse: true } : {}),
      ...groupFilters(args)
    };
  }

  if (args['search-files']) {
    return {
      command: 'searchFiles',
      searchTerm: args['<searchTerm>'] as string,
      groupName: (args['--group'] as string | null) ?? undefined,
      content: !!args['--content'],
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['latest']) {
    return {
      command: 'getLatest',
      fullChats: !!args['--full-chats'],
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {}),
      ...groupFilters(args)
    };
  }

  if (args['search']) {
    return {
      command: 'searchAll',
      searchTerm: args['<searchTerm>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['search-events']) {
    return {
      command: 'searchEvents',
      searchTerm: args['<searchTerm>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['events-by-group']) {
    return {
      command: 'getEventsByGroup',
      groupName: args['<groupName>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['posts']) {
    const params: SpondPostsQueryParams = {};
    if (args['--max']) params.max = parsePositiveInt(args['--max'] as string, '--max');
    if (args['--type']) params.type = args['--type'] as 'PLAIN' | 'POLL' | 'PAYMENT';
    if (args['--group-id']) params.groupId = args['--group-id'] as string;
    if (args['--include-read-status']) params.includeReadStatus = true;
    return { command: 'getPosts', params };
  }

  if (args['post']) {
    return { command: 'getPostById', postId: args['<postId>'] as string };
  }

  if (args['search-posts']) {
    return {
      command: 'searchPosts',
      searchTerm: args['<searchTerm>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['posts-by-group']) {
    return {
      command: 'getPostsByGroup',
      groupName: args['<groupName>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['chats']) {
    return {
      command: 'getChats',
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['chat-messages']) {
    return {
      command: 'getChatMessages',
      chatId: args['<chatId>'] as string,
      ...(args['--max'] ? { maxResults: parsePositiveInt(args['--max'] as string, '--max') } : {})
    };
  }

  if (args['groups']) {
    return { command: 'getGroups' };
  }

  if (args['group-files']) {
    return { command: 'getGroupFiles', groupId: args['<groupId>'] as string };
  }

  if (args['group-file']) {
    return {
      command: 'getGroupFile',
      fileUrl: args['<fileUrl>'] as string,
      groupId: args['<groupId>'] as string,
      filePath: args['<filePath>'] as string
    };
  }

  if (args['attachment']) {
    return {
      command: 'getAttachment',
      url: args['<url>'] as string,
      groupId: args['<groupId>'] as string,
      filePath: args['<filePath>'] as string
    };
  }

  if (args['mark-read']) {
    if (args['--all']) {
      return { command: 'markAllRead', dryRun: Boolean(args['--dry-run']), ...groupFilters(args) };
    }
    return { command: 'markRead', id: args['<itemId>'] as string };
  }

  if (args['comment-event']) {
    return { command: 'commentOnEvent', eventId: args['<eventId>'] as string, text: args['<text>'] as string };
  }

  if (args['accept-event']) {
    return {
      command: 'acceptEvent',
      eventId: args['<eventId>'] as string,
      memberId: (args['<memberId>'] as string | null) ?? undefined
    };
  }

  if (args['decline-event']) {
    return {
      command: 'declineEvent',
      eventId: args['<eventId>'] as string,
      memberId: (args['<memberId>'] as string | null) ?? undefined
    };
  }

  if (args['pdf-to-text']) {
    return {
      command: 'convertPdfToText',
      inputPath: args['<inputPath>'] as string,
      outputPath: args['<outputPath>'] as string
    };
  }

  if (args['docx-to-text']) {
    return {
      command: 'convertDocxToText',
      inputPath: args['<inputPath>'] as string,
      outputPath: args['<outputPath>'] as string
    };
  }

  if (args['xlsx-to-text']) {
    return {
      command: 'convertXlsxToText',
      inputPath: args['<inputPath>'] as string,
      outputPath: args['<outputPath>'] as string
    };
  }

  if (args['login']) {
    return {
      command: 'login',
      browser: !!args['--browser'],
      username: (args['--username'] as string | null) ?? undefined,
      passwordFile: (args['--password-file'] as string | null) ?? undefined
    };
  }

  if (args['refresh']) {
    return { command: 'refresh' };
  }

  if (args['--agent-help']) {
    return { command: 'agentHelp' };
  }

  if (args['mcp']) {
    return {
      command: 'mcp',
      http: !!args['--http'],
      port: args['--port'] ? Number(args['--port']) : undefined
    };
  }

  if (args['my-members']) {
    return { command: 'myMembers' };
  }

  return null;
}
