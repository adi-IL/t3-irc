export interface BrokerConfig {
	dbPath: string;
	port: number;
	pollMs: number;
	env: NodeJS.ProcessEnv;
}

export function parseBrokerConfig(env: NodeJS.ProcessEnv = process.env): BrokerConfig {
	const cliFallback = env.T3_CLI_FALLBACK === "1";
	const missing = cliFallback ? [] : ["T3_MCP_URL", "T3_TOKEN_FILE"].filter(name => !env[name]);
	if (missing.length > 0) {
		throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
	}

	const dbPath = env.BROKER_DB_PATH || "broker.db";
	const port = env.BROKER_PORT ? Number(env.BROKER_PORT) : 0;
	const pollMs = env.BROKER_POLL_MS ? Number(env.BROKER_POLL_MS) : 5000;
	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new Error(`Invalid BROKER_PORT: ${env.BROKER_PORT}`);
	}
	if (!Number.isFinite(pollMs) || pollMs <= 0) {
		throw new Error(`Invalid BROKER_POLL_MS: ${env.BROKER_POLL_MS}`);
	}

	return { dbPath, port, pollMs, env };
}
