import * as vscode from 'vscode';
import { DiscoveredModel } from './discovery';

export type ThinkingTier = 'low' | 'medium' | 'high' | 'xhigh';
export type Effort = ThinkingTier;

export const EFFORT_ORDER: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

export interface CatalogModel {
	/** Picker identifier (base ID when collapsed, full model ID when expanded). */
	readonly id: string;
	/** Model value sent to ACP `configOptions` (`category: 'model'`). */
	readonly baseId: string;
	/** Display name shown in the VS Code model picker. */
	readonly name: string;
	/** Model family derived from the discovered ID. */
	readonly family: string;
	readonly contextWindow: number;
	readonly maxOutputTokens: number;
	/** Fixed tier when the picker row represents a single tier (expanded mode). */
	readonly fixedTier?: ThinkingTier;
	/** Published effort tiers available for this model (present on collapsed entries). */
	readonly tierVariants?: Partial<Record<ThinkingTier, string>>;
}

/**
 * Per-model controls rendered beside the model in the VS Code picker.
 *
 * `configurationSchema` is absent from `@types/vscode` 1.108 but honoured at runtime.
 */
export interface ModelConfigurationSchema {
	readonly properties: {
		reasoningEffort?: {
			readonly type: 'string';
			readonly title: string;
			readonly enum: readonly Effort[];
			readonly enumItemLabels: readonly string[];
			readonly enumDescriptions: readonly string[];
			readonly default: Effort;
			readonly group: 'navigation';
		};
	};
}

export type ProviderChatInformation = vscode.LanguageModelChatInformation & {
	readonly configurationSchema?: ModelConfigurationSchema;
};

const TIER_SUFFIX_PATTERN = /-(xhigh|extra-high|high|medium|low|extra-low|minimal|agent)$/i;

/** Recovers the effort tier encoded in a discovered model ID, if any. */
export function tierOf(id: string): ThinkingTier | undefined {
	const match = TIER_SUFFIX_PATTERN.exec(id);
	if (!match) {
		return undefined;
	}
	const suffix = match[1].toLowerCase();
	switch (suffix) {
		case 'xhigh':
		case 'extra-high':
			return 'xhigh';
		case 'high':
		case 'agent':
			return 'high';
		case 'medium':
			return 'medium';
		case 'low':
		case 'extra-low':
		case 'minimal':
			return 'low';
		default:
			return undefined;
	}
}

/** Strips a trailing tier suffix to recover the ACP base model ID. */
export function baseModelId(id: string): string {
	return id.replace(TIER_SUFFIX_PATTERN, '');
}

/** Strips a trailing "(XHigh)" / "(High)" / "(Medium)" / "(Low)" label from a display name. */
export function baseDisplayName(name: string): string {
	return name
		.replace(/\s*\((?:xhigh|extra[\s-]?high|high|medium|low|minimal|extra[\s-]?low)\)\s*$/i, '')
		.trim();
}

export function familyOf(id: string): string {
	const lower = id.toLowerCase();
	if (lower.includes('claude')) {
		return 'claude';
	}
	if (lower.includes('gemini')) {
		return 'gemini';
	}
	return 'antigravity';
}

function defaultLimits(family: string): { contextWindow: number; maxOutputTokens: number } {
	if (family === 'claude') {
		return { contextWindow: 200_000, maxOutputTokens: 64_000 };
	}
	return { contextWindow: 1_048_576, maxOutputTokens: 65_536 };
}

/** Converts discovered `agy models` entries into picker catalog models. */
export function buildCatalog(
	discovered: readonly DiscoveredModel[],
	collapse: boolean,
): CatalogModel[] {
	const expanded: CatalogModel[] = discovered.map((entry) => {
		const family = familyOf(entry.id);
		const limits = defaultLimits(family);
		const tier = tierOf(entry.id);
		return {
			id: entry.id,
			baseId: tier ? baseModelId(entry.id) : entry.id,
			name: entry.name,
			family,
			contextWindow: limits.contextWindow,
			maxOutputTokens: limits.maxOutputTokens,
			...(tier ? { fixedTier: tier } : {}),
		};
	});

	return collapse ? collapseTiers(expanded) : expanded;
}

/**
 * Folds sibling effort tiers that share the same base model ID into a single picker entry
 * with a Thinking Effort control. Models without multiple published tiers stay as-is.
 */
export function collapseTiers(models: readonly CatalogModel[]): CatalogModel[] {
	const groups = new Map<string, CatalogModel[]>();
	for (const model of models) {
		const list = groups.get(model.baseId);
		if (list) {
			list.push(model);
		} else {
			groups.set(model.baseId, [model]);
		}
	}

	const result: CatalogModel[] = [];
	for (const [baseId, group] of groups) {
		const tiered = group.filter((entry) => entry.fixedTier !== undefined);
		const untiered = group.filter((entry) => entry.fixedTier === undefined);

		if (tiered.length < 2) {
			result.push(...group);
			continue;
		}

		const tierVariants: Partial<Record<ThinkingTier, string>> = {};
		for (const entry of tiered) {
			const tier = entry.fixedTier!;
			tierVariants[tier] ??= entry.id;
		}

		const representative =
			tiered.find((entry) => entry.fixedTier === 'high') ??
			tiered.find((entry) => entry.fixedTier === 'medium') ??
			tiered[0];

		result.push({
			id: baseId,
			baseId,
			name: baseDisplayName(representative.name) || representative.name,
			family: representative.family,
			contextWindow: representative.contextWindow,
			maxOutputTokens: representative.maxOutputTokens,
			tierVariants,
		});
		result.push(...untiered);
	}

	return result;
}

const EFFORT_LABEL: Record<Effort, string> = {
	low: 'Low',
	medium: 'Medium',
	high: 'High',
	xhigh: 'XHigh',
};

const EFFORT_DESCRIPTION: Record<Effort, string> = {
	low: 'Fastest. Least thinking before answering.',
	medium: 'Balanced thinking for everyday work.',
	high: 'Deeper thinking for complex tasks.',
	xhigh: 'Extra-high thinking, when supported by the model.',
};

export function availableEfforts(model: CatalogModel): Effort[] {
	if (!model.tierVariants) {
		return [];
	}
	return EFFORT_ORDER.filter((effort) => model.tierVariants![effort] !== undefined);
}

export function buildConfigurationSchema(
	model: CatalogModel,
	defaultEffort: Effort,
): ModelConfigurationSchema | undefined {
	const efforts = availableEfforts(model);
	if (efforts.length < 2) {
		return undefined;
	}
	const fallbackDefault = efforts.includes(defaultEffort)
		? defaultEffort
		: efforts.includes('high')
			? 'high'
			: efforts[efforts.length - 1];

	return {
		properties: {
			reasoningEffort: {
				type: 'string',
				title: 'Thinking Effort',
				enum: efforts,
				enumItemLabels: efforts.map((effort) => EFFORT_LABEL[effort]),
				enumDescriptions: efforts.map((effort) => EFFORT_DESCRIPTION[effort]),
				default: fallbackDefault,
				group: 'navigation',
			},
		},
	};
}

/** Clamps a requested effort against a set of supported values (from model or ACP configOptions). */
export function clampEffort(requested: Effort, supported: readonly string[]): Effort | undefined {
	const valid = supported.filter(isEffort);
	if (valid.length === 0) {
		return undefined;
	}
	if (valid.includes(requested)) {
		return requested;
	}
	const fallbackOrder: readonly Effort[] =
		requested === 'xhigh'
			? ['high', 'medium', 'low']
			: requested === 'high'
				? ['xhigh', 'medium', 'low']
				: requested === 'medium'
					? ['high', 'low', 'xhigh']
					: ['medium', 'high', 'xhigh'];
	for (const candidate of fallbackOrder) {
		if (valid.includes(candidate)) {
			return candidate;
		}
	}
	return valid[0];
}

export interface EffortSources {
	readonly modelOptions?: Record<string, unknown>;
	readonly modelConfiguration?: Record<string, unknown>;
	readonly configuration?: Record<string, unknown>;
}

export type EffortSource = 'modelConfiguration' | 'modelOptions' | 'configuration' | 'setting';

export function isEffort(value: unknown): value is Effort {
	return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh';
}

function readEffortFromBag(bag: Record<string, unknown> | undefined): Effort | undefined {
	if (!bag) {
		return undefined;
	}
	const nested = (key: string): unknown => {
		const inner = bag[key];
		return inner && typeof inner === 'object' ? (inner as Record<string, unknown>).effort : undefined;
	};
	const candidates = [
		bag.reasoningEffort,
		bag.thinkingEffort,
		nested('reasoning'),
		nested('thinking'),
		bag.thinking,
	];
	for (const candidate of candidates) {
		if (isEffort(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

export function resolveEffort(
	sources: EffortSources,
	fallback: Effort,
): { effort: Effort; source: EffortSource } {
	const ordered: Array<[EffortSource, Record<string, unknown> | undefined]> = [
		['modelConfiguration', sources.modelConfiguration],
		['modelOptions', sources.modelOptions],
		['configuration', sources.configuration],
	];
	for (const [source, bag] of ordered) {
		const effort = readEffortFromBag(bag);
		if (effort) {
			return { effort, source };
		}
	}
	return { effort: fallback, source: 'setting' };
}

/** True when a hidden-model pattern matches either the picker ID, base ID, or any collapsed variant. */
export function isHiddenModel(model: CatalogModel, hidden: ReadonlySet<string>): boolean {
	if (hidden.has(model.id) || hidden.has(model.baseId)) {
		return true;
	}
	if (model.tierVariants) {
		return Object.values(model.tierVariants).some((variantId) => variantId !== undefined && hidden.has(variantId));
	}
	return false;
}
