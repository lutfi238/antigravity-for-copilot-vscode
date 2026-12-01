/**
 * Minimal stand-in for the `vscode` module so unit tests run outside an extension host.
 */

export class LanguageModelTextPart {
	constructor(public value: string) {}
}

export class LanguageModelToolCallPart {
	constructor(
		public callId: string,
		public name: string,
		public input: object,
	) {}
}

export class LanguageModelToolResultPart {
	constructor(
		public callId: string,
		public content: unknown[],
	) {}
}

export class LanguageModelToolResult {
	constructor(public content: unknown[]) {}
}

export class LanguageModelDataPart {
	static image(data: Uint8Array, mimeType: string): LanguageModelDataPart {
		return new LanguageModelDataPart(data, mimeType);
	}

	constructor(
		public data: Uint8Array,
		public mimeType: string,
	) {}
}

export class EventEmitter<T> {
	private readonly listeners = new Set<(event: T) => void>();
	readonly event = (listener: (event: T) => void) => {
		this.listeners.add(listener);
		return {
			dispose: (): void => {
				this.listeners.delete(listener);
			},
		};
	};

	fire(event: T): void {
		for (const listener of this.listeners) {
			listener(event);
		}
	}

	dispose(): void {
		this.listeners.clear();
	}
}

export class Disposable {
	constructor(private readonly callOnDispose: () => unknown) {}
	dispose(): unknown {
		return this.callOnDispose();
	}
}

export class LanguageModelPromptTsxPart {
	constructor(public value: unknown) {}
}

export enum LanguageModelChatMessageRole {
	User = 1,
	Assistant = 2,
}

export enum LanguageModelChatToolMode {
	Auto = 1,
	Required = 2,
}

export enum QuickPickItemKind {
	Separator = -1,
	Default = 0,
}

export class CancellationError extends Error {}

export class LanguageModelError extends Error {
	constructor(
		message: string,
		public readonly code: string,
	) {
		super(message);
	}
	static NoPermissions(message?: string) {
		return new LanguageModelError(message ?? '', 'NoPermissions');
	}
	static Blocked(message?: string) {
		return new LanguageModelError(message ?? '', 'Blocked');
	}
	static NotFound(message?: string) {
		return new LanguageModelError(message ?? '', 'NotFound');
	}
}

export const window = {
	createOutputChannel: () => ({
		trace() {},
		debug() {},
		info() {},
		warn() {},
		error() {},
		show() {},
		dispose() {},
	}),
	showInformationMessage: async (..._args: unknown[]): Promise<unknown> => undefined,
	showWarningMessage: async (..._args: unknown[]): Promise<unknown> => undefined,
	showErrorMessage: async (..._args: unknown[]): Promise<unknown> => undefined,
	showQuickPick: async (..._args: unknown[]): Promise<unknown> => undefined,
	createTerminal: () => ({
		show() {},
		dispose() {},
	}),
};

export const commands = {
	executeCommand: async (..._args: unknown[]): Promise<unknown> => undefined,
};

export const workspace = {
	workspaceFolders: undefined as ReadonlyArray<{ uri: { scheme: string; fsPath: string } }> | undefined,
	getConfiguration: () => ({ get: () => undefined }),
	onDidChangeConfiguration: () => ({ dispose() {} }),
};

/** Present at runtime in VS Code but absent from @types/vscode 1.108. */
export class LanguageModelThinkingPart {
	constructor(
		public value: string | string[],
		public id?: string,
		public metadata?: { readonly [key: string]: unknown },
	) {}
}
