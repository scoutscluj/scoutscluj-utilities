<script lang="ts">
	import { DropdownMenu } from 'bits-ui';
	import { Ellipsis } from '@lucide/svelte';
	let {
		label,
		items,
		visibleLabel
	}: {
		label: string;
		visibleLabel?: string;
		items: { label: string; action: () => void; destructive?: boolean; disabled?: boolean }[];
	} = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		class={visibleLabel ? 'labeled-trigger' : 'sc-icon-button'}
		aria-label={label}
	>
		{#if visibleLabel}<span>{visibleLabel}</span>{/if}
		<Ellipsis size={18} aria-hidden="true" />
	</DropdownMenu.Trigger>
	<DropdownMenu.Portal>
		<DropdownMenu.Content class="sc-menu-content" align="end" sideOffset={6}>
			<DropdownMenu.Group>
				{#each items as item (item.label)}
					<DropdownMenu.Item
						class="sc-menu-item"
						data-destructive={item.destructive || undefined}
						disabled={item.disabled}
						onSelect={item.action}>{item.label}</DropdownMenu.Item
					>
				{/each}
			</DropdownMenu.Group>
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>

<style>
	:global(.labeled-trigger) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 6px 9px;
		border: 1px solid var(--sc-border);
		border-radius: 7px;
		background: var(--sc-surface);
		color: var(--sc-ink);
		font-size: 0.8125rem;
		cursor: pointer;
	}
	:global(.labeled-trigger:hover) {
		background: var(--sc-inset);
	}
</style>
