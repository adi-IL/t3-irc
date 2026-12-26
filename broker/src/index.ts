import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseBrokerConfig } from "./config.ts";
import { createHttpServer } from "./http.ts";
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

let closeTransport: () => Promise<void>;
if (config.port > 0) {
	const http = createHttpServer(broker, config);
	await new Promise<void>((resolve, reject) => {
		http.server.once("error", reject);
		http.server.listen(config.port, config.host, resolve);
	});
	closeTransport = () => http.close();
	console.error(`t3-irc broker listening on http://${config.host}:${config.port}/mcp`);
} else {
	const server = createMcpServer(broker);
	await server.connect(new StdioServerTransport());
	closeTransport = () => server.close();
}

let shuttingDown = false;
const shutdown = () => {
	if (shuttingDown) return;
	shuttingDown = true;
	stopPolling();
	void closeTransport().finally(() => broker.store.close());
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
