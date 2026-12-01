export interface DiscoveredModel {
	readonly id: string;
	readonly name: string;
}

/**
 * Parses stdout from `agy models`.
 *
 * Observed format is one model per line: `<model-id>\t<Display Name>`.
 * Blank lines and non-model status lines are ignored. Duplicate IDs keep the first entry.
 */
export function parseAgyModelsOutput(stdout: string): DiscoveredModel[] {
	const models: DiscoveredModel[] = [];
	const seen = new Set<string>();

	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		const tabIndex = line.indexOf('\t');
		if (tabIndex <= 0) {
			continue;
		}
		const id = line.slice(0, tabIndex).trim();
		const name = line.slice(tabIndex + 1).trim();
		if (!id || !name || /\s/.test(id) || seen.has(id)) {
			continue;
		}
		seen.add(id);
		models.push({ id, name });
	}

	return models;
}
