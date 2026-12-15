# Spond MCLI

MCP server and CLI for accessing Spond's data from an LLM or the command line. Currently read-only.

This is a vibe coded project. The code is written almost entirely by AI agents, with human guidance and review.

Spond is a platform for managing sports teams, events, and communication. And can be accessed at https://spond.com.

> [!IMPORTANT]
> This is not officially supported by Spond, but is built using their public API.
> It is intended for personal use and experimentation with LLMs.
> Changes to the Spond API may break this server in the future.

> [!WARNING]  
> Using MCP servers with LLMs can lead to unexpected behavior.
> Any message in Spond can trigger the LLM to do actions,
> like mailing everything to someone (if you also have the Gmail MCP).
> Make sure you understand the risks before using this MCP server.

> [!NOTE]
> I use Claude for almost everything.
> I have much better results when using Claude Code (prefer CLI) instead of Claude Desktop (needs MCP). 
> Your mileage may vary. 
> 
> The MCP server hasn't been tested by me in a while, but I recommend using the CLI.
> Install it globally with `npm install -g .` and try telling your agent something like:
> *"Analyze the spond CLI and add info about it to the project knowledge."*

## Getting Started

1. Install the CLI globally:
   ```bash
   npm install -g spond-mcli
   ```
   Or run it without installing via `npx spond-mcli <command>`.

2. Log in to Spond:
   ```bash
   spond-mcli login
   ```
   Enter your Spond email and password (or set `SPOND_USERNAME`/`SPOND_PASSWORD`
   beforehand) and the CLI saves your tokens to `~/.config/spond/tokens.json`.
   If your account has 2FA enabled, use `spond-mcli login --browser` instead —
   it opens a real browser window so you can complete 2FA yourself.

3. Verify it works:
   ```bash
   spond-mcli upcoming
   ```

That's it. The CLI and MCP server both read the token from `~/.config/spond/tokens.json` automatically.

### Several logins: `--config-dir`

All login state lives in one directory: `tokens.json` (access + refresh
token, chmod 600) and `members.json` (a small cache). The default is
`~/.config/spond`, or `$SPOND_CONFIG_DIR`. `--config-dir <dir>` (any position,
any command) points at another directory:

```bash
spond-mcli --config-dir ~/.config/spond-kids login
spond-mcli --config-dir ~/.config/spond-kids upcoming
```

Each directory is an independent login, so use one per user on a shared
machine, or one per machine for the same account — just run `login` once per
directory rather than copying `tokens.json` around.

Upgrading from 3.5 or older: the previous layout (separate `token` and
`refresh-token` files) is migrated into `tokens.json` automatically on first
use, and the old files are removed.

### Developing locally

To work on the code itself instead of using the published package:
```bash
git clone <repo-url> && cd spond-mcli
npm install
npm run build
npm install -g .
```

## Features
The server is mostly read-only. The exceptions are accepting or declining events and marking posts and chats as read. It gives access to Spond's core data structures:

- 🔍 **Event Retrieval**: Get Spond events with flexible filtering options
- 📅 **Upcoming Events**: Easily fetch events happening in the future
- 🔎 **Search**: Search events by keywords in title, description, or group name
- 👥 **Group Filtering**: Get events from specific groups
- 📊 **Rich Data**: Access detailed event information including attendees, locations, and metadata
- 🛡️ **Type Safety**: Full TypeScript support with comprehensive type definitions

## Prerequisites

- Node.js version pinned in `mise.toml` (run `mise install` to get it)
- A valid Spond account with API access
- Bearer token for authentication
- Converting files to text (and `search-files --content`) requires:
  - pdftotext for PDF parsing (usually part of poppler-utils package)
  - docx2txt for DOCX parsing
  - ssconvert for XLSX/XLS parsing (part of the gnumeric package, e.g. `brew install gnumeric`)

## Installation

1. Clone or download this repository
2. Install dependencies:
   ```bash
   npm install
   ```
3. Build the TypeScript code:
   ```bash
   npm run build
   ```

## Authentication Setup

The server requires the `SPOND_TOKEN` environment variable to be set. This variable has three possible modes:

- **Real API mode**: Set `SPOND_TOKEN` to your actual Spond Bearer token (no "Bearer " prefix needed)
- **Mock data mode**: Set `SPOND_TOKEN="mock-data"` to use mock data for testing
- **Error mode**: If `SPOND_TOKEN` is not set or empty, the server will fail with a clear error message

> [!IMPORTANT]
> The server will no longer default to mock mode when no token is provided. You must explicitly set `SPOND_TOKEN="mock-data"` for testing.

### Getting Your Token

The easiest way to get your token is with the CLI:

```bash
spond-mcli login
```

Enter your email and password when prompted (or set `SPOND_USERNAME`/`SPOND_PASSWORD`
to skip the prompt) and the tokens are saved to `~/.config/spond/tokens.json`.
Both the CLI and MCP server read from this file automatically.
For accounts with 2FA enabled, use `spond-mcli login --browser` instead, which
opens a real browser window so you can complete 2FA yourself.

Alternatively, you can get the token manually:

1. Log into Spond web client (https://spond.com/client)
2. Open browser developer tools (F12)
3. Go to Network tab and refresh the page
4. Find any API request to `api.spond.com`
5. Copy the Bearer token from the Authorization header
6. Set it in your MCP config (see below)

## Usage

### Requirements
- Ensure you have the `SPOND_TOKEN` environment variable set as described above
- It seems to prefer downloading files to /tmp so make sure your agent has write access to that directory

### As MCP Server

The preferred way to launch the MCP server is `spond-mcli mcp`, using the globally
installed CLI (see Getting Started above). It reads the token from
`~/.config/spond/tokens.json` or `SPOND_TOKEN` automatically, same as the CLI.

Add to your MCP client configuration (e.g., Claude Desktop):

```json
{
  "mcpServers": {
    "spond": {
      "command": "spond-mcli",
      "args": ["mcp"]
    }
  }
}
```

### Members, responses, and `--needs-response`

Every event summary carries `members`: the members of that event's group you
are guardian for, each with their own response — read from the event itself,
so it doesn't break when an age-group is renamed at season start:

```json
"members": [{ "memberId": "F051B04C…", "firstName": "Andreas", "attendanceStatus": "unanswered" }],
"needsResponse": true
```

It's an array (two kids can share a group) and empty for groups you're in as
an adult. `needsResponse` is true only when `registrationStatus` is `open`
**and** a member is `unanswered` — most unanswered events are `pending`
(invite not sent yet) and can't be answered, so filter on this rather than on
`attendanceStatus`:

```sh
spond-mcli upcoming --needs-response
spond-mcli accept-event <eventId>              # memberId inferred when you manage one member in the group
spond-mcli comment-event <eventId> "<text>"    # writes a comment on the event as you (everyone invited sees it)
spond-mcli decline-event <eventId> <memberId>  # explicit, e.g. when two kids share the group
```

With several candidates the command fails and lists them; pick the
`memberId` from the event's `members`. The MCP tools mirror this
(`needsResponse` param on `get_events`/`get_upcoming_events`, optional
`memberId` on `accept_event`/`decline_event`).

### Marking posts and chats as read

```sh
spond-mcli mark-read <itemId>                        # one post or chat (id from latest/posts/chats)
spond-mcli mark-read --all --dry-run                 # list everything unread, change nothing
spond-mcli mark-read --all --exclude-group Juniorklubb
```

This marks posts (plain, polls, payment requests) and chats (group chats,
DMs, club messages) as read, the same way opening them in the app does. `--all` checks
the 200 newest posts of each type and the 100 newest chats. Chats without a
group (DMs, club messages) are left out by `--include-group` and kept by
`--exclude-group`. Events are not touched, because members have no read state on them.
The MCP tool is `mark_read` (`id`, or `all` with `includeGroups`/`excludeGroups`/`dryRun`).

### Local times, normalised timeline fields, group filters

Spond returns UTC, and so do the plain timestamp fields. Every one of them
has a `*Local` twin rendered with its offset — `startTimeLocal`,
`endTimeLocal`, `timestampLocal`, `timelineTimestampLocal` — in the zone
from `--tz <IANA zone>` (any position), else `$SPOND_TZ`, else the system
zone. On a UTC server, set `SPOND_TZ=Europe/Oslo` or the local twins are
UTC too.

```sh
spond-mcli --tz Europe/Oslo upcoming            # "startTimeLocal": "2026-09-08T18:00:00+02:00"
spond-mcli latest --exclude-group Juniorklubb --exclude-group Stikkontakten
spond-mcli upcoming --include-group G2016
```

`latest` and `search` items all carry `title` and `preview` (event:
heading/description, post: title/body, chat: group name/text), so one
coalesce works for every `kind`; chat `text` is always a string (`""` for
image/file messages — see `type`). `search`/`search-events` scan past *and*
upcoming events (200 each side of now). `--exclude-group`/`--include-group`
(repeatable; groupId exact or groupName fragment, case-insensitive) work on
`upcoming`, `events` and `latest`. Upgrading from ≤3.7: purely additive.

To use mock data, or a token not already saved to `~/.config/spond/tokens.json`,
set `SPOND_TOKEN` explicitly:
```json
{
  "mcpServers": {
    "spond": {
      "command": "spond-mcli",
      "args": ["mcp"],
      "env": {
        "SPOND_TOKEN": "mock-data"
      }
    }
  }
}
```

If you haven't installed the CLI globally, you can instead run it directly from
a local clone with `node`:
```json
{
  "mcpServers": {
    "spond": {
      "command": "node",
      "args": ["/path/to/spond-mcli/dist/index.js"],
      "cwd": "/path/to/spond-mcli",
      "env": {
        "SPOND_TOKEN": "ZXlKaGJHY2lPaUpJVXpVeE1pSXNJblI1Y0NJNklrcFhWQ0o5..."
      }
    }
  }
}
```

### In Claude Code

```bash
# Preferred, once the CLI is installed globally:
$ claude mcp add spond-mcli spond-mcli mcp -e SPOND_TOKEN="your-token-here"

# Or from a local clone without a global install (adds to the current directory's
# .claude config, so you'll need to be in this directory to use it):
$ claude mcp add spond-mcli node /path/to/spond-mcli/dist/index.js -e SPOND_TOKEN="your-token-here"
```

### As a Remote HTTP Server

By default `spond-mcli mcp` runs over stdio, spawned as a local child process.
Run `spond-mcli mcp --http [--port <n>]` instead to serve it over HTTP (default
port 8080, or `$PORT`) so a remote deployment can serve MCP clients running on
other machines.

Stdio's file-based auth (`SPOND_TOKEN` / `~/.config/spond/tokens.json`) doesn't apply
in HTTP mode — a remote server can't read your local token file, so each
request must carry its own token in an `Authorization: Bearer <token>` header
instead. Sequence:

1. Run `spond-mcli login` locally (saves `~/.config/spond/tokens.json` with
   both `token`, the short-lived access token, and `refreshToken`, a
   long-lived ~3-month refresh token).
2. Put the **refresh token** in the `Authorization: Bearer <token>` header
   field of your MCP client's config for the remote endpoint, e.g.:
   ```bash
   claude mcp add --transport http spond https://your-deployment/mcp \
     --header "Authorization: Bearer $(jq -r .refreshToken ~/.config/spond/tokens.json)"
   ```
   The server detects it's a refresh token and transparently exchanges and
   caches a short-lived access token behind it per request — the connection
   keeps working for the refresh token's full ~3-month lifetime with nothing
   to update on your end. Using the access token directly still works too
   (for compatibility) but stops working once it expires — a client can't
   rotate its own `Authorization` header mid-connection, so there's no way
   for the server to self-heal an access-token-only session.

A `Dockerfile` is included at the repo root for containerized deployment
(builds the project and runs `node dist/cli.js mcp --http`); any host that can
build and run a container from it works (Fly, Dokku, Railway, etc. — nothing
in the image is platform-specific).

## Available Tools

The MCP server provides comprehensive tools for accessing Spond data —
events, posts, group chats/direct messages, and files — including
document conversion capabilities for PDF, DOCX, and XLSX files, and a
unified search across events, posts, and files.
For detailed information about all available tools and their parameters,
see the tool definitions in [src/spond-core.ts](src/spond-core.ts).

## Security Notes

- Store your token securely and don't commit it to version control
- Tokens can expire and may need periodic renewal
- Never include your token directly in MCP configuration files that might be shared

## Development & Testing

### Running Tests

```bash
# Run all tests
npm test

# Run tests with coverage report
npm run test:coverage

# Run integration tests with real API (requires SPOND_TOKEN)
npm run test:integration

# Run tests in watch mode
npm run test:watch
```

### Mock vs Real API Testing

- **Default Mode**: Tests use mock data (no token required)
- **Integration Mode**: Tests against real Spond API (requires `SPOND_TOKEN`)
- **Automatic Fallback**: Real API tests gracefully skip when no token is available

```bash
# Mock mode (default)
npm test

npm run test:integration
```

## License

MIT License - see LICENSE file for details.
