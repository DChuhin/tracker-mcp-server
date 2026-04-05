import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));

function syncMapPath(): string {
  return join(__dirname, "..", "..", "sync-map.json");
}

const mappingEntrySchema = z.object({
  tracker_key: z.string(),
  miro_item_id: z.string(),
  board_id: z.string(),
  last_synced_at: z.string().optional(),
});

const fileSchema = z.object({
  mappings: z.array(mappingEntrySchema),
});

export type MiroSyncMapping = z.infer<typeof mappingEntrySchema>;

let syncMapChain: Promise<void> = Promise.resolve();

function runSyncMapExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = syncMapChain.then(fn);
  syncMapChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readSyncMapFile(): Promise<{ mappings: MiroSyncMapping[] }> {
  const path = syncMapPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return { mappings: [] };
    }
    throw e;
  }
  const parsed = JSON.parse(raw) as unknown;
  return fileSchema.parse(parsed);
}

async function writeSyncMapAtomic(data: { mappings: MiroSyncMapping[] }): Promise<void> {
  const path = syncMapPath();
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const body = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(tmp, body, "utf-8");
  await rename(tmp, path);
}

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function mappingKey(m: MiroSyncMapping): string {
  return `${m.board_id}\t${m.tracker_key}`;
}

export function registerSyncTools(server: McpServer): void {
  server.registerTool(
    "get_miro_sync_map",
    {
      description:
        "Returns the Tracker↔Miro sync map from sync-map.json (board item IDs paired with issue keys). Use before two-way sync: find which issues already map to Miro widgets, or resolve a Miro item ID to a Tracker key. Combine with the Miro MCP server to read/update board content. Optional filters narrow the result.",
      inputSchema: {
        board_id: z.string().optional(),
        tracker_key: z.string().optional(),
      },
    },
    async ({ board_id, tracker_key }) => {
      const data = await runSyncMapExclusive(() => readSyncMapFile());
      let list = data.mappings;
      if (board_id) list = list.filter((m) => m.board_id === board_id);
      if (tracker_key) list = list.filter((m) => m.tracker_key === tracker_key);
      return textResult({
        count: list.length,
        mappings: list,
      });
    },
  );

  server.registerTool(
    "update_miro_sync_map",
    {
      description:
        "Updates sync-map.json with new or changed Tracker↔Miro pairs after creating or matching board items. Writes are serialized so parallel tool calls cannot corrupt the file. Use mode 'upsert' (default) to merge by board_id + tracker_key; use 'replace_all' to set the full mapping list for one board (pass only entries for that board plus other boards' entries you want to keep — safer to read first with get_miro_sync_map). Prefer upsert when adding one pair at a time.",
      inputSchema: {
        entries: z.array(mappingEntrySchema),
        mode: z.enum(["upsert", "replace_all"]).optional().default("upsert"),
        board_id_for_replace: z.string().optional(),
      },
    },
    async ({ entries, mode, board_id_for_replace }) => {
      const now = new Date().toISOString();
      const stamped = entries.map((e) => ({
        ...e,
        last_synced_at: e.last_synced_at ?? now,
      }));

      const result = await runSyncMapExclusive(async () => {
        const data = await readSyncMapFile();
        let mappings: MiroSyncMapping[];

        if (mode === "replace_all") {
          if (!board_id_for_replace) {
            throw new Error(
              "board_id_for_replace is required when mode is replace_all",
            );
          }
          const rest = data.mappings.filter(
            (m) => m.board_id !== board_id_for_replace,
          );
          const map = new Map<string, MiroSyncMapping>();
          for (const m of rest) map.set(mappingKey(m), m);
          for (const m of stamped) {
            if (m.board_id !== board_id_for_replace) {
              throw new Error(
                `replace_all board is ${board_id_for_replace} but entry has board_id ${m.board_id}`,
              );
            }
            map.set(mappingKey(m), m);
          }
          mappings = [...map.values()];
        } else {
          const map = new Map<string, MiroSyncMapping>();
          for (const m of data.mappings) map.set(mappingKey(m), m);
          for (const m of stamped) map.set(mappingKey(m), m);
          mappings = [...map.values()];
        }

        await writeSyncMapAtomic({ mappings });
        return { written: stamped.length, total_mappings: mappings.length };
      });

      return textResult(result);
    },
  );
}
