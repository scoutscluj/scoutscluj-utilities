import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { searchTopics, topics } from './catalog';

describe('member MCP guide', () => {
	it('covers every tool in the contract verified against the API registry', () => {
		const inputs = createRequire(import.meta.url)('../../../../../api/test/mcp-inputs.cjs');
		const examples = topics.flatMap((t) => t.examples);
		expect([...new Set(examples.map((e) => e.tool))].sort()).toEqual(Object.keys(inputs).sort());
		expect(new Set(examples.map((e) => e.prompt)).size).toBe(examples.length);
		for (const { action, prompt, mode, tool } of examples) {
			expect(action.trim().length).toBeGreaterThan(0);
			expect(prompt.trim().length).toBeGreaterThan(0);
			expect(mode === 'direct').toBe(
				[
					'obiectiv_nou',
					'activitate_noua',
					'orgo_actualizeaza',
					'orgo_reincearca',
					'cotizatie_verifica_oncr',
					'cotizatie_accepta_baza',
					'cotizatie_realocare',
					'cotizatie_corectie_extras',
					'cotizatie_imparte_excedent',
					'cotizatie_incasare',
					'cotizatie_alocare',
					'adeziune_incasare',
					'adeziune_alocare'
				].includes(tool)
			);
		}
	});
	it('finds unpaid balances by center and unit without diacritics', () => {
		const found = searchTopics('RESTANTE').flatMap((t) => t.examples);
		expect(found.map((e) => e.tool)).toEqual(
			expect.arrayContaining(['cotizatii', 'cotizatii_unitate'])
		);
		expect(found.every((e) => e.mode === 'read')).toBe(true);
		expect(searchTopics('cotizatii neplatite')[0].examples[0].tool).toBe('cotizatii');
		expect(
			searchTopics('stornare alocare')[0].examples.some(
				(e) => e.tool === 'cotizatie_stornare' && e.mode === 'confirm'
			)
		).toBe(true);
		expect(searchTopics('   ')).toEqual(topics);
		expect(searchTopics('inexistent-123')).toEqual([]);
	});
});
