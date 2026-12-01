import * as vscode from 'vscode';
import { AcpClient } from './acp/client';
import { SessionPool } from './acp/sessions';
import { resolveAgyCommand } from './cli/agyPath';
import { onModelAffectingChange } from './config';
import { ImageArtifactStore } from './imageArtifacts';
import { registerAntigravityImageGenerationTool } from './imageGeneration';
import { initLogging, log, showLogs } from './log';
import { promptForPermission } from './provider/permissions';
import { AntigravityProvider, VENDOR } from './provider/provider';
import { checkCli, manage, ManageDeps, openAgyLoginTerminal } from './ui/manage';
import { registerAntigravityWebSearchTool } from './webSearch';

const LEGACY_SECRET_KEY = 'antigravity.accounts';
const LEGACY_ACTIVE_ACCOUNT_KEY = 'antigravity.activeAccount';

export function activate(context: vscode.ExtensionContext): void {
	initLogging(context);
	const version = String(context.extension.packageJSON.version ?? '1.0.0');
	log.info('activate', 'extension activating', { version, transport: 'acp' });

	// One-way cleanup of 0.x extension-owned OAuth storage. Never reads stored secrets.
	void cleanupLegacyStorage(context);

	let providerRef: AntigravityProvider | undefined;

	const acp = new AcpClient({
		resolveCommand: () => resolveAgyCommand(),
		resolveDefaultCwd: () => providerRef?.resolveWorkspaceCwd() ?? process.cwd(),
		clientVersion: version,
		permissionHandler: (params) => promptForPermission(params),
	});
	const sessions = new SessionPool(acp);
	const imageArtifacts = new ImageArtifactStore(context.globalStorageUri.fsPath);

	const provider = new AntigravityProvider({
		acp,
		sessions,
		extensionId: context.extension.id,
		onOpenLoginTerminal: openAgyLoginTerminal,
	});
	providerRef = provider;

	const manageDeps: ManageDeps = {
		inspectStatus: () => provider.inspectStatus(),
		peekStatus: () => provider.peekStatus(),
		refresh: () => provider.refresh(),
		extensionId: context.extension.id,
	};

	context.subscriptions.push(
		provider,
		vscode.lm.registerLanguageModelChatProvider(VENDOR, provider),
		vscode.commands.registerCommand('antigravity.manage', () => manage(manageDeps)),
		vscode.commands.registerCommand('antigravity.refresh', () => provider.refresh()),
		vscode.commands.registerCommand('antigravity.checkCli', () => checkCli(manageDeps)),
		vscode.commands.registerCommand('antigravity.openLogs', () => showLogs()),
		registerAntigravityImageGenerationTool(imageArtifacts),
		registerAntigravityWebSearchTool(),
		onModelAffectingChange(() => {
			void provider.restartAndRefresh();
		}),
	);

	log.info('activate', 'provider registered', { vendor: VENDOR });
}

async function cleanupLegacyStorage(context: vscode.ExtensionContext): Promise<void> {
	try {
		await context.secrets.delete(LEGACY_SECRET_KEY);
	} catch {
		// Ignore cleanup errors on hosts without SecretStorage.
	}
	try {
		await context.globalState.update(LEGACY_ACTIVE_ACCOUNT_KEY, undefined);
	} catch {
		// Ignore cleanup errors.
	}
}

export function deactivate(): void {
	// All resources, including the `agy acp` process, are disposed via context.subscriptions.
}
