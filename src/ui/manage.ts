import * as vscode from 'vscode';
import { resolveAgyCommand } from '../cli/agyPath';
import { AgyCliStatus } from '../cli/status';
import { showLogs } from '../log';

export interface ManageDeps {
	inspectStatus: () => Promise<AgyCliStatus>;
	peekStatus: () => AgyCliStatus | undefined;
	refresh: () => void;
	extensionId: string;
}

/** Opens a VS Code terminal running `agy` so the user can sign in via the official CLI. */
export function openAgyLoginTerminal(): void {
	const command = resolveAgyCommand();
	const terminal = vscode.window.createTerminal({
		name: 'Antigravity CLI',
		shellPath: command,
		shellArgs: [],
	});
	terminal.show();
}

export async function manage(deps: ManageDeps): Promise<void> {
	const status = deps.peekStatus() ?? (await deps.inspectStatus());
	const statusItem = describeStatusItem(status);

	const items: Array<vscode.QuickPickItem & { id: string }> = [
		{ id: 'check', label: statusItem.label, description: statusItem.description },
		{
			id: 'login',
			label: '$(terminal) Sign in via agy CLI (Terminal)',
			description: 'Opens `agy` in a VS Code terminal; credentials stay in agy',
		},
		{ id: 'refresh', label: '$(refresh) Refresh Models' },
		{ id: 'logs', label: '$(output) Open Logs' },
		{ id: 'settings', label: '$(gear) Open Settings' },
	];

	const pick = await vscode.window.showQuickPick(items, {
		title: 'Antigravity (ACP)',
		placeHolder: statusItem.placeHolder,
	});

	switch (pick?.id) {
		case 'check':
			await checkCli(deps);
			break;
		case 'login':
			openAgyLoginTerminal();
			break;
		case 'refresh':
			deps.refresh();
			vscode.window.showInformationMessage('Antigravity: model list refreshed.');
			break;
		case 'logs':
			showLogs();
			break;
		case 'settings':
			await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${deps.extensionId}`);
			break;
	}
}

export async function checkCli(deps: ManageDeps): Promise<void> {
	const status = await deps.inspectStatus();
	if (status.state === 'ready') {
		deps.refresh();
		await vscode.window.showInformationMessage(
			`Antigravity CLI ${status.version} is ready (${status.models.length} models reported by \`agy models\`).`,
		);
		return;
	}
	if (status.state === 'not_found') {
		const choice = await vscode.window.showWarningMessage(status.message, 'Open Settings');
		if (choice === 'Open Settings') {
			await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${deps.extensionId} cliPath`);
		}
		return;
	}
	if (status.state === 'not_logged_in') {
		const choice = await vscode.window.showWarningMessage(status.message, 'Open agy in Terminal');
		if (choice === 'Open agy in Terminal') {
			openAgyLoginTerminal();
		}
		return;
	}
	await vscode.window.showErrorMessage(`Antigravity CLI check failed: ${status.message}`);
}

function describeStatusItem(status: AgyCliStatus): {
	label: string;
	description: string;
	placeHolder: string;
} {
	switch (status.state) {
		case 'ready':
			return {
				label: `$(check) agy ${status.version}`,
				description: `${status.models.length} models available — click to re-check`,
				placeHolder: `Connected to agy ${status.version} via ACP`,
			};
		case 'not_found':
			return {
				label: '$(error) agy CLI not found',
				description: 'Click to re-check or configure antigravity.cliPath',
				placeHolder: 'Antigravity CLI (`agy`) not found',
			};
		case 'not_logged_in':
			return {
				label: `$(warning) agy ${status.version} — not signed in`,
				description: 'Sign in by running `agy` in a terminal',
				placeHolder: 'Sign in via `agy` CLI to enable models',
			};
		case 'error':
			return {
				label: '$(error) agy CLI error',
				description: 'Click to re-check',
				placeHolder: 'Could not verify Antigravity CLI',
			};
	}
}
