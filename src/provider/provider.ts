import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AcpClient } from '../acp/client';
import { JsonRpcError } from '../acp/jsonrpc';
import { SessionPool } from '../acp/sessions';
import { resolveAgyCommand } from '../cli/agyPath';
import { AgyCliStatus, checkAgyStatus } from '../cli/status';
import { config } from '../config';
import { log, newOperationId, redact } from '../log';
import {
	baseModelId,
	buildCatalog,
	buildConfigurationSchema,
	CatalogModel,
	Effort,
	familyOf,
	isHiddenModel,
	ProviderChatInformation,
	resolveEffort,
	tierOf,
} from '../models/catalog';
import { RequestTiming } from '../timing';
import { buildPromptBlocks, extractConversation, fingerprintTurns } from './history';
import { closeThinkingPart, createUsageDataPart, newRenderState, renderSessionUpdate, stopReasonNote } from './render';

type RuntimeResponseOptions = vscode.ProvideLanguageModelChatResponseOptions & {
	readonly modelConfiguration?: Record<string, unknown>;
	readonly configuration?: Record<string, unknown>;
};

export const VENDOR = 'antigravity';

/** Reuse successful discovery briefly across repeated picker opens. */
const DISCOVERY_TTL_MS = 30_000;

export interface AntigravityProviderDeps {
	readonly acp: AcpClient;
	readonly sessions: SessionPool;
	readonly checkStatus?: (command: string, token?: vscode.CancellationToken) => Promise<AgyCliStatus>;
	readonly resolveCommand?: () => string;
	readonly onOpenLoginTerminal?: () => void;
	readonly extensionId?: string;
}

export class AntigravityProvider implements vscode.LanguageModelChatProvider, vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

	private readonly models = new Map<string, CatalogModel>();
	private cachedReady?: { status: Extract<AgyCliStatus, { state: 'ready' }>; at: number };
	private lastStatus?: AgyCliStatus;
	private fallbackTempCwd?: string;
	private disposed = false;

	private readonly checkStatusFn: (command: string, token?: vscode.CancellationToken) => Promise<AgyCliStatus>;
	private readonly resolveCommandFn: () => string;

	constructor(private readonly deps: AntigravityProviderDeps) {
		this.checkStatusFn = deps.checkStatus ?? ((cmd, token) => checkAgyStatus(cmd, token));
		this.resolveCommandFn = deps.resolveCommand ?? (() => resolveAgyCommand());
	}

	/** Invalidates cached discovery and asks VS Code to re-query available models. */
	refresh(): void {
		this.cachedReady = undefined;
		this._onDidChange.fire();
	}

	/** Restarts the `agy acp` process (for example after `antigravity.cliPath` changes) and refreshes models. */
	async restartAndRefresh(): Promise<void> {
		this.cachedReady = undefined;
		await this.deps.acp.restart();
		this._onDidChange.fire();
	}

	/** Performs a fresh CLI status check (used by the Manage and Check CLI commands). */
	async inspectStatus(token?: vscode.CancellationToken): Promise<AgyCliStatus> {
		this.cachedReady = undefined;
		const status = await this.checkStatusFn(this.resolveCommandFn(), token);
		this.lastStatus = status;
		if (status.state === 'ready') {
			this.cachedReady = { status, at: Date.now() };
		}
		return status;
	}

	peekStatus(): AgyCliStatus | undefined {
		return this.lastStatus;
	}

	/** Returns a valid absolute directory path for `agy acp` and `session/new`. */
	resolveWorkspaceCwd(): string {
		const folderPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (folderPath && path.isAbsolute(folderPath) && fs.existsSync(folderPath)) {
			return folderPath;
		}
		if (!this.fallbackTempCwd || !fs.existsSync(this.fallbackTempCwd)) {
			this.fallbackTempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-acp-'));
		}
		return this.fallbackTempCwd;
	}

	async provideLanguageModelChatInformation(
		options: vscode.PrepareLanguageModelChatModelOptions,
		token: vscode.CancellationToken,
	): Promise<ProviderChatInformation[]> {
		const op = newOperationId();
		try {
			const status = await this.loadStatus(token);
			if (status.state !== 'ready') {
				log.warn(op, 'agy status not ready', { state: status.state });
				if (!options.silent) {
					void this.notifyNotReady(status);
				}
				return [];
			}

			const hidden = new Set(config.hiddenModels());
			const defaultEffort = config.reasoningEffort();
			const catalog = buildCatalog(status.models, config.collapseTiers());

			this.models.clear();
			const offered: ProviderChatInformation[] = [];
			for (const entry of catalog) {
				if (isHiddenModel(entry, hidden)) {
					continue;
				}
				this.models.set(entry.id, entry);
				offered.push(toChatInformation(entry, defaultEffort));
			}

			log.info(op, 'models discovered', {
				cliVersion: status.version,
				raw: status.models.length,
				offered: offered.length,
			});

			return offered;
		} catch (error) {
			if (error instanceof vscode.CancellationError || token.isCancellationRequested) {
				return [];
			}
			log.error(op, 'model discovery failed', { error: redact(errorMessage(error)) });
			if (!options.silent) {
				void vscode.window.showErrorMessage(`Antigravity: ${redact(errorMessage(error))}`);
			}
			return [];
		}
	}

	async provideLanguageModelChatResponse(
		model: vscode.LanguageModelChatInformation,
		messages: readonly vscode.LanguageModelChatRequestMessage[],
		options: vscode.ProvideLanguageModelChatResponseOptions,
		progress: vscode.Progress<vscode.LanguageModelResponsePart>,
		token: vscode.CancellationToken,
	): Promise<void> {
		const op = newOperationId();
		const timing = new RequestTiming(op);
		timing.mark('providerStart');

		const controller = new AbortController();
		const cancelSub = token.onCancellationRequested(() => controller.abort());
		if (token.isCancellationRequested) {
			controller.abort();
		}

		let outcome: 'complete' | 'cancelled' | 'failed' = 'failed';
		let activeSessionId: string | undefined;

		try {
			controller.signal.throwIfAborted();

			const spec = this.models.get(model.id) ?? fallbackCatalogModel(model);
			const showThinking = config.showThinking();

			const runtime = options as RuntimeResponseOptions;
			const picked = resolveEffort(
				{
					modelConfiguration: runtime.modelConfiguration,
					modelOptions: options.modelOptions as Record<string, unknown> | undefined,
					configuration: runtime.configuration,
				},
				config.reasoningEffort(),
			);

			const requestedEffort: Effort | undefined = spec.fixedTier
				? spec.fixedTier
				: spec.tierVariants
					? picked.effort
					: undefined;

			const extracted = extractConversation(messages);
			const cwd = this.resolveWorkspaceCwd();

			log.info(op, 'acp chat request', {
				model: spec.baseId,
				effort: requestedEffort ?? 'none',
				effortFrom: spec.fixedTier ? 'tier-id' : picked.source,
				priorTurns: extracted.priorTurns.length,
				images: extracted.latestUserTurn.images.length,
				ignoredCopilotTools: options.tools?.length ?? 0,
			});

			const acquired = await this.deps.sessions.acquire({
				op,
				cwd,
				baseModelId: spec.baseId,
				requestedEffort,
				priorFingerprint: extracted.priorFingerprint,
				signal: controller.signal,
			});
			activeSessionId = acquired.session.sessionId;
			timing.mark('sessionReady', { reused: acquired.reused });
			timing.mark('configDone');

			const promptBlocks = buildPromptBlocks(extracted, acquired.reused);
			const state = newRenderState();
			const renderCtx = {
				showThinking,
				progress,
				onPart: (kind: 'thought' | 'answer' | 'tool') => {
					timing.once(kind === 'thought' ? 'firstThought' : kind === 'answer' ? 'firstAnswer' : 'firstTool');
				},
			};

			timing.mark('promptStart');
			const result = await this.deps.acp.prompt(
				op,
				{ sessionId: activeSessionId, prompt: promptBlocks },
				(update) => {
					timing.once('firstUpdate');
					if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
						this.deps.sessions.updateConfigOptions(activeSessionId!, update.configOptions);
					}
					if (!token.isCancellationRequested) {
						renderSessionUpdate(update, renderCtx, state);
					}
				},
				controller.signal,
			);

			if (controller.signal.aborted || token.isCancellationRequested || result.stopReason === 'cancelled') {
				outcome = 'cancelled';
				this.deps.sessions.release(activeSessionId, true);
				activeSessionId = undefined;
				log.info(op, 'acp chat cancelled');
				return;
			}

			closeThinkingPart(renderCtx, state);

			const note = stopReasonNote(result.stopReason);
			if (note) {
				state.reportedText += note;
				progress.report(new vscode.LanguageModelTextPart(note));
			}

			const usagePart = createUsageDataPart(state.usage);
			if (usagePart) {
				progress.report(usagePart);
			}

			const nextFingerprint = fingerprintTurns([
				...extracted.priorTurns,
				extracted.latestUserTurn,
				{ role: 'assistant', text: state.reportedText },
			]);
			this.deps.sessions.commit(activeSessionId, nextFingerprint);
			activeSessionId = undefined;

			log.info(op, 'acp chat complete', {
				stopReason: result.stopReason,
				thoughtParts: state.thoughtParts,
				answerChunks: state.answerChunks,
				toolEvents: state.toolEvents,
				usedTokens: state.usage?.used,
			});
			outcome = 'complete';
		} catch (error) {
			if (activeSessionId) {
				this.deps.sessions.release(activeSessionId, true);
				activeSessionId = undefined;
			}
			if (controller.signal.aborted || token.isCancellationRequested || error instanceof vscode.CancellationError) {
				outcome = 'cancelled';
				log.info(op, 'acp chat cancelled');
				return;
			}
			const safeMessage = redact(errorMessage(error));
			log.error(op, 'acp chat failed', { error: safeMessage });
			throw toLanguageModelError(error, safeMessage);
		} finally {
			cancelSub.dispose();
			timing.finish(outcome);
		}
	}

	async provideTokenCount(
		_model: vscode.LanguageModelChatInformation,
		text: string | vscode.LanguageModelChatRequestMessage,
		_token: vscode.CancellationToken,
	): Promise<number> {
		const value = typeof text === 'string' ? text : messageText(text);
		return Math.ceil(value.length / 3.5);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this._onDidChange.dispose();
		void this.deps.sessions.dispose();
		void this.deps.acp.dispose();
		if (this.fallbackTempCwd) {
			const dir = this.fallbackTempCwd;
			this.fallbackTempCwd = undefined;
			fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	}

	private async loadStatus(token: vscode.CancellationToken): Promise<AgyCliStatus> {
		if (this.cachedReady && Date.now() - this.cachedReady.at < DISCOVERY_TTL_MS) {
			return this.cachedReady.status;
		}
		const status = await this.checkStatusFn(this.resolveCommandFn(), token);
		this.lastStatus = status;
		if (status.state === 'ready') {
			this.cachedReady = { status, at: Date.now() };
		}
		return status;
	}

	private async notifyNotReady(status: Exclude<AgyCliStatus, { state: 'ready' }>): Promise<void> {
		if (status.state === 'not_found') {
			const choice = await vscode.window.showWarningMessage(status.message, 'Open Settings');
			if (choice === 'Open Settings') {
				await vscode.commands.executeCommand(
					'workbench.action.openSettings',
					this.deps.extensionId ? `@ext:${this.deps.extensionId} cliPath` : 'antigravity.cliPath',
				);
			}
			return;
		}
		if (status.state === 'not_logged_in') {
			const choice = await vscode.window.showWarningMessage(
				status.message,
				'Open agy in Terminal',
				'Refresh Models',
			);
			if (choice === 'Open agy in Terminal') {
				this.deps.onOpenLoginTerminal?.();
			} else if (choice === 'Refresh Models') {
				this.refresh();
			}
			return;
		}
		await vscode.window.showErrorMessage(`Antigravity: ${status.message}`);
	}
}

function toChatInformation(model: CatalogModel, defaultEffort: Effort): ProviderChatInformation {
	const maxInputTokens = Math.max(1, model.contextWindow - model.maxOutputTokens);
	const schema = buildConfigurationSchema(model, defaultEffort);
	return {
		id: model.id,
		name: model.name,
		family: model.family,
		version: '1.0.0',
		maxInputTokens,
		maxOutputTokens: model.maxOutputTokens,
		tooltip: `${model.name} via Antigravity CLI (ACP — uses Antigravity's own agent loop and tools)`,
		detail: 'Antigravity (ACP)',
		// Honest capability declaration: Copilot tools are not forwarded to agy.
		capabilities: { toolCalling: false, imageInput: true },
		...(schema ? { configurationSchema: schema } : {}),
	};
}

function fallbackCatalogModel(model: vscode.LanguageModelChatInformation): CatalogModel {
	const tier = tierOf(model.id);
	return {
		id: model.id,
		baseId: tier ? baseModelId(model.id) : model.id,
		name: model.name,
		family: model.family || familyOf(model.id),
		contextWindow: model.maxInputTokens + model.maxOutputTokens,
		maxOutputTokens: model.maxOutputTokens,
		...(tier ? { fixedTier: tier } : {}),
	};
}

function messageText(message: vscode.LanguageModelChatRequestMessage): string {
	return message.content
		.filter((part): part is vscode.LanguageModelTextPart => part instanceof vscode.LanguageModelTextPart)
		.map((part) => part.value)
		.join('');
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message) {
		return error.message;
	}
	return 'Unknown ACP error.';
}

function toLanguageModelError(error: unknown, safeMessage: string): vscode.LanguageModelError {
	if (error instanceof vscode.LanguageModelError) {
		return error;
	}
	if (error instanceof JsonRpcError) {
		if (/auth|login|unauthenticated|permission/i.test(safeMessage)) {
			return vscode.LanguageModelError.NoPermissions(
				'Antigravity CLI is not signed in or lacks permission. Run `agy` in a terminal to sign in.',
			);
		}
		if (/not found|unknown model|not offered|not available/i.test(safeMessage)) {
			return vscode.LanguageModelError.NotFound(safeMessage);
		}
	}
	if (/not found|not offered|not available/i.test(safeMessage)) {
		return vscode.LanguageModelError.NotFound(safeMessage);
	}
	if (/not signed in|not logged in/i.test(safeMessage)) {
		return vscode.LanguageModelError.NoPermissions(safeMessage);
	}
	return vscode.LanguageModelError.Blocked(`Antigravity ACP error: ${safeMessage}`);
}
