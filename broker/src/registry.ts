export interface AgentRegistration {
	id: string;
	threadId: string;
	provider: string;
	projectId: string;
	worktreePath: string | null;
	coordinator: boolean;
	room?: string;
}

export class Registry {
	readonly #byId = new Map<string, AgentRegistration>();

	register(record: AgentRegistration): AgentRegistration {
		this.#byId.set(record.id, record);
		return record;
	}

	lookup(id: string): AgentRegistration | undefined {
		return this.#byId.get(id);
	}

	lookupRoom(room: string): AgentRegistration[] {
		return [...this.#byId.values()].filter(agent => agent.room === room);
	}

	list(): AgentRegistration[] {
		return [...this.#byId.values()];
	}
}
