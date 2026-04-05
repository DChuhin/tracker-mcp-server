import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TrackerClient } from "./tracker-client.js";
import { registerChecklistTools } from "./tools/checklist.js";
import { registerReadTools } from "./tools/read.js";
import { registerSyncTools } from "./tools/sync.js";
import { registerValidateTools } from "./tools/validate.js";
import { registerWriteTools } from "./tools/write.js";

const client = new TrackerClient();
const server = new McpServer({
  name: "tracker-mcp-server",
  version: "1.0.0",
});

registerReadTools(server, client);
registerWriteTools(server, client);
registerValidateTools(server, client);
registerChecklistTools(server, client);
registerSyncTools(server);

const transport = new StdioServerTransport();
await server.connect(transport);
