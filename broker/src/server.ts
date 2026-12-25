import type { BrokerConfig } from "./config.ts";
import { createHandlers, type BrokerHandlers } from "./handlers.ts";
import { MailboxStore } from "./mailbox.ts";
import { Registry } from "./registry.ts";
import { Router, type T3DeliveryClient } from "./router.ts";
import { T3Client, refreshRegistryFromT3, type T3ThreadSummary } from "./t3client.ts";
import { notifySettled } from "./webhook.ts";
import { WaiterRegistry } from "./waiters.ts";

export interface BrokerT3Client extends T3DeliveryClient {
	verify(threadId: string): Promise<boolean>;
	listThreads(): Promise<T3ThreadSummary[]>;
	pollSettledThread(threadId: string): Promise<boolean>;
}

export interface BuildDeps {
	t3?: BrokerT3Client;
	log?: (message: string) => void;
}

export interface BuiltBroker {
	config: BrokerConfig;
	store: MailboxStore;
	registry: Registry;
	waiters: WaiterRegistry;
	t3: BrokerT3Client;
	router: Router;
	handlers: BrokerHandlers;
}

export async function buildBroker(config: BrokerConfig, deps: BuildDeps = {}): Promise<BuiltBroker> {
	const store = new MailboxStore(config.dbPath);
	const registry = new Registry();
	const waiters = new WaiterRegistry();
	const t3 = deps.t3 ?? new T3Client({ env: config.env });
	const router = new Router({ store, registry, t3, waiters });
	const handlers = createHandlers({ store, registry, router, t3, waiters });
	const log = deps.log ?? console.error;

	try {
		await refreshRegistryFromT3(registry, t3);
	} catch (error) {
		log(`Broker registry refresh failed: ${error instanceof Error ? error.message : String(error)}`);
	}

	return { config, store, registry, waiters, t3, router, handlers };
}

export interface PollingDeps {
	registry: Registry;
	store: MailboxStore;
	waiters: WaiterRegistry;
	t3: Pick<BrokerT3Client, "pollSettledThread">;
	pollMs: number;
	scheduleTimer?: (fn: () => void, ms: number) => () => void;
}

/** One settled check for agents with pending waiters. No timeout handling here. */
export async function pollOnce(deps: Omit<PollingDeps, "pollMs" | "scheduleTimer">): Promise<number> {
	const { registry, store, waiters, t3 } = deps;
	const settledThreads = new Set<string>();
	let resolved = 0;
	for (const agentId of waiters.waitingAgents()) {
		const registration = registry.lookup(agentId);
		if (!registration) continue;
		if (!settledThreads.has(registration.threadId)) {
			if (!(await t3.pollSettledThread(registration.threadId))) continue;
			settledThreads.add(registration.threadId);
		}
		resolved += notifySettled(registration.threadId, { registry, store, waiters });
	}
	return resolved;
}

export function startPolling(deps: PollingDeps): () => void {
	const schedule = deps.scheduleTimer ?? ((fn, ms) => {
		const timer = setTimeout(fn, ms);
		return () => clearTimeout(timer);
	});
	let stopTimer = () => {};
	let stopped = false;
	const tick = () => {
		if (stopped) return;
		void pollOnce(deps)
			.catch(error => console.error("Broker poll tick failed:", error))
			.finally(() => {
				if (!stopped) stopTimer = schedule(tick, deps.pollMs);
			});
	};
	stopTimer = schedule(tick, deps.pollMs);
	return () => {
		stopped = true;
		stopTimer();
	};
}
