import * as fs from 'node:fs';
import * as path from 'node:path';
import { config } from '../config';

/**
 * Resolves the `agy` CLI executable path.
 *
 * Order:
 * 1. Explicit `antigravity.cliPath` setting (when not the default `'agy'`)
 * 2. `AGY_PATH` environment variable
 * 3. Standard Windows installation path (`%LOCALAPPDATA%\agy\bin\agy.EXE`)
 * 4. Configured value or `'agy'` on PATH
 */
export function resolveAgyCommand(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	existsSync: (candidate: string) => boolean = fs.existsSync,
): string {
	const configured = config.cliPath().trim();
	if (configured && configured !== 'agy') {
		return configured;
	}

	const environment = env.AGY_PATH?.trim();
	if (environment) {
		return environment;
	}

	if (platform === 'win32' && env.LOCALAPPDATA) {
		const installed = path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.EXE');
		if (existsSync(installed)) {
			return installed;
		}
	}

	return configured || 'agy';
}
