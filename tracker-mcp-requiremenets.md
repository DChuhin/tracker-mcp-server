# Custom Yandex Tracker MCP Server — Requirements & Specification

## Context

This document defines requirements for a custom MCP (Model Context Protocol) server
that exposes Yandex Tracker's REST API as LLM-callable tools. It enables an AI agent
to read, create, and update issues; validate tickets against team conventions; notify
assignees about missing information; and participate in a two-way sync with a Miro board.

### Primary use cases

1. **Backlog reading and querying** — the agent lists, filters, and searches issues
   across queues, sprints, epics, and components.
2. **Issue creation and updates** — the agent creates new issues or updates existing
   ones (fields, status, assignee, links, comments).
3. **Convention validation** — the agent checks whether issues meet the team's
   definition of "complete" and posts a comment requesting missing information from
   the assignee when they do not.
4. **Miro sync** — the agent maps Tracker issues to Miro board items and propagates
   changes in either direction (see sync notes at the end).

### Natural language examples that must work end-to-end

- *"Show me all open issues in the BACK queue without an assignee."*
- *"Create an epic called 'Installation improvements' under component DevX and link
  these 4 issues to it."*
- *"Check all issues in the current sprint — flag any that are missing a description
  or estimate and ask the assignee to fill them in."*
- *"Move issue BACK-42 to In Progress and set the estimate to 3 story points."*
- *"Show me the full hierarchy under epic BACK-10."*
- *"Sync the Done column from our Miro board back to Tracker — mark those issues closed."*

---

## Technical Architecture

```
LLM Host (Cursor / Claude Desktop)
    │
    │  stdio (JSON-RPC 2.0)
    ▼
Custom MCP Server  [Node.js + TypeScript, runs locally]
    │
    │  HTTPS + OAuth token  (configurable base URL)
    ▼
Yandex Tracker REST API
    │  cloud default:      https://api.tracker.yandex.net/v2
    │  self-hosted:        https://tracker.yourcompany.com/api/v2  (via env var)
    ▼
Your Tracker organisation / queues
```

### Transport

- **stdio** — spawned by the MCP host, no separate process to manage.

### Runtime

- Node.js v18+, TypeScript
- Package: `@modelcontextprotocol/sdk`
- Auth: IAM OAuth token stored in `.env`

### Cursor / Claude Desktop config

```json
{
  "mcpServers": {
    "tracker-custom": {
      "command": "node",
      "args": ["/absolute/path/to/tracker-mcp-server/dist/index.js"],
      "env": {
        "TRACKER_TOKEN": "your_iam_oauth_token",
        "TRACKER_ORG_ID": "your_organisation_id",
        "TRACKER_BASE_URL": "https://api.tracker.yandex.net/v2"
      }
    }
  }
}
```

To switch to self-hosted, change only `TRACKER_BASE_URL`:
```
TRACKER_BASE_URL=https://tracker.yourcompany.com/api/v2
```

All tools must use `TRACKER_BASE_URL` — no hardcoded URLs anywhere in the code.

---

## Configuration Files

### `convention.json` — ticket completeness rules

Because the team's ticket convention is not yet formally defined, validation rules
live in a separate JSON file rather than in code. The agent reads this file at
startup and uses it when calling `validate_issue` or `audit_queue`.

```json
{
  "required_fields": ["summary", "description", "assignee", "components"],
  "require_estimate": true,
  "estimate_field": "storyPoints",
  "required_by_type": {
    "bug": ["summary", "description", "assignee", "components", "storyPoints"],
    "task": ["summary", "description", "assignee"],
    "epic": ["summary", "description", "components"]
  },
  "comment_template": "Hi {assignee_name}, this issue is missing the following required fields: {missing_fields}. Could you please fill them in? Thanks."
}
```

This file is edited by the team, not by the agent. The agent only reads it.

---

## Required Tools

---

### 1. `list_issues`

**Description for LLM:**
Lists issues from Yandex Tracker with flexible filtering. Use this to get a set of
issues to work with before reading details, updating, or validating them. Always
call this first when the user asks to "show", "find", "list", or "check" issues.
Returns issue keys, summaries, statuses, assignees, and basic metadata.

**Parameters:**
- `queue` (string, optional) — queue key, e.g. `BACK`. If omitted, searches all queues.
- `status` (string, optional) — e.g. `open`, `inProgress`, `closed`
- `assignee` (string, optional) — Tracker user login
- `component` (string, optional) — component name
- `sprint` (string, optional) — sprint ID or name
- `epic` (string, optional) — epic issue key, e.g. `BACK-10`
- `query` (string, optional) — raw Tracker Query Language string for advanced filters,
  e.g. `"Queue: BACK AND Tags: backend AND Status: Open"`
- `limit` (number, optional, default 50) — max results to return
- `fields` (array of strings, optional) — which fields to include in response;
  default: `key`, `summary`, `status`, `assignee`, `priority`, `components`,
  `sprint`, `storyPoints`, `updatedAt`

**Returns:** Array of issues with requested fields, plus `total_count`.

---

### 2. `get_issue`

**Description for LLM:**
Retrieves full details of a single Yandex Tracker issue by its key (e.g. BACK-42).
Use this when you need the complete picture of one issue: all fields, description,
checklist, links to other issues, and comment count. Call list_issues first if you
don't know the exact key.

**Parameters:**
- `issue_key` (string) — e.g. `BACK-42`
- `include_comments` (boolean, optional, default false) — if true, fetches and
  includes the full comment thread

**Returns:** Full issue object including all fields, description, checklist items,
parent epic, linked issues, and optionally comments.

---

### 3. `create_issue`

**Description for LLM:**
Creates a new issue in Yandex Tracker. Use this when the user asks to create,
add, or log a new task, bug, epic, or story. Always confirm the queue and summary
before creating. After creation, return the new issue key so the user can reference it.

**Parameters:**
- `queue` (string) — queue key, e.g. `BACK`
- `summary` (string) — issue title
- `type` (enum) — `task` | `bug` | `epic` | `story` | `subtask`
- `description` (string, optional) — full description in plain text or Markdown
- `assignee` (string, optional) — Tracker user login
- `priority` (enum, optional) — `blocker` | `critical` | `major` | `normal` | `minor`
- `components` (array of strings, optional) — component names
- `sprint` (string, optional) — sprint ID to add issue to
- `parent` (string, optional) — parent issue key (for subtasks or stories under epics)
- `story_points` (number, optional) — estimate in story points
- `checklist` (array of strings, optional) — checklist item texts to add on creation

**Returns:** Created issue key, URL, and summary.

---

### 4. `update_issue`

**Description for LLM:**
Updates fields on an existing Yandex Tracker issue. Use this to change status,
assignee, priority, estimate, description, components, or any other field. Only
provide the fields you want to change — unspecified fields are left untouched.
Use transition names (e.g. "In Progress", "Done") for status changes, not internal IDs.

**Parameters:**
- `issue_key` (string)
- `summary` (string, optional)
- `description` (string, optional)
- `assignee` (string, optional)
- `status` (string, optional) — transition name, e.g. `"In Progress"`, `"Done"`, `"Closed"`
- `priority` (enum, optional)
- `components` (array of strings, optional)
- `sprint` (string, optional)
- `story_points` (number, optional)
- `parent` (string, optional) — re-parent to a different epic/story

**Returns:** Updated issue key and changed fields.

---

### 5. `add_comment`

**Description for LLM:**
Adds a comment to a Yandex Tracker issue. Use this to post information, ask
questions, or notify the assignee about something. When writing comments on behalf
of the agent, always start with a brief note that this is an automated message so
assignees are not confused about the source.

**Parameters:**
- `issue_key` (string)
- `text` (string) — comment body in plain text or Markdown
- `mention` (array of strings, optional) — Tracker user logins to mention (@ notify)

**Returns:** Comment ID and creation timestamp.

---

### 6. `link_issues`

**Description for LLM:**
Creates a typed link between two Yandex Tracker issues. Use this to connect related
issues, mark blockers, set parent-child relationships, or indicate duplicates.
Choose the link type that most accurately describes the relationship.

**Parameters:**
- `from_key` (string) — source issue key
- `to_key` (string) — target issue key
- `link_type` (enum) — `relates` | `blocks` | `is_blocked_by` | `duplicates`
  | `is_duplicated_by` | `subtask` | `epic`

**Returns:** Confirmation with both issue keys and link type.

---

### 7. `get_epic_tree`

**Description for LLM:**
Returns the full hierarchy under an epic: the epic itself, all stories/tasks
directly linked to it, and their subtasks. Use this when the user wants to see
the full breakdown of a feature or initiative, or when you need to understand
the structure before making changes to a whole feature area.

**Parameters:**
- `epic_key` (string) — key of the epic, e.g. `BACK-10`
- `include_closed` (boolean, optional, default false) — whether to include closed issues

**Returns:** Tree structure with the epic at root, children nested under their parents,
each node containing key, summary, status, assignee, and story_points.

---

### 8. `list_queue_sprints`

**Description for LLM:**
Lists all sprints for a given queue, ordered by start date. Use this to find sprint
IDs or names when the user refers to "current sprint", "next sprint", or a sprint by
approximate name. Returns sprint status (active, upcoming, closed) so you can identify
the current one.

**Parameters:**
- `queue` (string) — queue key

**Returns:** Array of sprints with id, name, status, start date, end date, issue count.

---

### 9. `list_components`

**Description for LLM:**
Lists all components defined in a Yandex Tracker queue. Use this to validate
component names before creating or updating issues, or to show the user what
components exist. Component names must match exactly when used in other tools.

**Parameters:**
- `queue` (string, optional) — if omitted, returns components across all queues

**Returns:** Array of components with id, name, queue, and description.

---

### 10. `validate_issue`

**Description for LLM:**
Checks whether a single issue meets the team's ticket convention as defined in
convention.json. Returns a list of missing or incomplete fields. Does NOT
automatically post a comment — use add_comment separately if you want to notify
the assignee. Use this when the user asks to "check", "review", or "audit" a
specific ticket.

**Parameters:**
- `issue_key` (string)

**Returns:**
- `is_valid` (boolean)
- `missing_fields` (array of strings) — field names that are absent or empty
- `violations` (array of strings) — human-readable descriptions of each problem
- `assignee_login` (string) — login of the current assignee, to use in add_comment

---

### 11. `audit_queue`

**Description for LLM:**
Validates all open issues in a queue (or sprint) against the team's ticket
convention. For each non-compliant issue, optionally posts a comment asking the
assignee to fix it. Use this for batch backlog health checks. Always confirm with
the user before posting comments — show the list of violations first.

**Parameters:**
- `queue` (string) — queue key
- `sprint` (string, optional) — limit to a specific sprint
- `post_comments` (boolean, default false) — if true, posts a comment on each
  non-compliant issue using the template from convention.json
- `dry_run` (boolean, default true) — if true, returns violations without posting
  anything; always default to dry_run=true unless the user explicitly confirms

**Returns:**
- `total_checked` (number)
- `violations` (array) — each entry has issue_key, summary, assignee, missing_fields
- `comments_posted` (number) — 0 if dry_run

---

### 12. `search_issues`

**Description for LLM:**
Searches issues using Yandex Tracker Query Language (YQL). Use this for complex
queries that list_issues cannot express with its simple filters — for example,
combining multiple conditions, searching by text, or filtering by custom fields.
If you're unsure of YQL syntax, prefer list_issues with individual parameters.

**Parameters:**
- `query` (string) — full YQL query string,
  e.g. `"Queue: BACK AND Status: Open AND Assignee: me() AND Tags: backend"`
- `limit` (number, optional, default 50)

**Returns:** Same format as list_issues.

---

### 13. `get_miro_sync_map`

**Description for LLM:**
Reads the Miro↔Tracker sync mapping from the local sync-map.json file. Returns
a list of pairs: each Miro item ID mapped to a Tracker issue key. Use this before
any sync operation to understand what is already linked so you don't create duplicates.

**Parameters:** none

**Returns:** Array of `{ miro_item_id, tracker_key, last_synced_at }` entries.

---

### 14. `update_miro_sync_map`

**Description for LLM:**
Writes or updates an entry in the local sync-map.json file linking a Miro item ID
to a Tracker issue key. Call this after successfully creating or matching a pair so
future sync operations can find the relationship. This does not call any external API
— it only writes to the local file.

**Parameters:**
- `miro_item_id` (string)
- `tracker_key` (string)

**Returns:** Confirmation with the written entry.

---

## Miro Sync Design Notes

The sync between Tracker and Miro is not a real-time background process — it is
**agent-driven and on-demand**. The user asks the agent to sync, and the agent
executes a sequence of tool calls to reconcile state.

### Sync map

A local `sync-map.json` file stores the ID mapping:

```json
[
  { "miro_item_id": "3458764666514954928", "tracker_key": "BACK-42", "last_synced_at": "2026-03-01T10:00:00Z" },
  { "miro_item_id": "3458764666514954929", "tracker_key": "BACK-43", "last_synced_at": "2026-03-01T10:00:00Z" }
]
```

### Tracker → Miro flow (typical: export sprint to board)

1. Agent calls `list_issues` with sprint filter
2. Agent calls `get_miro_sync_map` to find already-mapped items
3. For unmapped issues: agent calls Miro MCP server `create_sticky_note` or
   `create_shape`, then `update_miro_sync_map` with the new pair
4. For already-mapped issues: agent calls Miro MCP server to update existing item content

### Miro → Tracker flow (typical: planning session results back to Tracker)

1. Agent reads Miro board via Miro MCP server `list_board_items`
2. Agent calls `get_miro_sync_map` to match Miro item IDs to Tracker keys
3. For matched items: agent calls `update_issue` to apply changes
4. For unmatched Miro items (new stickies added during session): agent calls
   `create_issue` then `update_miro_sync_map`

### Conflict rule (default)

Tracker is the source of truth for status and assignee.
Miro is the source of truth for position and grouping.
When both have changed since `last_synced_at`, the agent asks the user to decide.

---

## Acceptance Criteria

### Agent can query the backlog

Given a queue key, the agent returns all open issues without assignees, grouped
by component, with story points summed per component.

### Agent can create a full epic structure

Given a description of a feature, the agent creates an epic, three stories under
it, links them correctly, and assigns components — all in one conversation turn.

### Agent validates a sprint before planning

Given a sprint name, the agent audits all issues, returns a readable violation
report (dry run), and — after user confirmation — posts comments on non-compliant
tickets using the convention.json template.

### Agent syncs a planning board back to Tracker

After a Miro planning session, the agent reads new sticky notes from the board,
creates corresponding Tracker issues, and updates sync-map.json — without touching
items that already existed in both systems.

### Configuration survives code updates

Changing `convention.json` or `TRACKER_BASE_URL` is sufficient to adapt to a new
team convention or to switch from cloud to self-hosted. No code changes required.

---

## Project Structure

```
tracker-mcp-server/
├── src/
│   ├── index.ts              # MCP server entry, tool registration
│   ├── tracker-client.ts     # Tracker REST API wrapper, base URL from env
│   ├── tools/
│   │   ├── read.ts           # list_issues, get_issue, search_issues,
│   │   │                     # get_epic_tree, list_queue_sprints, list_components
│   │   ├── write.ts          # create_issue, update_issue, add_comment, link_issues
│   │   ├── validate.ts       # validate_issue, audit_queue
│   │   └── sync.ts           # get_miro_sync_map, update_miro_sync_map
│   └── convention.ts         # loads and parses convention.json
├── convention.json           # team's ticket completeness rules (edited by humans)
├── sync-map.json             # Miro↔Tracker ID mapping (written by agent)
├── .env                      # secrets, never committed
├── .env.example              # template
├── package.json
└── tsconfig.json
```

---

## Environment Setup

```bash
npm init -y
npm install @modelcontextprotocol/sdk zod node-fetch dotenv
npm install -D typescript @types/node tsx
```

`.env`:
```
TRACKER_TOKEN=your_iam_oauth_token
TRACKER_ORG_ID=your_organisation_id
TRACKER_BASE_URL=https://api.tracker.yandex.net/v2
```

For self-hosted, only change `TRACKER_BASE_URL`:
```
TRACKER_BASE_URL=https://tracker.yourcompany.com/api/v2
```

### Getting a Tracker OAuth token (cloud)

1. Go to https://oauth.yandex.com
2. Create an app with scopes: `tracker:read`, `tracker:write`
3. Get an IAM token via the OAuth flow
4. Set as `TRACKER_TOKEN` in `.env`

For self-hosted, token format and auth endpoint may differ — check your
organisation's Tracker admin for the correct auth URL.

---

## Implementation Notes

- All API calls must send headers:
  `Authorization: OAuth {TRACKER_TOKEN}` and `X-Org-ID: {TRACKER_ORG_ID}`
- Self-hosted instances may use `Authorization: Bearer` instead of `OAuth` —
  make the auth scheme configurable via `TRACKER_AUTH_SCHEME` env var
  (default: `OAuth`)
- Status transitions require a separate `POST /issues/{key}/transitions/{id}/_execute`
  call — fetch available transitions first with `GET /issues/{key}/transitions`
- YQL queries go to `POST /issues/_search` with body `{ "query": "..." }`
- Checklist items are a sub-resource: `POST /issues/{key}/checklistItems`
- The `audit_queue` tool should process issues in batches of 10 and respect a
  ~200ms delay between comment posts to avoid rate limiting
- `sync-map.json` should be read/written with file locking to prevent corruption
  if the agent issues parallel calls
- All tool descriptions must explicitly state preconditions (e.g. "call list_issues
  first if you don't have the key") — this is what the LLM reads to sequence calls correctly
