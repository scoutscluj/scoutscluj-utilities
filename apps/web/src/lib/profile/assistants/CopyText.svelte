<script lang="ts">
	import { Copy, Check } from '@lucide/svelte';
	let { text, label = 'Copiază' }: { text: string; label?: string } = $props();
	let state = $state<'idle' | 'done' | 'error'>('idle');
	let field: HTMLElement;
	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			state = 'done';
		} catch {
			const range = document.createRange();
			range.selectNodeContents(field);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			state = 'error';
		}
	}
</script>

<div>
	<span bind:this={field}>{text}</span>
	<button type="button" onclick={copy} aria-live="polite">
		{#if state === 'done'}<Check size={16} />Copiat{:else}<Copy size={16} />{label}{/if}
	</button>
</div>
{#if state === 'error'}<small role="status"
		>Textul este selectat. Apasă Ctrl+C sau folosește opțiunea Copiază de pe telefon.</small
	>{/if}

<style>
	div {
		display: flex;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		background: var(--sc-inset);
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		padding: 8px 10px;
		margin: 10px 0;
	}
	span {
		flex: 1 1 200px;
		user-select: all;
		overflow-wrap: anywhere;
		font-weight: 500;
		line-height: 1.45;
	}
	button {
		background: var(--sc-surface);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		border: 1px solid var(--sc-border-strong);
		color: var(--sc-link);
		border-radius: 6px;
		min-height: 40px;
		padding: 6px 10px;
		cursor: pointer;
	}
	button:hover {
		background: var(--sc-accent-soft);
	}
</style>
