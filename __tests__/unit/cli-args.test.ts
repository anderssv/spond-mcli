import { parseArgs, isHelpFlag, extractGlobalOptions, CliCommand } from '../../src/cli-args.js';

describe('CLI argument parsing', () => {
  // Event commands
  it('"events" maps to getEvents with no params', () => {
    const result = parseArgs(['events']);

    expect(result).toEqual({ command: 'getEvents', params: {} });
  });
  it('"events --max 10" maps to getEvents with max=10', () => {
    const result = parseArgs(['events', '--max', '10']);

    expect(result).toEqual({ command: 'getEvents', params: { max: 10 } });
  });

  it('"events --include-comments --include-hidden" maps to getEvents with boolean flags', () => {
    const result = parseArgs(['events', '--include-comments', '--include-hidden']);

    expect(result).toEqual({
      command: 'getEvents',
      params: { includeComments: true, includeHidden: true }
    });
  });

  it('"events --order desc" maps to getEvents with order=desc', () => {
    const result = parseArgs(['events', '--order', 'desc']);

    expect(result).toEqual({ command: 'getEvents', params: { order: 'desc' } });
  });

  it('"events --group-id abc123" maps to getEvents with groupId', () => {
    const result = parseArgs(['events', '--group-id', 'abc123']);

    expect(result).toEqual({ command: 'getEvents', params: { groupId: 'abc123' } });
  });

  it('"events --min-end-timestamp 2024-01-01T00:00:00Z" maps to getEvents with timestamp', () => {
    const result = parseArgs(['events', '--min-end-timestamp', '2024-01-01T00:00:00Z']);

    expect(result).toEqual({
      command: 'getEvents',
      params: { minEndTimestamp: '2024-01-01T00:00:00Z' }
    });
  });

  it('"comment-event <id> <text>" maps to commentOnEvent', () => {
    const result = parseArgs(['comment-event', 'evt-123', 'Jeg kan ta sekretariatet']);

    expect(result).toEqual({ command: 'commentOnEvent', eventId: 'evt-123', text: 'Jeg kan ta sekretariatet' });
  });

  it('"event <id>" maps to getEventById with eventId', () => {
    const result = parseArgs(['event', 'evt-123']);

    expect(result).toEqual({ command: 'getEventById', eventId: 'evt-123', includeMembers: false });
  });

  it('"event <id> --include-members" maps to getEventById with includeMembers', () => {
    const result = parseArgs(['event', 'evt-123', '--include-members']);

    expect(result).toEqual({
      command: 'getEventById',
      eventId: 'evt-123',
      includeMembers: true
    });
  });

  it('"upcoming" maps to getUpcomingEvents with no params', () => {
    const result = parseArgs(['upcoming']);

    expect(result).toEqual({ command: 'getUpcomingEvents' });
  });

  it('"upcoming --max 5" maps to getUpcomingEvents with maxResults=5', () => {
    const result = parseArgs(['upcoming', '--max', '5']);

    expect(result).toEqual({ command: 'getUpcomingEvents', maxResults: 5 });
  });

  it('"search-events <term>" maps to searchEvents with searchTerm', () => {
    const result = parseArgs(['search-events', 'football']);

    expect(result).toEqual({ command: 'searchEvents', searchTerm: 'football' });
  });

  it('"search-events <term> --max 10" maps to searchEvents with maxResults', () => {
    const result = parseArgs(['search-events', 'football', '--max', '10']);

    expect(result).toEqual({
      command: 'searchEvents',
      searchTerm: 'football',
      maxResults: 10
    });
  });

  it('"latest" maps to getLatest with collapsed chats by default', () => {
    const result = parseArgs(['latest']);

    expect(result).toEqual({ command: 'getLatest', fullChats: false });
  });

  it('"latest --max 20 --full-chats" maps to getLatest with maxResults and fullChats', () => {
    const result = parseArgs(['latest', '--max', '20', '--full-chats']);

    expect(result).toEqual({ command: 'getLatest', fullChats: true, maxResults: 20 });
  });

  it('"search <term>" maps to searchAll with searchTerm', () => {
    const result = parseArgs(['search', 'dugnad']);

    expect(result).toEqual({ command: 'searchAll', searchTerm: 'dugnad' });
  });

  it('"search <term> --max 10" maps to searchAll with maxResults', () => {
    const result = parseArgs(['search', 'dugnad', '--max', '10']);

    expect(result).toEqual({
      command: 'searchAll',
      searchTerm: 'dugnad',
      maxResults: 10
    });
  });

  it('"search-files <term>" maps to searchFiles with searchTerm, no group/content', () => {
    const result = parseArgs(['search-files', 'dugnad']);

    expect(result).toEqual({
      command: 'searchFiles',
      searchTerm: 'dugnad',
      groupName: undefined,
      content: false
    });
  });

  it('"search-files <term> --group <name> --content" maps to searchFiles with options', () => {
    const result = parseArgs(['search-files', 'dugnad', '--group', 'Håndball', '--content']);

    expect(result).toEqual({
      command: 'searchFiles',
      searchTerm: 'dugnad',
      groupName: 'Håndball',
      content: true
    });
  });

  it('"search-files <term> --max 5" maps to searchFiles with maxResults', () => {
    const result = parseArgs(['search-files', 'dugnad', '--max', '5']);

    expect(result).toEqual({
      command: 'searchFiles',
      searchTerm: 'dugnad',
      groupName: undefined,
      content: false,
      maxResults: 5
    });
  });

  it('"events-by-group <name>" maps to getEventsByGroup with groupName', () => {
    const result = parseArgs(['events-by-group', 'Team A']);

    expect(result).toEqual({
      command: 'getEventsByGroup',
      groupName: 'Team A'
    });
  });

  it('"events-by-group <name> --max 10" maps to getEventsByGroup with maxResults', () => {
    const result = parseArgs(['events-by-group', 'Team A', '--max', '10']);

    expect(result).toEqual({
      command: 'getEventsByGroup',
      groupName: 'Team A',
      maxResults: 10
    });
  });

  // Post commands
  it('"posts" maps to getPosts with no params', () => {
    const result = parseArgs(['posts']);

    expect(result).toEqual({ command: 'getPosts', params: {} });
  });

  it('"posts --max 10" maps to getPosts with max=10', () => {
    const result = parseArgs(['posts', '--max', '10']);

    expect(result).toEqual({ command: 'getPosts', params: { max: 10 } });
  });

  it('"posts --type POLL" maps to getPosts with type=POLL', () => {
    const result = parseArgs(['posts', '--type', 'POLL']);

    expect(result).toEqual({ command: 'getPosts', params: { type: 'POLL' } });
  });

  it('"posts --group-id abc" maps to getPosts with groupId', () => {
    const result = parseArgs(['posts', '--group-id', 'abc']);

    expect(result).toEqual({ command: 'getPosts', params: { groupId: 'abc' } });
  });

  it('"post <id>" maps to getPostById with postId', () => {
    const result = parseArgs(['post', 'post-456']);

    expect(result).toEqual({ command: 'getPostById', postId: 'post-456' });
  });

  it('"search-posts <term>" maps to searchPosts with searchTerm', () => {
    const result = parseArgs(['search-posts', 'meeting']);

    expect(result).toEqual({ command: 'searchPosts', searchTerm: 'meeting' });
  });

  it('"posts-by-group <name>" maps to getPostsByGroup with groupName', () => {
    const result = parseArgs(['posts-by-group', 'Team B']);

    expect(result).toEqual({ command: 'getPostsByGroup', groupName: 'Team B' });
  });

  // Chat commands
  it('"chats" maps to getChats', () => {
    const result = parseArgs(['chats']);

    expect(result).toEqual({ command: 'getChats' });
  });

  it('"chats --max <n>" maps to getChats with maxResults', () => {
    const result = parseArgs(['chats', '--max', '10']);

    expect(result).toEqual({ command: 'getChats', maxResults: 10 });
  });

  it('"chat-messages <chatId>" maps to getChatMessages with chatId', () => {
    const result = parseArgs(['chat-messages', 'chat-123']);

    expect(result).toEqual({ command: 'getChatMessages', chatId: 'chat-123' });
  });

  it('"chat-messages <chatId> --max <n>" maps to getChatMessages with maxResults', () => {
    const result = parseArgs(['chat-messages', 'chat-123', '--max', '5']);

    expect(result).toEqual({ command: 'getChatMessages', chatId: 'chat-123', maxResults: 5 });
  });

  // Group commands
  it('"groups" maps to getGroups', () => {
    const result = parseArgs(['groups']);

    expect(result).toEqual({ command: 'getGroups' });
  });

  it('"group-files <id>" maps to getGroupFiles with groupId', () => {
    const result = parseArgs(['group-files', 'grp-789']);

    expect(result).toEqual({ command: 'getGroupFiles', groupId: 'grp-789' });
  });

  it('"group-file <url> <groupId> <path>" maps to getGroupFile', () => {
    const result = parseArgs(['group-file', 'https://example.com/f', 'grp-1', '/tmp/out.pdf']);

    expect(result).toEqual({
      command: 'getGroupFile',
      fileUrl: 'https://example.com/f',
      groupId: 'grp-1',
      filePath: '/tmp/out.pdf'
    });
  });

  // Attachment & conversion commands
  it('"attachment <url> <groupId> <path>" maps to getAttachment', () => {
    const result = parseArgs(['attachment', 'https://example.com/a', 'grp-2', '/tmp/file.bin']);

    expect(result).toEqual({
      command: 'getAttachment',
      url: 'https://example.com/a',
      groupId: 'grp-2',
      filePath: '/tmp/file.bin'
    });
  });

  it('"pdf-to-text <in> <out>" maps to convertPdfToText', () => {
    const result = parseArgs(['pdf-to-text', '/tmp/in.pdf', '/tmp/out.txt']);

    expect(result).toEqual({
      command: 'convertPdfToText',
      inputPath: '/tmp/in.pdf',
      outputPath: '/tmp/out.txt'
    });
  });

  it('"docx-to-text <in> <out>" maps to convertDocxToText', () => {
    const result = parseArgs(['docx-to-text', '/tmp/in.docx', '/tmp/out.txt']);

    expect(result).toEqual({
      command: 'convertDocxToText',
      inputPath: '/tmp/in.docx',
      outputPath: '/tmp/out.txt'
    });
  });

  it('"xlsx-to-text <in> <out>" maps to convertXlsxToText', () => {
    const result = parseArgs(['xlsx-to-text', '/tmp/in.xlsx', '/tmp/out.csv']);

    expect(result).toEqual({
      command: 'convertXlsxToText',
      inputPath: '/tmp/in.xlsx',
      outputPath: '/tmp/out.csv'
    });
  });

  // Accept/decline event commands
  it('"accept-event <eventId> <memberId>" maps to acceptEvent', () => {
    const result = parseArgs(['accept-event', 'evt-123', 'member-456']);

    expect(result).toEqual({
      command: 'acceptEvent',
      eventId: 'evt-123',
      memberId: 'member-456'
    });
  });

  it('"decline-event <eventId> <memberId>" maps to declineEvent', () => {
    const result = parseArgs(['decline-event', 'evt-123', 'member-456']);

    expect(result).toEqual({
      command: 'declineEvent',
      eventId: 'evt-123',
      memberId: 'member-456'
    });
  });

  // Login command
  it('"login" maps to login command with browser=false', () => {
    const result = parseArgs(['login']);

    expect(result).toEqual({ command: 'login', browser: false });
  });

  it('"login --browser" maps to login command with browser=true', () => {
    const result = parseArgs(['login', '--browser']);

    expect(result).toEqual({ command: 'login', browser: true });
  });

  it('"login --username <email> --password-file <path>" maps to login command with both fields', () => {
    const result = parseArgs(['login', '--username', 'anders@f12.no', '--password-file', 'spondpw.txt']);

    expect(result).toEqual({ command: 'login', browser: false, username: 'anders@f12.no', passwordFile: 'spondpw.txt' });
  });

  // Refresh command
  it('"refresh" maps to refresh command', () => {
    const result = parseArgs(['refresh']);

    expect(result).toEqual({ command: 'refresh' });
  });

  // Agent help command
  it('"--agent-help" maps to agentHelp command', () => {
    const result = parseArgs(['--agent-help']);

    expect(result).toEqual({ command: 'agentHelp' });
  });

  // MCP server command
  it('"mcp" maps to mcp command over stdio by default', () => {
    const result = parseArgs(['mcp']);

    expect(result).toEqual({ command: 'mcp', http: false, port: undefined });
  });

  it('"mcp --http" maps to mcp command with http=true, default port', () => {
    const result = parseArgs(['mcp', '--http']);

    expect(result).toEqual({ command: 'mcp', http: true, port: undefined });
  });

  it('"mcp --http --port 9000" maps to mcp command with http=true and the given port', () => {
    const result = parseArgs(['mcp', '--http', '--port', '9000']);

    expect(result).toEqual({ command: 'mcp', http: true, port: 9000 });
  });

  // My members command
  it('"my-members" maps to myMembers command', () => {
    const result = parseArgs(['my-members']);

    expect(result).toEqual({ command: 'myMembers' });
  });

  // Error cases
  it('unknown command returns null', () => {
    const result = parseArgs(['nonexistent']);

    expect(result).toBeNull();
  });

  it('no arguments returns null', () => {
    const result = parseArgs([]);

    expect(result).toBeNull();
  });

  // --max validation
  it('"search <term> --max abc" throws a clear error instead of silently returning empty results', () => {
    expect(() => parseArgs(['search', 'dugnad', '--max', 'abc'])).toThrow('--max must be a positive whole number');
  });

  it('"search <term> --max 0" throws a clear error', () => {
    expect(() => parseArgs(['search', 'dugnad', '--max', '0'])).toThrow('--max must be a positive whole number');
  });

  it('"search <term> --max -5" throws a clear error instead of silently reinterpreting as slice(-5)', () => {
    expect(() => parseArgs(['search', 'dugnad', '--max', '-5'])).toThrow('--max must be a positive whole number');
  });

  it('"events --max abc" throws a clear error', () => {
    expect(() => parseArgs(['events', '--max', 'abc'])).toThrow('--max must be a positive whole number');
  });
});

describe('isHelpFlag', () => {
  it('is true for --help', () => {
    expect(isHelpFlag(['--help'])).toBe(true);
  });

  it('is true for -h', () => {
    expect(isHelpFlag(['-h'])).toBe(true);
  });

  it('is true when --help appears alongside other args', () => {
    expect(isHelpFlag(['events', '--help'])).toBe(true);
  });

  it('is false for a normal command', () => {
    expect(isHelpFlag(['events', '--max', '10'])).toBe(false);
  });

  it('is false for no arguments', () => {
    expect(isHelpFlag([])).toBe(false);
  });
});

describe('needs-response filter and optional memberId', () => {
  it('"upcoming --needs-response" sets needsResponse', () => {
    expect(parseArgs(['upcoming', '--needs-response'])).toEqual({ command: 'getUpcomingEvents', needsResponse: true });
  });

  it('"events --needs-response" sets needsResponse alongside params', () => {
    expect(parseArgs(['events', '--max', '3', '--needs-response'])).toEqual({ command: 'getEvents', params: { max: 3 }, needsResponse: true });
  });

  it('"accept-event <eventId>" without memberId leaves memberId undefined', () => {
    expect(parseArgs(['accept-event', 'evt-1'])).toEqual({ command: 'acceptEvent', eventId: 'evt-1', memberId: undefined });
  });

  it('"decline-event <eventId>" without memberId leaves memberId undefined', () => {
    expect(parseArgs(['decline-event', 'evt-1'])).toEqual({ command: 'declineEvent', eventId: 'evt-1', memberId: undefined });
  });
});

describe('group filters and --tz', () => {
  it('"upcoming --exclude-group A --exclude-group B" collects repeated groups', () => {
    expect(parseArgs(['upcoming', '--exclude-group', 'Juniorklubb', '--exclude-group', 'Stikkontakten']))
      .toEqual({ command: 'getUpcomingEvents', excludeGroups: ['Juniorklubb', 'Stikkontakten'] });
  });

  it('"latest --include-group X" sets includeGroups', () => {
    expect(parseArgs(['latest', '--include-group', 'G2016']))
      .toEqual({ command: 'getLatest', fullChats: false, includeGroups: ['G2016'] });
  });

  it('"events --exclude-group X" sets excludeGroups next to params', () => {
    expect(parseArgs(['events', '--exclude-group', 'X']))
      .toEqual({ command: 'getEvents', params: {}, excludeGroups: ['X'] });
  });

  it('extractGlobalOptions strips --tz anywhere', () => {
    expect(extractGlobalOptions(['upcoming', '--tz', 'Europe/Oslo'])).toEqual({ argv: ['upcoming'], configDir: undefined, timeZone: 'Europe/Oslo' });
    expect(extractGlobalOptions(['--config-dir', '/x', '--tz=UTC', 'groups'])).toEqual({ argv: ['groups'], configDir: '/x', timeZone: 'UTC' });
  });
});

describe('mark-read', () => {
  it('"mark-read <id>" marks one item', () => {
    expect(parseArgs(['mark-read', 'POST1'])).toEqual({ command: 'markRead', id: 'POST1' });
  });

  it('"mark-read --all" marks everything unread', () => {
    expect(parseArgs(['mark-read', '--all'])).toEqual({ command: 'markAllRead', dryRun: false });
  });

  it('"mark-read --all --dry-run --exclude-group X --include-group Y" carries filters and dry run', () => {
    expect(parseArgs(['mark-read', '--all', '--dry-run', '--exclude-group', 'X', '--include-group', 'Y']))
      .toEqual({ command: 'markAllRead', dryRun: true, excludeGroups: ['X'], includeGroups: ['Y'] });
  });
});
