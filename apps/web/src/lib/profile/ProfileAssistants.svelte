<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidate } from '$app/navigation';
	import { Dialog } from 'bits-ui';
	import { Bot, BookOpen, ChevronRight, X } from '@lucide/svelte';
	import AssistantGuide from './assistants/AssistantGuide.svelte';
	let {
		url,
		connections
	}: { url: string; connections: { client: string; scope: string; expires: string }[] | null } =
		$props();
	const date = new Intl.DateTimeFormat('ro-RO', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'Europe/Bucharest'
	});
</script>

<section aria-labelledby="assistant-title">
	<header>
		<Bot size={21} aria-hidden="true" />
		<h2 id="assistant-title">Asistenți conectați</h2>
		{#if connections?.length}<span>{connections.length}</span>{/if}
	</header>
	{#if !connections}
		<p role="status">Conexiunile nu au putut fi încărcate.</p>
		<button type="button" class="retry" onclick={() => invalidate('app:mcp-connections')}
			>Încearcă din nou</button
		>
	{:else if connections.length}
		<ul>
			{#each connections.slice(0, 2) as item, i (i)}
				<li>
					<strong>{item.client}</strong> · {item.scope.split(' ').includes('resurse.write')
						? 'Citire și modificare'
						: 'Doar citire'}
					<small>Expiră la {date.format(new Date(item.expires))}</small>
				</li>
			{/each}
		</ul>
	{:else}
		<p>
			Nu ai asistenți conectați. Poți întreba ChatGPT, Claude sau Codex ce activități urmează sau ce
			cotizații ai de plătit.
		</p>
	{/if}
	<Dialog.Root>
		<Dialog.Trigger class="guide-trigger"
			><BookOpen size={17} aria-hidden="true" />Instrucțiuni și capacități</Dialog.Trigger
		>
		<Dialog.Portal>
			<Dialog.Overlay class="sc-dialog-overlay" />
			<Dialog.Content class="sc-dialog-content sc-dialog-wide assistant-dialog">
				<div class="sc-dialog-heading">
					<Dialog.Title class="sc-dialog-title">Instrucțiuni și capacități</Dialog.Title>
					<Dialog.Close class="sc-icon-button" aria-label="Închide ghidul"
						><X size={19} /></Dialog.Close
					>
				</div>
				<AssistantGuide {url} />
			</Dialog.Content>
		</Dialog.Portal>
	</Dialog.Root>
	{#if connections?.length}<a href={resolve('/profile/mcp')}
			>{connections.length > 2 ? 'Vezi toate conexiunile' : 'Gestionează accesul'}<ChevronRight
				size={16}
				aria-hidden="true"
			/></a
		>{/if}
</section>

<style>
	section {
		min-width: 0;
		box-sizing: border-box;
		max-width: 680px;
		background: var(--sc-surface);
		border: 1px solid var(--sc-border);
		border-radius: 10px;
		padding: 16px;
		margin-top: 24px;
		color: var(--sc-ink);
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	header,
	a,
	:global(.guide-trigger) {
		display: flex;
		align-items: center;
		gap: 9px;
		color: var(--sc-link);
	}
	header {
		min-height: 36px;
	}
	h2 {
		color: var(--sc-ink);
		font-size: 18px;
		font-weight: 600;
		margin: 0;
	}
	header span {
		padding: 3px 8px;
		border-radius: 20px;
		background: var(--sc-success-soft);
		color: var(--sc-success);
		font-weight: 600;
	}
	p,
	ul {
		margin: 8px 0 14px;
		padding: 0;
		list-style: none;
		line-height: 1.55;
	}
	p,
	small {
		color: var(--sc-muted);
	}
	li + li {
		margin-top: 8px;
	}
	small {
		display: block;
		font-size: 13px;
	}
	:global(.guide-trigger),
	.retry {
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		min-height: 44px;
		background: var(--sc-accent-soft);
		border: 0;
		border-radius: 7px;
		justify-content: center;
		padding: 8px;
		width: 100%;
	}
	.retry {
		background: transparent;
		color: var(--sc-link);
		margin-bottom: 6px;
	}
	:global(.guide-trigger:hover) {
		background: var(--sc-accent);
		color: var(--sc-on-accent);
	}
	a {
		width: fit-content;
		margin: 6px auto -6px;
		font-size: 13px;
		min-height: 38px;
		text-decoration: none;
	}
	a:hover,
	.retry:hover {
		text-decoration: underline;
	}
	:global(.assistant-dialog.sc-dialog-content) {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		height: min(675px, calc(100dvh - 48px));
		color: var(--sc-ink);
	}
	:global(.assistant-dialog .sc-dialog-heading) {
		align-items: center;
		border: 0;
		padding: 12px 18px 4px 24px;
	}
	:global(.assistant-dialog :is(button, a, summary, select):focus-visible),
	:global(.guide-trigger:focus-visible),
	a:focus-visible,
	.retry:focus-visible {
		outline: 2px solid var(--sc-focus);
		outline-offset: 2px;
	}
	@media (max-width: 620px) {
		:global(.assistant-dialog.sc-dialog-content) {
			width: calc(100vw - 16px);
			height: calc(100dvh - 20px);
		}
		:global(.assistant-dialog .sc-dialog-heading) {
			padding: 6px 10px 0 16px;
			gap: 4px;
		}
		:global(.assistant-dialog .sc-dialog-title) {
			font-size: 17px;
		}
	}
</style>
