import * as vscode from 'vscode';
import {
	PermissionOption,
	RequestPermissionParams,
	RequestPermissionResult,
} from '../acp/protocol';

const MAX_LOCATIONS_DISPLAYED = 5;

/**
 * Maps an ACP `session/request_permission` callback from `agy acp` to a modal VS Code
 * confirmation dialog.
 *
 * Never auto-approves: dismissing the dialog or receiving no valid options always returns
 * `{ outcome: { outcome: 'cancelled' } }`.
 */
export async function promptForPermission(
	params: RequestPermissionParams,
): Promise<RequestPermissionResult> {
	if (!params.options || params.options.length === 0) {
		return { outcome: { outcome: 'cancelled' } };
	}

	const title = cleanText(params.toolCall?.title ?? params.toolCall?.name ?? 'Antigravity action', 140);
	const kind = params.toolCall?.kind ? cleanText(params.toolCall.kind, 40) : undefined;
	const locations = (params.toolCall?.locations ?? [])
		.filter((loc) => typeof loc.path === 'string' && loc.path.trim().length > 0)
		.slice(0, MAX_LOCATIONS_DISPLAYED)
		.map((loc) => (typeof loc.line === 'number' ? `${loc.path}:${loc.line}` : loc.path));

	const detailLines: string[] = [];
	if (kind) {
		detailLines.push(`Action type: ${kind}`);
	}
	if (locations.length > 0) {
		detailLines.push(`Targets:\n${locations.join('\n')}`);
	}
	detailLines.push('Antigravity CLI is requesting permission to proceed.');

	const buttons = params.options.map((option) => ({
		title: optionLabel(option),
		optionId: option.optionId,
	}));

	const chosen = await vscode.window.showWarningMessage(
		`Antigravity permission request: ${title}`,
		{
			modal: true,
			detail: detailLines.join('\n\n'),
		},
		...buttons,
	);

	if (!chosen) {
		return { outcome: { outcome: 'cancelled' } };
	}

	return {
		outcome: {
			outcome: 'selected',
			optionId: chosen.optionId,
		},
	};
}

function optionLabel(option: PermissionOption): string {
	const name = cleanText(option.name ?? '', 60);
	if (name) {
		return name;
	}
	switch (option.kind) {
		case 'allow_once':
			return 'Allow Once';
		case 'allow_always':
			return 'Always Allow';
		case 'reject_once':
			return 'Reject';
		case 'reject_always':
			return 'Always Reject';
		default:
			return option.optionId;
	}
}

function cleanText(value: string, maxLength: number): string {
	const normalized = value.replace(/[\r\n]+/g, ' ').trim();
	return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1)}…` : normalized;
}
