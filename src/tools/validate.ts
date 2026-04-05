import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  loadConvention,
  validateIssueAgainstConvention,
} from "../convention.js";
import type { TrackerClient } from "../tracker-client.js";
import { buildListIssuesQuery } from "./read.js";

const COMMENT_POST_DELAY_MS = 200;
const AUDIT_PER_PAGE = 200;

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function asIssueArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === "object" && Array.isArray((data as { issues?: unknown }).issues)) {
    return (data as { issues: Record<string, unknown>[] }).issues;
  }
  return [];
}

export function registerValidateTools(server: McpServer, client: TrackerClient): void {
  server.registerTool(
    "validate_issue",
    {
      description:
        "Checks whether one issue satisfies the team's ticket convention defined in convention.json. Returns a list of missing fields and violations. Does NOT post a comment automatically — use add_comment separately after showing the user the violations first.",
      inputSchema: {
        issue_key: z.string(),
      },
    },
    async ({ issue_key }) => {
      const convention = loadConvention();
      const key = encodeURIComponent(issue_key);
      const issue = (await client.get(`/issues/${key}`)) as Record<
        string,
        unknown
      >;
      const check = validateIssueAgainstConvention(convention, issue);
      const assignee = issue.assignee as { login?: string } | undefined;
      return textResult({
        issue_key,
        ...check,
        is_valid: check.valid,
        assignee_login: assignee?.login ?? null,
      });
    },
  );

  server.registerTool(
    "audit_queue",
    {
      description:
        "Validates all open issues in a queue against convention.json and returns a violation report. Always run as dry_run=true first and show the user the results before posting any comments. Only set post_comments=true after the user explicitly confirms. Comment posts are throttled (~200ms between each, plus an extra ~200ms after every 10 posts) to reduce rate-limit risk.",
      inputSchema: {
        queue: z.string(),
        sprint: z.string().optional(),
        post_comments: z.boolean().optional().default(false),
        dry_run: z.boolean().optional().default(true),
      },
    },
    async ({ queue, sprint, post_comments, dry_run }) => {
      const convention = loadConvention();
      const query = buildListIssuesQuery({
        queue,
        sprint,
        status: "open",
      });

      const raw = await client.post(`/issues/_search?perPage=${AUDIT_PER_PAGE}`, {
        query,
      });
      const issues = asIssueArray(raw);

      const report: {
        issue_key: string;
        valid: boolean;
        violations: string[];
        missing_fields: string[];
        comment_posted?: boolean;
      }[] = [];

      let commentsPosted = 0;
      for (let i = 0; i < issues.length; i += 1) {
        const issue = issues[i]!;
        const key = String(issue.key || "");
        if (!key) continue;
        const check = validateIssueAgainstConvention(convention, issue);
        const row: (typeof report)[0] = {
          issue_key: key,
          valid: check.valid,
          violations: check.violations,
          missing_fields: check.missing_fields,
        };
        if (!check.valid && post_comments && !dry_run) {
          if (commentsPosted > 0) await delay(COMMENT_POST_DELAY_MS);
          const assignee = issue.assignee as
            | { display?: string; id?: string }
            | undefined;
          const assigneeName = assignee?.display || assignee?.id || "there";
          const missingList = check.missing_fields.join(", ");
          const text = convention.comment_template
            .replace("{assignee_name}", assigneeName)
            .replace("{missing_fields}", missingList);
          await client.post(`/issues/${encodeURIComponent(key)}/comments`, {
            text,
            markupType: "md",
          });
          row.comment_posted = true;
          commentsPosted += 1;
          if (commentsPosted % 10 === 0) await delay(COMMENT_POST_DELAY_MS);
        }
        report.push(row);
      }

      return textResult({
        queue,
        sprint: sprint ?? null,
        dry_run,
        post_comments,
        issues_scanned: report.length,
        invalid_count: report.filter((r) => !r.valid).length,
        results: report,
      });
    },
  );
}
