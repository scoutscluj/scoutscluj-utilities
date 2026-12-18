<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Send, X } from '@lucide/svelte';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import ActionMenu from '$lib/components/ui/ActionMenu.svelte';
	import DocumentPreview from '$lib/components/finance/DocumentPreview.svelte';
	import { financialStatusLabels, formatBytes, formatDateTime } from '$lib/finance/document-format';
	import type { FinancialDocument, FinancialDocumentStatus } from './+page.server';
	import type { SubmitFunction } from '@sveltejs/kit';

	type Props = {
		document: FinancialDocument;
		isFinanceManager: boolean;
		onupdate: (document: FinancialDocument) => void;
		ondelete: (id: number) => void;
	};

	let { document, isFinanceManager, onupdate, ondelete }: Props = $props();
	let editDialogOpen = $state(false);
	let pending = $state<'send' | 'delete' | 'edit'>();
	let deleteForm = $state<HTMLFormElement>();

	const legacyReadyStatuses = new Set<FinancialDocumentStatus>(['uploaded', 'in_review']);
	const hiddenStatusOptions = new Set<FinancialDocumentStatus>(['uploaded', 'in_review']);
	const statusOptions = Object.entries(financialStatusLabels) as [
		FinancialDocumentStatus,
		string
	][];
	const visibleStatusOptions = statusOptions.filter(([value]) => !hiddenStatusOptions.has(value));
	const manuallySendableStatuses = new Set<FinancialDocumentStatus>([
		'uploaded',
		'in_review',
		'ready_to_send'
	]);
	const displayStatus = $derived(
		legacyReadyStatuses.has(document.status) ? 'ready_to_send' : document.status
	);

	const handoff = $derived.by(() => {
		const { status } = document;
		if (status === 'send_failed') return { action: 'retry', label: 'Reîncearcă trimiterea' };
		if (status === 'sent') return { action: 'resend', label: 'Retrimite la contabilitate' };
		if (manuallySendableStatuses.has(status))
			return { action: 'send', label: 'Trimite la contabilitate' };
	});
	const fileHref = $derived(resolve(`/finance/documents/${document.id}/file`));

	type DocumentActionPayload = {
		message?: string;
		document?: FinancialDocument;
	};

	const submitAction =
		(
			action: 'send' | 'delete' | 'edit'
		): SubmitFunction<DocumentActionPayload, DocumentActionPayload> =>
		({ cancel }) => {
			if (pending) return cancel();
			if (
				action === 'delete' &&
				!window.confirm(`Ștergi documentul "${document.originalFilename}"?`)
			) {
				return cancel();
			}
			pending = action;
			return ({ result }) => {
				pending = undefined;
				if (result.type !== 'success') {
					toast.error(
						(result.type === 'failure' && result.data?.message) || 'Operațiunea nu a reușit.'
					);
					return;
				}

				if (action === 'delete') {
					ondelete(document.id);
				} else if (result.data?.document) {
					const updated = result.data.document;
					onupdate(updated);
					editDialogOpen = false;
					if (action === 'send' && updated.status === 'send_failed') {
						toast.error(updated.lastHandoffError ?? 'Trimiterea către contabilitate a eșuat.');
						return;
					}
				}
				if (result.data?.message) toast.success(result.data.message);
			};
		};
</script>

<article class="document-row" class:manager={isFinanceManager}>
	<DocumentPreview
		documentId={document.id}
		filename={document.originalFilename}
		contentType={document.contentType}
		compact
		dense
	/>

	<div class="document-main">
		<div class="document-title-line">
			<h3>{document.originalFilename}</h3>
			<span class={`status ${displayStatus}`}>{financialStatusLabels[displayStatus]}</span>
		</div>

		<div class="meta-grid">
			<span>{formatDateTime(document.createdAt)}</span>
			<span>{formatBytes(document.fileSize)}</span>
			<span>{document.uploaderName}</span>
			{#if document.activityId && document.activityTitle}
				<a href={resolve(`/activities/${document.activityId}`)}>{document.activityTitle}</a>
			{:else if document.activityName}
				<span>{document.activityName}</span>
			{/if}
		</div>

		{#if document.notes || document.reviewerNotes || document.lastHandoffError}
			<div class="feedback-stack">
				{#if document.notes}
					<p class="notes">{document.notes}</p>
				{/if}
				{#if document.reviewerNotes}
					<p class="reviewer-notes">{document.reviewerNotes}</p>
				{/if}
				{#if document.lastHandoffError}
					<p class="handoff-error">{document.lastHandoffError}</p>
				{/if}
			</div>
		{/if}
	</div>

	<div class="actions-area" aria-label="Acțiuni document">
		{#if isFinanceManager}
			{#if pending === 'delete'}<span role="status">Se șterge…</span>{:else if handoff}
				<form method="POST" action="?/sendDocument" use:enhance={submitAction('send')}>
					<input type="hidden" name="documentId" value={document.id} />
					<input type="hidden" name="handoffAction" value={handoff.action} />
					<button class="handoff-action" type="submit" disabled={!!pending}>
						<Send size={16} aria-hidden="true" />
						{pending === 'send' ? 'Se trimite…' : handoff.label}
					</button>
				</form>
			{/if}
			<ActionMenu
				label={`Acțiuni pentru ${document.originalFilename}`}
				items={[
					{
						label: 'Editează documentul',
						disabled: !!pending,
						action: () => (editDialogOpen = true)
					},
					{ label: 'Descarcă documentul', action: () => window.location.assign(fileHref) },
					{
						label: 'Șterge documentul',
						destructive: true,
						disabled: !!pending,
						action: () => deleteForm?.requestSubmit()
					}
				]}
			/>
			<form
				hidden
				bind:this={deleteForm}
				method="POST"
				action="?/deleteDocument"
				use:enhance={submitAction('delete')}
			>
				<input type="hidden" name="documentId" value={document.id} />
			</form>
		{:else}
			<a href={fileHref}>Descarcă documentul</a>
		{/if}
	</div>
</article>

{#if isFinanceManager}
	<Dialog.Root bind:open={editDialogOpen}>
		<Dialog.Portal>
			<Dialog.Overlay class="document-dialog-overlay" />
			<Dialog.Content class="document-dialog-content">
				<div class="dialog-heading">
					<div>
						<Dialog.Title class="dialog-title">Editează documentul</Dialog.Title>
						<Dialog.Description class="dialog-description">
							{document.originalFilename}
						</Dialog.Description>
					</div>
					<Dialog.Close class="dialog-icon-button" aria-label="Închide dialogul">
						<X size={18} strokeWidth={2.4} aria-hidden="true" />
					</Dialog.Close>
				</div>

				<form
					class="dialog-form"
					method="POST"
					action="?/updateStatus"
					use:enhance={submitAction('edit')}
				>
					<input type="hidden" name="documentId" value={document.id} />
					<label>
						<span>Stare</span>
						<select name="status">
							{#each visibleStatusOptions as [value, label] (value)}
								<option {value} selected={value === displayStatus}>{label}</option>
							{/each}
						</select>
					</label>
					<label>
						<span>Observații</span>
						<textarea name="reviewerNotes" rows="4">{document.reviewerNotes ?? ''}</textarea>
					</label>

					<div class="dialog-actions">
						<Dialog.Close class="secondary-action" type="button">Anulează</Dialog.Close>
						<button class="primary-action" type="submit" disabled={!!pending}
							>{pending === 'edit' ? 'Se salvează…' : 'Salvează'}</button
						>
					</div>
				</form>
			</Dialog.Content>
		</Dialog.Portal>
	</Dialog.Root>
{/if}

<style>
	.document-row {
		display: grid;
		grid-template-columns: 48px minmax(0, 1fr) auto;
		gap: 10px;
		align-items: center;
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		background: var(--sc-surface);
		padding: 8px 10px;
	}

	.document-row:hover {
		background: var(--sc-canvas);
		box-shadow: inset 3px 0 0 var(--sc-accent);
	}

	.document-main,
	.feedback-stack {
		min-width: 0;
		display: grid;
		gap: 5px;
	}

	.document-title-line {
		min-width: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	h3,
	p {
		margin: 0;
	}

	h3 {
		min-width: 0;
		overflow: hidden;
		color: var(--sc-ink);
		font-size: 0.95rem;
		line-height: 1.25;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.status {
		flex: 0 0 auto;
		border-radius: 999px;
		padding: 3px 8px;
		font-size: 0.72rem;
		font-weight: 600;
		line-height: 1.2;
		white-space: nowrap;
	}

	.ready_to_send {
		background: var(--sc-info-soft);
		color: var(--sc-info);
	}

	.sent {
		background: var(--sc-success-soft);
		color: var(--sc-success);
	}

	.needs_clarification {
		background: var(--sc-warning-soft);
		color: var(--sc-warning);
	}

	.rejected {
		background: var(--sc-accent-soft);
		color: var(--sc-danger);
	}

	.send_failed {
		background: var(--sc-accent-soft);
		color: var(--sc-danger);
	}

	.archived {
		background: var(--sc-inset);
		color: var(--sc-muted);
	}

	.meta-grid {
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		color: var(--sc-muted);
		font-size: 0.8rem;
		font-weight: 600;
	}

	.meta-grid span,
	.meta-grid a {
		border-right: 1px solid var(--sc-border-strong);
		padding-right: 6px;
	}

	.meta-grid a {
		color: var(--sc-link);
		font-weight: 600;
	}

	.meta-grid span:last-child,
	.meta-grid a:last-child {
		border-right: 0;
		padding-right: 0;
	}

	.notes,
	.reviewer-notes {
		overflow-wrap: anywhere;
		color: var(--sc-muted);
		font-size: 0.83rem;
		line-height: 1.35;
	}

	.reviewer-notes {
		border-left: 3px solid var(--sc-success);
		padding-left: 8px;
	}

	.handoff-error {
		border-left: 3px solid var(--sc-danger);
		background: var(--sc-accent-soft);
		padding: 7px 9px;
		color: var(--sc-danger);
		font-size: 0.84rem;
		font-weight: 600;
	}

	.actions-area {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 6px;
		border-left: 1px solid var(--sc-border);
		padding-left: 10px;
	}

	.handoff-action {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 6px 10px;
		border: 1px solid var(--sc-control-border);
		border-radius: 7px;
		background: var(--sc-surface);
		color: var(--sc-link);
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 600;
		cursor: pointer;
	}
	.handoff-action:hover {
		background: var(--sc-accent-soft);
	}
	.handoff-action:disabled {
		cursor: wait;
	}
	:global(.dialog-icon-button) {
		width: 34px;
		height: 34px;
		flex: 0 0 auto;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		background: var(--sc-surface);
		color: var(--sc-ink);
		text-decoration: none;
		cursor: pointer;
	}

	:global(.dialog-icon-button:hover) {
		border-color: var(--sc-control-border);
		background: var(--sc-canvas);
	}

	:global(.dialog-icon-button:focus-visible),
	.primary-action:focus-visible,
	:global(.secondary-action:focus-visible) {
		outline: 3px solid rgb(200 30 30 / 0.24);
		outline-offset: 2px;
	}

	:global(.document-dialog-overlay) {
		position: fixed;
		inset: 0;
		z-index: 50;
		background: rgb(15 23 42 / 0.4);
	}

	:global(.document-dialog-content) {
		position: fixed;
		top: 50%;
		left: 50%;
		z-index: 60;
		width: min(520px, calc(100vw - 32px));
		display: grid;
		gap: 18px;
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		background: var(--sc-surface);
		padding: 18px;
		box-shadow: var(--sc-shadow);
		transform: translate(-50%, -50%);
	}

	.dialog-heading {
		min-width: 0;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	:global(.dialog-title) {
		margin: 0;
		color: var(--sc-ink);
		font-size: 1.12rem;
		font-weight: 600;
	}

	:global(.dialog-description) {
		max-width: 380px;
		margin-top: 4px;
		overflow: hidden;
		color: var(--sc-muted);
		font-size: 0.92rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dialog-form {
		display: grid;
		gap: 14px;
	}

	label {
		display: grid;
		gap: 6px;
		color: var(--sc-ink);
		font-size: 0.88rem;
		font-weight: 600;
	}

	label span {
		font-size: 0.78rem;
		font-weight: 600;
		letter-spacing: 0;
		text-transform: uppercase;
	}

	select,
	textarea {
		width: 100%;
		min-width: 0;
		border: 1px solid var(--sc-border-strong);
		border-radius: 8px;
		background: var(--sc-surface);
		padding: 9px 10px;
		color: var(--sc-ink);
		font: inherit;
	}

	textarea {
		resize: vertical;
	}

	.dialog-actions {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
	}

	.primary-action,
	:global(.secondary-action) {
		min-height: 44px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: 8px;
		padding: 0 14px;
		font-weight: 600;
		cursor: pointer;
	}

	.primary-action {
		border: 0;
		background: var(--sc-accent);
		color: var(--sc-on-accent);
	}

	.primary-action:hover {
		background: var(--sc-accent-hover);
	}

	:global(.secondary-action) {
		border: 1px solid var(--sc-border);
		background: var(--sc-surface);
		color: var(--sc-ink);
	}

	:global(.secondary-action:hover) {
		background: var(--sc-canvas);
	}

	@media (max-width: 760px) {
		.document-row {
			grid-template-columns: 48px minmax(0, 1fr);
		}

		.actions-area {
			grid-column: 1 / -1;
			justify-content: flex-start;
			border-left: 0;
			border-top: 1px solid var(--sc-border);
			padding: 8px 0 0;
		}
	}

	@media (max-width: 520px) {
		.document-title-line {
			display: grid;
			align-items: start;
			justify-content: stretch;
		}

		h3 {
			white-space: normal;
		}

		.dialog-actions {
			display: grid;
		}

		.primary-action,
		:global(.secondary-action) {
			width: 100%;
		}
	}
</style>
