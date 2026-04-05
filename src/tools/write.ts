import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrackerClient } from "../tracker-client.js";

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

/** Component refs for POST /issues: objects with id or name (not `display`). */
function mapComponents(
  idsOrNames: string[],
): Array<{ id: string | number } | { name: string }> {
  const uuidLike = /^[0-9a-f-]{36}$/i;
  const numericId = /^\d+$/;
  return idsOrNames.map((c) => {
    if (uuidLike.test(c)) return { id: c };
    if (numericId.test(c)) return { id: Number(c) };
    return { name: c };
  });
}

/** PATCH `components.set` often accepts numeric ids as scalars (see Tracker common-format). */
function mapComponentsForPatchSet(
  idsOrNames: string[],
): Array<string | number | { id: string | number } | { name: string }> {
  const uuidLike = /^[0-9a-f-]{36}$/i;
  const numericId = /^\d+$/;
  return idsOrNames.map((c) => {
    if (numericId.test(c)) return Number(c);
    if (uuidLike.test(c)) return { id: c };
    return { name: c };
  });
}

const linkTypeSchema = z.enum([
  "relates",
  "blocks",
  "is_blocked_by",
  "duplicates",
  "is_duplicated_by",
  "subtask",
  "epic",
]);

export function registerWriteTools(server: McpServer, client: TrackerClient): void {
  server.registerTool(
    "create_issue",
    {
      description:
        "Creates a new Tracker issue. Always confirm queue and summary before creating. Returns the new issue key so the user can reference it immediately.",
      inputSchema: {
        queue: z.string(),
        summary: z.string(),
        type: z.string().optional().default("task"),
        description: z.string().optional(),
        assignee: z.string().optional(),
        priority: z.string().optional(),
        components: z.array(z.string()).optional(),
        sprint: z.string().optional(),
        parent: z.string().optional(),
        story_points: z.number().optional(),
        checklist: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
      },
    },
    async (args) => {
      const body: Record<string, unknown> = {
        summary: args.summary,
        queue: { key: args.queue },
        type: { key: args.type },
      };
      if (args.description !== undefined) body.description = args.description;
      if (args.tags?.length) body.tags = args.tags;
      if (args.assignee !== undefined) body.assignee = args.assignee;
      if (args.priority !== undefined) body.priority = args.priority;
      if (args.components?.length) {
        body.components = mapComponents(args.components);
      }
      if (args.sprint !== undefined) {
        const uuidLike = /^[0-9a-f-]{36}$/i;
        body.sprint = [
          uuidLike.test(args.sprint) ?
            { id: args.sprint }
          : { display: args.sprint },
        ];
      }
      if (args.parent !== undefined) body.parent = { key: args.parent };
      if (args.story_points !== undefined) body.storyPoints = args.story_points;
      const created = (await client.post("/issues", body)) as Record<
        string,
        unknown
      >;
      const newKey = String(created.key || "");
      if (args.checklist?.length && newKey) {
        const enc = encodeURIComponent(newKey);
        for (const line of args.checklist) {
          await client.post(`/issues/${enc}/checklistItems`, { text: line });
        }
      }
      return textResult(created);
    },
  );

  server.registerTool(
    "update_issue",
    {
      description:
        "Updates fields on an existing issue. Only changed fields need to be provided. Pass assignee as an empty string to clear assignee (sends null); some Cloud orgs or queues reject this and require an assignee. For status changes, use the transition flow: first GET /issues/{key}/transitions, then POST /issues/{key}/transitions/{id}/_execute. Do not attempt to set status directly as a field — it will fail silently.",
      inputSchema: {
        issue_key: z.string(),
        summary: z.string().optional(),
        description: z.string().optional(),
        assignee: z.string().optional(),
        status: z.string().optional(),
        priority: z.string().optional(),
        components: z.array(z.string()).optional(),
        story_points: z.number().optional(),
        parent: z.string().optional(),
      },
    },
    async (args) => {
      const key = encodeURIComponent(args.issue_key);
      const patchBody: Record<string, unknown> = {};
      if (args.summary !== undefined) patchBody.summary = args.summary;
      if (args.description !== undefined) patchBody.description = args.description;
      if (args.assignee !== undefined) {
        patchBody.assignee = args.assignee === "" ? null : args.assignee;
      }
      if (args.priority !== undefined) patchBody.priority = args.priority;
      if (args.components !== undefined) {
        patchBody.components = {
          set:
            args.components.length === 0 ?
              []
            : mapComponentsForPatchSet(args.components),
        };
      }
      if (args.story_points !== undefined) {
        patchBody.storyPoints = args.story_points;
      }
      if (args.parent !== undefined) patchBody.parent = { key: args.parent };

      let updated: unknown = null;
      if (Object.keys(patchBody).length > 0) {
        updated = await client.patch(`/issues/${key}`, patchBody);
      }

      let transitionResult: unknown = null;
      if (args.status !== undefined) {
        const transitions = (await client.get(
          `/issues/${key}/transitions`,
        )) as Record<string, unknown>[];
        const list = Array.isArray(transitions) ? transitions : [];
        const want = args.status.trim().toLowerCase();
        const match = list.find((t) => {
          const to = t.to as { key?: string; display?: string } | undefined;
          const k = to?.key?.toLowerCase();
          const d = to?.display?.toLowerCase();
          return k === want || d === want;
        });
        if (!match?.id) {
          throw new Error(
            `No transition found to status "${args.status}". Available: ${list
              .map((t) => {
                const to = t.to as { key?: string; display?: string };
                return to?.key || to?.display;
              })
              .filter(Boolean)
              .join(", ")}`,
          );
        }
        const tid = encodeURIComponent(String(match.id));
        transitionResult = await client.post(
          `/issues/${key}/transitions/${tid}/_execute`,
          {},
        );
      }

      return textResult({ patched: updated, transition: transitionResult });
    },
  );

  server.registerTool(
    "add_comment",
    {
      description:
        "Adds a comment to an issue. When posting on behalf of the agent, always begin the comment with '[AI Agent]:' so assignees know it is automated.",
      inputSchema: {
        issue_key: z.string(),
        text: z.string(),
        mention: z.array(z.string()).optional(),
      },
    },
    async ({ issue_key, text, mention }) => {
      const key = encodeURIComponent(issue_key);
      const body: Record<string, unknown> = { text, markupType: "md" };
      if (mention?.length) body.summonees = mention;
      const created = await client.post(`/issues/${key}/comments`, body);
      return textResult(created);
    },
  );

  server.registerTool(
    "link_issues",
    {
      description:
        "Creates a typed link between two issues. Use to connect related work, mark blockers, or set parent-child relationships.",
      inputSchema: {
        from_key: z.string(),
        to_key: z.string(),
        link_type: linkTypeSchema,
      },
    },
    async ({ from_key, to_key, link_type }) => {
      const enc = encodeURIComponent(from_key);
      const body = {
        relationship: link_type,
        issue: { key: to_key },
      };
      const result = await client.post(`/issues/${enc}/links`, body);
      return textResult(result);
    },
  );
}
