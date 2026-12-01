import { describe, expect, it } from 'vitest';
import {
	availableEfforts,
	baseDisplayName,
	baseModelId,
	buildCatalog,
	buildConfigurationSchema,
	clampEffort,
	isHiddenModel,
	resolveEffort,
	tierOf,
} from '../src/models/catalog';
import { parseAgyModelsOutput } from '../src/models/discovery';

const OBSERVED_AGY_MODELS_STDOUT = [
	'gemini-4-neon-high\tGemini 4 Neon (High)',
	'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
	'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
	'gemini-4-neon-low\tGemini 4 Neon (Low)',
	'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
	'gemini-4-carbon-high\tGemini 4 Carbon (High)',
	'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
	'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
	'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
	'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
	'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
].join('\n');

describe('parseAgyModelsOutput', () => {
	it('parses tab-separated id and display name lines verbatim', () => {
		const parsed = parseAgyModelsOutput(OBSERVED_AGY_MODELS_STDOUT);
		expect(parsed).toHaveLength(11);
		expect(parsed[0]).toEqual({ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' });
		expect(parsed[7]).toEqual({ id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' });
		expect(parsed[10]).toEqual({ id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' });
	});

	it('ignores blank lines, non-tab status lines, and duplicate IDs', () => {
		const raw = [
			'Fetching available models...',
			'',
			'gemini-4-neon-high\tGemini 4 Neon (High)',
			'gemini-4-neon-high\tDuplicate Label',
			'bad line without tab',
			'has space\tInvalid ID',
		].join('\r\n');
		expect(parseAgyModelsOutput(raw)).toEqual([
			{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
		]);
	});
});

describe('tier folding and effort schema', () => {
	it('extracts tier and base model IDs accurately', () => {
		expect(tierOf('gemini-4-neon-xhigh')).toBe('xhigh');
		expect(baseModelId('gemini-4-neon-xhigh')).toBe('gemini-4-neon');
		expect(tierOf('claude-opus-5-5-medium')).toBe('medium');
		expect(baseModelId('claude-opus-5-5-medium')).toBe('claude-opus-5-5');
		expect(tierOf('gemini-pro-orchestrator-neon')).toBeUndefined();
		expect(baseModelId('gemini-pro-orchestrator-neon')).toBe('gemini-pro-orchestrator-neon');
		expect(baseDisplayName('Gemini 4 Neon (XHigh)')).toBe('Gemini 4 Neon');
	});

	it('collapses multi-tier siblings and exposes only published efforts in configurationSchema', () => {
		const discovered = parseAgyModelsOutput(OBSERVED_AGY_MODELS_STDOUT);
		const collapsed = buildCatalog(discovered, true);

		expect(collapsed.map((m) => m.id)).toEqual([
			'gemini-4-neon',
			'gemini-4-carbon',
			'gemini-pro-orchestrator-neon',
			'claude-opus-5-5',
		]);

		const neon = collapsed[0];
		expect(neon.name).toBe('Gemini 4 Neon');
		expect(availableEfforts(neon)).toEqual(['low', 'medium', 'high', 'xhigh']);
		expect(buildConfigurationSchema(neon, 'medium')?.properties.reasoningEffort?.enum).toEqual([
			'low',
			'medium',
			'high',
			'xhigh',
		]);

		const carbon = collapsed[1];
		expect(availableEfforts(carbon)).toEqual(['low', 'medium', 'high']);
		// When defaultEffort is xhigh but model lacks xhigh, default prefers high.
		expect(buildConfigurationSchema(carbon, 'xhigh')?.properties.reasoningEffort?.default).toBe('high');

		const orchestrator = collapsed[2];
		expect(availableEfforts(orchestrator)).toEqual([]);
		expect(buildConfigurationSchema(orchestrator, 'medium')).toBeUndefined();

		const claude = collapsed[3];
		expect(claude.family).toBe('claude');
		expect(availableEfforts(claude)).toEqual(['low', 'medium', 'high']);
	});

	it('preserves every tier as its own row when collapse is false', () => {
		const discovered = parseAgyModelsOutput(OBSERVED_AGY_MODELS_STDOUT);
		const expanded = buildCatalog(discovered, false);
		expect(expanded).toHaveLength(11);
		expect(expanded[0].fixedTier).toBe('high');
		expect(expanded[0].baseId).toBe('gemini-4-neon');
		expect(buildConfigurationSchema(expanded[0], 'medium')).toBeUndefined();
	});

	it('clamps requested effort to supported ACP values', () => {
		expect(clampEffort('xhigh', ['low', 'medium', 'high'])).toBe('high');
		expect(clampEffort('medium', ['low', 'high'])).toBe('high');
		expect(clampEffort('low', ['low', 'medium'])).toBe('low');
		expect(clampEffort('high', [])).toBeUndefined();
	});

	it('resolves effort priority: modelConfiguration > modelOptions > configuration > setting', () => {
		expect(
			resolveEffort(
				{
					modelConfiguration: { reasoningEffort: 'xhigh' },
					modelOptions: { reasoningEffort: 'low' },
				},
				'medium',
			),
		).toEqual({ effort: 'xhigh', source: 'modelConfiguration' });

		expect(resolveEffort({ modelOptions: { thinking: { effort: 'high' } } }, 'low')).toEqual({
			effort: 'high',
			source: 'modelOptions',
		});

		expect(resolveEffort({}, 'medium')).toEqual({ effort: 'medium', source: 'setting' });
	});

	it('matches hiddenModels by picker ID, base ID, or any collapsed variant ID', () => {
		const discovered = parseAgyModelsOutput(OBSERVED_AGY_MODELS_STDOUT);
		const [neon] = buildCatalog(discovered, true);
		expect(isHiddenModel(neon, new Set(['gemini-4-neon']))).toBe(true);
		expect(isHiddenModel(neon, new Set(['gemini-4-neon-xhigh']))).toBe(true);
		expect(isHiddenModel(neon, new Set(['gemini-4-carbon']))).toBe(false);
	});
});
