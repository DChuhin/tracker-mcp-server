import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrackerClient } from "../tracker-client.js";

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function normalizeChecklistPayload(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === "object") return [data as Record<string, unknown>];
  return [];
}

export function registerChecklistTools(
  server: McpServer,
  client: TrackerClient,
): void {
  server.registerTool(
    "list_checklist_items",
    {
      description:
        "Lists all checklist items on an issue. Use get_issue with include_checklist or this tool to obtain item ids before update_checklist_item or delete_checklist_item.",
      inputSchema: {
        issue_key: z.string(),
      },
    },
    async ({ issue_key }) => {
      const key = encodeURIComponent(issue_key);
      const raw = await client.get(`/issues/${key}/checklistItems`);
      const items = normalizeChecklistPayload(raw);
      return textResult({ issue_key, items });
    },
  );

  server.registerTool(
    "add_checklist_item",
    {
      description:
        "Adds one checklist row to an issue. Only text is required; optional checked, assignee (login or id), and deadline (date ISO string + deadlineType, default date).",
      inputSchema: {
        issue_key: z.string(),
        text: z.string(),
        checked: z.boolean().optional(),
        assignee: z.string().optional(),
        deadline_date: z.string().optional(),
        deadline_type: z.enum(["date", "quarter"]).optional().default("date"),
      },
    },
    async (args) => {
      const key = encodeURIComponent(args.issue_key);
      const body: Record<string, unknown> = { text: args.text };
      if (args.checked !== undefined) body.checked = args.checked;
      if (args.assignee !== undefined) body.assignee = args.assignee;
      if (args.deadline_date !== undefined) {
        body.deadline = {
          date: args.deadline_date,
          deadlineType: args.deadline_type,
        };
      }
      const result = await client.post(`/issues/${key}/checklistItems`, body);
      return textResult(result);
    },
  );

  server.registerTool(
    "update_checklist_item",
    {
      description:
        "Updates one checklist item by its id (from list_checklist_items). The Tracker API requires the item text on each edit — if you omit text, the current text is loaded automatically. Pass checked/assignee/deadline only when changing them.",
      inputSchema: {
        issue_key: z.string(),
        item_id: z.string(),
        text: z.string().optional(),
        checked: z.boolean().optional(),
        assignee: z.string().optional(),
        deadline_date: z.string().optional().nullable(),
        deadline_type: z.enum(["date", "quarter"]).optional().default("date"),
      },
    },
    async (args) => {
      const ikey = encodeURIComponent(args.issue_key);
      const iid = encodeURIComponent(args.item_id);
      let text = args.text;
      if (text === undefined) {
        const raw = await client.get(`/issues/${ikey}/checklistItems`);
        const items = normalizeChecklistPayload(raw);
        const found = items.find((it) => String(it.id) === args.item_id);
        if (!found?.text) {
          throw new Error(
            `Checklist item ${args.item_id} not found or has no text on issue ${args.issue_key}`,
          );
        }
        text = String(found.text);
      }
      const patch: Record<string, unknown> = { text };
      if (args.checked !== undefined) patch.checked = args.checked;
      if (args.assignee !== undefined) patch.assignee = args.assignee;
      if (args.deadline_date !== undefined) {
        if (args.deadline_date === null) {
          patch.deadline = null;
        } else {
          patch.deadline = {
            date: args.deadline_date,
            deadlineType: args.deadline_type,
          };
        }
      }
      const result = await client.patch(
        `/issues/${ikey}/checklistItems/${iid}`,
        [patch],
      );
      return textResult(result);
    },
  );

  server.registerTool(
    "delete_checklist_item",
    {
      description:
        "Removes a single checklist item from an issue. Requires the checklist item id from list_checklist_items.",
      inputSchema: {
        issue_key: z.string(),
        item_id: z.string(),
      },
    },
    async ({ issue_key, item_id }) => {
      const ikey = encodeURIComponent(issue_key);
      const iid = encodeURIComponent(item_id);
      const result = await client.delete(`/issues/${ikey}/checklistItems/${iid}`);
      return textResult(result);
    },
  );

  server.registerTool(
    "clear_issue_checklist",
    {
      description:
        "Deletes the entire checklist on an issue (all items at once). Destructive — confirm with the user before calling.",
      inputSchema: {
        issue_key: z.string(),
      },
    },
    async ({ issue_key }) => {
      const key = encodeURIComponent(issue_key);
      const result = await client.delete(`/issues/${key}/checklistItems`);
      return textResult(result);
    },
  );
}
