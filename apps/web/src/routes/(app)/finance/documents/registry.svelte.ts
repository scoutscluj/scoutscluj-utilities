import type { FinancialDocument } from './+page.server';

export function createDocumentRegistry(source: () => FinancialDocument[], onchange?: () => void) {
	// A layout refresh can replace page data while retaining the same document list.
	// Only discard confirmed changes when the server supplies a fresh list.
	let local = $state.raw<{ source: FinancialDocument[]; documents: FinancialDocument[] }>();
	const documents = $derived(local?.source === source() ? local.documents : source());

	function replace(documents: FinancialDocument[]) {
		local = { source: source(), documents };
		onchange?.();
	}

	return {
		get documents() {
			return documents;
		},
		add(document: FinancialDocument) {
			replace([document, ...documents.filter((item) => item.id !== document.id)]);
		},
		update(document: FinancialDocument) {
			replace(documents.map((item) => (item.id === document.id ? document : item)));
		},
		remove(id: number) {
			replace(documents.filter((item) => item.id !== id));
		}
	};
}
