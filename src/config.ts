import * as vscode from 'vscode';
import { Effort } from './models/catalog';

const SECTION = 'antigravity';

function get<T>(key: string, fallback: T): T {
	return vscode.workspace.getConfiguration(SECTION).get<T>(key) ?? fallback;
}

export const config = {
	/** Default thinking effort when no per-model picker selection is provided. */
	reasoningEffort(): Effort {
		const raw = get<string>('reasoningEffort', 'medium');
		if (raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'xhigh') {
			return raw;
		}
		// Legacy 0.x setting value 'off' has no ACP equivalent; map conservatively to 'low'.
		if (raw === 'off') {
			return 'low';
		}
		return 'medium';
	},
	showThinking(): boolean {
		return get('showThinking', true);
	},
	hiddenModels(): string[] {
		return get<string[]>('hiddenModels', []);
	},
	/** Fold a model's effort tiers into one picker entry with a Thinking Effort control. */
	collapseTiers(): boolean {
		return get<string>('effortSelection', 'setting') !== 'tiers';
	},
	/** Path to the installed Antigravity CLI (`agy`). */
	cliPath(): string {
		return get('cliPath', 'agy');
	},
};

/** Fires when any setting that affects CLI resolution or the model list changes. */
export function onModelAffectingChange(handler: () => void): vscode.Disposable {
	return vscode.workspace.onDidChangeConfiguration((event) => {
		if (
			event.affectsConfiguration(`${SECTION}.hiddenModels`) ||
			event.affectsConfiguration(`${SECTION}.effortSelection`) ||
			event.affectsConfiguration(`${SECTION}.cliPath`)
		) {
			handler();
		}
	});
}
