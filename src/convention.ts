import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));

const conventionSchema = z.object({
  required_fields: z.array(z.string()),
  require_estimate: z.boolean(),
  estimate_field: z.string(),
  required_by_type: z.record(z.string(), z.array(z.string())),
  comment_template: z.string(),
});

export type Convention = z.infer<typeof conventionSchema>;

let conventionCache: Convention | null = null;

export function loadConvention(): Convention {
  if (conventionCache) return conventionCache;
  const path = join(__dirname, "..", "convention.json");
  const raw = readFileSync(path, "utf-8");
  conventionCache = conventionSchema.parse(JSON.parse(raw));
  return conventionCache;
}

export function invalidateConventionCache(): void {
  conventionCache = null;
}

function getField(issue: Record<string, unknown>, field: string): unknown {
  if (field in issue) return issue[field];
  return undefined;
}

function isEmptyField(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  return false;
}

function requiredFieldsForIssue(
  convention: Convention,
  issue: Record<string, unknown>,
): string[] {
  const typeObj = issue.type as { key?: string } | undefined;
  const t = (typeObj?.key || "task").toLowerCase();
  const byType = convention.required_by_type[t];
  if (byType?.length) return byType;
  return convention.required_fields;
}

export function validateIssueAgainstConvention(
  convention: Convention,
  issue: Record<string, unknown>,
): { valid: boolean; violations: string[]; missing_fields: string[] } {
  const missing: string[] = [];
  const fields = requiredFieldsForIssue(convention, issue);
  for (const f of fields) {
    const v = getField(issue, f);
    if (isEmptyField(v)) missing.push(f);
  }
  if (convention.require_estimate) {
    const ef = convention.estimate_field;
    const ev = getField(issue, ef);
    const ok =
      typeof ev === "number" ?
        ev > 0
      : typeof ev === "string" && ev.trim() !== "" && Number(ev) > 0;
    if (!ok) missing.push(ef);
  }
  const violations = missing.map((f) => `Missing or empty required field: ${f}`);
  return {
    valid: violations.length === 0,
    violations,
    missing_fields: missing,
  };
}
