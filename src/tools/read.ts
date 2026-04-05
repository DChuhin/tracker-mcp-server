import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrackerClient } from "../tracker-client.js";

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function asIssueArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data as Record<string, unknown>[];
  }
  if (data && typeof data === "object" && Array.isArray((data as { issues?: unknown }).issues)) {
    return (data as { issues: Record<string, unknown>[] }).issues;
  }
  return [];
}

function pickIssueCard(issue: Record<string, unknown>) {
  return {
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    assignee: issue.assignee,
    priority: issue.priority,
    components: issue.components,
    sprint: issue.sprint,
    storyPoints: issue.storyPoints,
    updatedAt: issue.updatedAt,
  };
}

export function buildListIssuesQuery(filters: {
  queue?: string;
  status?: string;
  assignee?: string;
  component?: string;
  sprint?: string;
  epic?: string;
}): string {
  const parts: string[] = [];
  if (filters.queue) parts.push(`Queue: ${filters.queue}`);
  if (filters.status) {
    const s = filters.status.includes(" ") ? `"${filters.status}"` : filters.status;
    parts.push(`Status: ${s}`);
  }
  if (filters.assignee) parts.push(`Assignee: ${filters.assignee}`);
  if (filters.component) {
    const c =
      filters.component.includes(" ") ? `"${filters.component}"` : filters.component;
    parts.push(`Component: ${c}`);
  }
  if (filters.sprint) {
    const sp =
      filters.sprint.includes(" ") ? `"${filters.sprint}"` : filters.sprint;
    parts.push(`Sprint: ${sp}`);
  }
  if (filters.epic) parts.push(`Epic: ${filters.epic}`);
  const filterExpr = parts.length ? parts.join(" AND ") : "";
  const sort = '"Sort by": Updated DESC';
  return filterExpr ? `${filterExpr} ${sort}` : sort;
}

function otherLinkEndpoint(
  link: Record<string, unknown>,
  currentKey: string,
): { key: string; display?: string } | null {
  const obj = link.object as { key?: string; display?: string } | undefined;
  const sub = link.subject as { key?: string; display?: string } | undefined;
  if (obj?.key === currentKey && sub?.key) {
    return { key: sub.key, display: sub.display };
  }
  if (sub?.key === currentKey && obj?.key) {
    return { key: obj.key, display: obj.display };
  }
  if (obj?.key && obj.key !== currentKey) {
    return { key: obj.key, display: obj.display };
  }
  if (sub?.key && sub.key !== currentKey) {
    return { key: sub.key, display: sub.display };
  }
  return null;
}

function isClosedIssue(issue: Record<string, unknown>): boolean {
  const st = issue.status as { key?: string } | undefined;
  const k = st?.key?.toLowerCase();
  return k === "closed" || k === "done" || k === "resolved";
}

export function registerReadTools(server: McpServer, client: TrackerClient): void {
  server.registerTool(
    "get_myself",
    {
      description:
        "Verifies API credentials and returns the current authenticated user's login, display name, and email. Call this first in any new session to confirm the connection is working before calling other tools.",
    },
    async () => {
      const me = await client.get("/myself");
      return textResult(me);
    },
  );

  server.registerTool(
    "list_issues",
    {
      description:
        "Lists Tracker issues with optional filters. Use this when the user asks to show, find, list, or check issues. Returns key, summary, status, assignee, priority, components, sprint, storyPoints. Always call this before update_issue or add_comment if you only have a description and not an issue key.",
      inputSchema: {
        queue: z.string().optional(),
        status: z.string().optional(),
        assignee: z.string().optional(),
        component: z.string().optional(),
        sprint: z.string().optional(),
        epic: z.string().optional(),
        limit: z.number().int().positive().max(500).optional().default(50),
      },
    },
    async (args) => {
      const query = buildListIssuesQuery(args);
      const raw = await client.post(`/issues/_search?perPage=${args.limit}`, {
        query,
      });
      const rows = asIssueArray(raw).map(pickIssueCard);
      return textResult(rows);
    },
  );

  server.registerTool(
    "get_issue",
    {
      description:
        "Gets full details of a single issue by key (e.g. BACK-42). Use when you need the complete picture: all fields, description, checklist, linked issues. Use list_issues first if you do not have the exact key.",
      inputSchema: {
        issue_key: z.string(),
        include_comments: z.boolean().optional().default(false),
        include_checklist: z.boolean().optional().default(false),
      },
    },
    async ({ issue_key, include_comments, include_checklist }) => {
      const key = encodeURIComponent(issue_key);
      const issue = (await client.get(`/issues/${key}`)) as Record<
        string,
        unknown
      >;
      let merged: Record<string, unknown> = { ...issue };
      if (include_checklist) {
        const raw = await client.get(`/issues/${key}/checklistItems`);
        const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
        merged = { ...merged, checklist_items: items };
      }
      if (!include_comments) {
        return textResult(merged);
      }
      const comments = await client.get(`/issues/${key}/comments`);
      return textResult({ ...merged, comments });
    },
  );

  server.registerTool(
    "search_issues",
    {
      description:
        "Searches issues using a raw Yandex Tracker Query Language (YQL) string. Use for complex filters that list_issues cannot express. Example query: 'Queue: BACK AND Status: Open AND Tags: backend'. Prefer list_issues for simple cases.",
      inputSchema: {
        query: z.string(),
        limit: z.number().int().positive().max(500).optional().default(50),
      },
    },
    async ({ query, limit }) => {
      const raw = await client.post(`/issues/_search?perPage=${limit}`, {
        query,
      });
      const rows = asIssueArray(raw).map(pickIssueCard);
      return textResult(rows);
    },
  );

  server.registerTool(
    "search_issues_scroll",
    {
      description:
        "Scrollable issue search for very large result sets (10k+ matches). First call: pass query (YQL) and optional per_scroll (max 1000), scroll_type (sorted|unsorted), scroll_ttl_millis. Returns issues plus next_scroll_id — pass that id back with the SAME query on the next call until next_scroll_id is null. Do not use queue-only search body here; use a query or filter-style search per Tracker API scroll rules.",
      inputSchema: {
        query: z.string(),
        scroll_id: z.string().optional(),
        per_scroll: z.number().int().positive().max(1000).optional().default(100),
        scroll_type: z.enum(["sorted", "unsorted"]).optional().default("sorted"),
        scroll_ttl_millis: z.number().int().positive().optional().default(60_000),
      },
    },
    async (args) => {
      const ttl = args.scroll_ttl_millis;
      let path: string;
      if (args.scroll_id) {
        const sid = encodeURIComponent(args.scroll_id);
        path = `/issues/_search?scrollId=${sid}&scrollTTLMillis=${ttl}`;
      } else {
        const st = encodeURIComponent(args.scroll_type);
        path = `/issues/_search?scrollType=${st}&perScroll=${args.per_scroll}&scrollTTLMillis=${ttl}`;
      }
      const { data, headers } = await client.postWithHeaders(path, {
        query: args.query,
      });
      const rows = asIssueArray(data).map(pickIssueCard);
      const nextScrollId = headers.get("x-scroll-id");
      const totalCount = headers.get("x-total-count");
      return textResult({
        issues: rows,
        next_scroll_id: nextScrollId,
        total_count: totalCount,
        done: !nextScrollId,
      });
    },
  );

  server.registerTool(
    "get_epic_tree",
    {
      description:
        "Returns the full child hierarchy under an epic: stories, tasks, and subtasks nested under their parents. Use when the user wants to see the full breakdown of a feature or initiative.",
      inputSchema: {
        epic_key: z.string(),
        include_closed: z.boolean().optional().default(false),
      },
    },
    async ({ epic_key, include_closed }) => {
      const visited = new Set<string>();
      visited.add(epic_key);
      type Node = {
        key: string;
        display?: string;
        depth: number;
        children: Node[];
      };

      async function loadChildren(
        key: string,
        depth: number,
      ): Promise<Node[]> {
        if (depth >= 2) return [];
        const enc = encodeURIComponent(key);
        const linksRaw = await client.get(`/issues/${enc}/links`);
        const links = Array.isArray(linksRaw) ? linksRaw : [];
        const nodes: Node[] = [];
        for (const link of links as Record<string, unknown>[]) {
          const other = otherLinkEndpoint(link, key);
          if (!other?.key || visited.has(other.key)) continue;
          const childKey = other.key;
          const issue = (await client.get(
            `/issues/${encodeURIComponent(childKey)}`,
          )) as Record<string, unknown>;
          if (!include_closed && isClosedIssue(issue)) continue;
          visited.add(childKey);
          const node: Node = {
            key: childKey,
            display: (issue.summary as string) || other.display,
            depth: depth + 1,
            children: [],
          };
          if (depth + 1 < 2) {
            node.children = await loadChildren(childKey, depth + 1);
          }
          nodes.push(node);
        }
        return nodes;
      }

      const rootEnc = encodeURIComponent(epic_key);
      const epic = (await client.get(`/issues/${rootEnc}`)) as Record<
        string,
        unknown
      >;
      const tree = {
        epic: { key: epic_key, summary: epic.summary },
        children: await loadChildren(epic_key, 0),
      };
      return textResult(tree);
    },
  );

  server.registerTool(
    "list_queue_sprints",
    {
      description:
        "Lists all sprints for a queue ordered by start date, with status (active/upcoming/closed). Use this to find the current sprint ID or to resolve a sprint name the user mentioned.",
      inputSchema: {
        queue: z.string(),
      },
    },
    async ({ queue }) => {
      const enc = encodeURIComponent(queue);
      const raw = await client.get(`/queues/${enc}/sprints`);
      const list = Array.isArray(raw) ? raw : [];
      const now = Date.now();
      type SprintRow = Record<string, unknown> & { derivedStatus: string };
      const enriched: SprintRow[] = (list as Record<string, unknown>[]).map(
        (sp) => {
          const start = sp.startDate ? Date.parse(String(sp.startDate)) : NaN;
          const end = sp.endDate ? Date.parse(String(sp.endDate)) : NaN;
          let derivedStatus: "active" | "upcoming" | "closed" = "upcoming";
          if (!Number.isNaN(end) && now > end) derivedStatus = "closed";
          else if (
            !Number.isNaN(start) &&
            !Number.isNaN(end) &&
            now >= start &&
            now <= end
          ) {
            derivedStatus = "active";
          } else if (!Number.isNaN(start) && now < start) {
            derivedStatus = "upcoming";
          } else if (!Number.isNaN(start) && Number.isNaN(end) && now >= start) {
            derivedStatus = "active";
          }
          return { ...sp, derivedStatus };
        },
      );
      enriched.sort((a, b) => {
        const as = a.startDate ? Date.parse(String(a.startDate)) : 0;
        const bs = b.startDate ? Date.parse(String(b.startDate)) : 0;
        return as - bs;
      });
      return textResult(enriched);
    },
  );

  server.registerTool(
    "list_components",
    {
      description:
        "Lists all components in a queue. Use this to validate component names before creating or updating issues. Component names must match exactly.",
      inputSchema: {
        queue: z.string().optional(),
      },
    },
    async ({ queue }) => {
      const q = queue ? `?queue=${encodeURIComponent(queue)}` : "";
      const raw = await client.get(`/components${q}`);
      return textResult(raw);
    },
  );
}
