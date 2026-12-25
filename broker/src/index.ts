import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseBrokerConfig } from "./config.ts";
import { createMcpServer } from "./mcp.ts";
import { buildBroker, startPolling } from "./server.ts";

const config = parseBrokerConfig();
const broker = await buildBroker(config);
const stopPolling = startPolling({
	registry: broker.registry,
	store: broker.store,
	waiters: broker.waiters,
	t3: broker.t3,
	pollMs: config.pollMs,
});
const server = createMcpServer(broker);
await server.connect(new StdioServerTransport());

let shuttingDown = false;
const shutdown = () => {
	if (shuttingDown) return;
	shuttingDown = true;
	stopPolling();
	void server.close().finally(() => broker.store.close());
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
