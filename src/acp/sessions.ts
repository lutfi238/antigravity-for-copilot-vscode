import { log } from '../log';
import { clampEffort, Effort } from '../models/catalog';
import { AcpClient } from './client';
import { findConfigOption, selectOptionsOf, SessionConfigOption } from './protocol';

export interface AcpSessionRecord {
	readonly sessionId: string;
	readonly cwd: string;
	readonly baseModelId: string;
	thoughtLevel?: Effort;
	configOptions: readonly SessionConfigOption[];
	historyFingerprint: string;
	busy: boolean;
	lastUsedAt: number;
}

export interface AcquireSessionOptions {
	readonly op: string;
	readonly cwd: string;
	readonly baseModelId: string;
	readonly requestedEffort?: Effort;
	/** Fingerprint of the conversation before the latest user turn (undefined on turn 1). */
	readonly priorFingerprint?: string;
	readonly signal?: AbortSignal;
}

export interface AcquiredSession {
	readonly session: AcpSessionRecord;
	readonly reused: boolean;
	readonly appliedEffort?: Effort;
}

const DEFAULT_MAX_SESSIONS = 8;

/**
 * Maps Copilot Chat's stateless message-history requests onto stateful ACP sessions.
 *
 * When a request's prior-history fingerprint, workspace `cwd`, and target base model match
 * an idle session in the pool, that session is reused so only the latest user turn is sent.
 * Otherwise a fresh `session/new` is created and configured via `session/set_config_option`.
 */
export class SessionPool {
	private readonly sessions = new Map<string, AcpSessionRecord>();
	private readonly unsubscribeReset: () => void;

	constructor(
		private readonly client: AcpClient,
		private readonly maxSessions: number = DEFAULT_MAX_SESSIONS,
	) {
		this.unsubscribeReset = this.client.onReset(() => {
			this.sessions.clear();
		});
	}

	async acquire(options: AcquireSessionOptions): Promise<AcquiredSession> {
		const { op, cwd, baseModelId, requestedEffort, priorFingerprint, signal } = options;

		// Reuse an idle session only when cwd, model, and prior history match exactly.
		if (priorFingerprint !== undefined) {
			const match = this.findMatch(cwd, baseModelId, priorFingerprint);
			if (match) {
				match.busy = true;
				match.lastUsedAt = Date.now();
				try {
					const appliedEffort = await this.applyThoughtLevel(op, match, requestedEffort, signal);
					return { session: match, reused: true, appliedEffort };
				} catch (error) {
					this.release(match.sessionId, true);
					throw error;
				}
			}
		}

		const created = await this.client.newSession(op, { cwd, mcpServers: [] }, signal);
		let configOptions: readonly SessionConfigOption[] = created.configOptions ?? [];

		const record: AcpSessionRecord = {
			sessionId: created.sessionId,
			cwd,
			baseModelId,
			configOptions,
			historyFingerprint: '',
			busy: true,
			lastUsedAt: Date.now(),
		};

		try {
			configOptions = await this.applyModelOption(op, record, created.models?.availableModels, signal);
			record.configOptions = configOptions;
			const appliedEffort = await this.applyThoughtLevel(op, record, requestedEffort, signal);
			this.sessions.set(record.sessionId, record);
			this.evictIfNeeded();
			return { session: record, reused: false, appliedEffort };
		} catch (error) {
			void this.client.closeSession(record.sessionId);
			throw error;
		}
	}

	updateConfigOptions(sessionId: string, configOptions: readonly SessionConfigOption[]): void {
		const record = this.sessions.get(sessionId);
		if (record) {
			record.configOptions = configOptions;
		}
	}

	commit(sessionId: string, newFingerprint: string): void {
		const record = this.sessions.get(sessionId);
		if (!record) {
			return;
		}
		record.historyFingerprint = newFingerprint;
		record.busy = false;
		record.lastUsedAt = Date.now();
	}

	release(sessionId: string, discard = false): void {
		const record = this.sessions.get(sessionId);
		if (!record) {
			return;
		}
		record.busy = false;
		if (discard) {
			this.sessions.delete(sessionId);
			void this.client.closeSession(sessionId);
		}
	}

	get size(): number {
		return this.sessions.size;
	}

	async dispose(): Promise<void> {
		this.unsubscribeReset();
		const ids = [...this.sessions.keys()];
		this.sessions.clear();
		await Promise.all(ids.map((id) => this.client.closeSession(id)));
	}

	private findMatch(cwd: string, baseModelId: string, priorFingerprint: string): AcpSessionRecord | undefined {
		let best: AcpSessionRecord | undefined;
		for (const session of this.sessions.values()) {
			if (
				!session.busy &&
				session.cwd === cwd &&
				session.baseModelId === baseModelId &&
				session.historyFingerprint === priorFingerprint
			) {
				if (!best || session.lastUsedAt > best.lastUsedAt) {
					best = session;
				}
			}
		}
		return best;
	}

	private async applyModelOption(
		op: string,
		record: AcpSessionRecord,
		availableModels: ReadonlyArray<{ readonly modelId: string; readonly name: string }> | undefined,
		signal?: AbortSignal,
	): Promise<readonly SessionConfigOption[]> {
		const modelOpt = findConfigOption(record.configOptions, 'model');
		if (!modelOpt) {
			// If a server omits configOptions, verify against unstable `models` when present.
			if (availableModels && availableModels.length > 0) {
				const found = availableModels.some(
					(m) => m.modelId === record.baseModelId || m.modelId.startsWith(`${record.baseModelId}-`),
				);
				if (!found) {
					throw new Error(
						`Model "${record.baseModelId}" is not available in this \`agy acp\` session. Run "Antigravity: Refresh Models" to update the list.`,
					);
				}
			}
			return record.configOptions;
		}

		const options = selectOptionsOf(modelOpt);
		const supported = options.some((opt) => opt.value === record.baseModelId);
		if (!supported) {
			throw new Error(
				`Model "${record.baseModelId}" is not offered by \`agy acp\` for this account. Run "Antigravity: Refresh Models" to update the model list.`,
			);
		}

		if (modelOpt.currentValue === record.baseModelId) {
			return record.configOptions;
		}

		log.debug(op, 'acp setting model', { sessionId: record.sessionId, model: record.baseModelId });
		const updated = await this.client.setConfigOption(
			op,
			{ sessionId: record.sessionId, configId: modelOpt.id, value: record.baseModelId },
			signal,
		);
		return updated.configOptions ?? record.configOptions;
	}

	private async applyThoughtLevel(
		op: string,
		record: AcpSessionRecord,
		requestedEffort: Effort | undefined,
		signal?: AbortSignal,
	): Promise<Effort | undefined> {
		const thoughtOpt = findConfigOption(record.configOptions, 'thought_level');
		if (!thoughtOpt || !requestedEffort) {
			return undefined;
		}

		const values = selectOptionsOf(thoughtOpt).map((opt) => opt.value);
		const clamped = clampEffort(requestedEffort, values);
		if (!clamped) {
			return undefined;
		}

		if (thoughtOpt.currentValue === clamped) {
			record.thoughtLevel = clamped;
			return clamped;
		}

		log.debug(op, 'acp setting thought_level', { sessionId: record.sessionId, effort: clamped });
		const updated = await this.client.setConfigOption(
			op,
			{ sessionId: record.sessionId, configId: thoughtOpt.id, value: clamped },
			signal,
		);
		if (updated.configOptions) {
			record.configOptions = updated.configOptions;
		}
		record.thoughtLevel = clamped;
		return clamped;
	}

	private evictIfNeeded(): void {
		if (this.sessions.size <= this.maxSessions) {
			return;
		}
		let oldest: AcpSessionRecord | undefined;
		for (const session of this.sessions.values()) {
			if (session.busy) {
				continue;
			}
			if (!oldest || session.lastUsedAt < oldest.lastUsedAt) {
				oldest = session;
			}
		}
		if (oldest) {
			this.sessions.delete(oldest.sessionId);
			void this.client.closeSession(oldest.sessionId);
		}
	}
}
