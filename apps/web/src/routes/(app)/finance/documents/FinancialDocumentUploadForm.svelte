<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { toast } from 'svelte-sonner';
	import type { Activity, ActivityType, FinancialDocument } from './+page.server';

	type Props = {
		onuploaded: (document: FinancialDocument) => void;
		activities?: Activity[];
		handoffMode: 'review_first' | 'direct_to_keez';
		showHeader?: boolean;
		fixedActivityId?: number;
		fixedActivityLabel?: string;
	};

	let {
		onuploaded,
		activities = [],
		handoffMode,
		showHeader = true,
		fixedActivityId,
		fixedActivityLabel
	}: Props = $props();

	let pending = $state(false);
	let uploadError = $state('');
	const upload: SubmitFunction<
		{ document: FinancialDocument; message: string },
		{ message: string }
	> = ({ cancel }) => {
		if (pending) return cancel();
		pending = true;
		uploadError = '';
		return ({ result }) => {
			pending = false;
			if (result.type === 'success' && result.data?.document) {
				const { document, message } = result.data;
				onuploaded(document);
				if (document.status === 'send_failed') {
					toast.error(document.lastHandoffError ?? 'Document încărcat, dar trimiterea a eșuat.');
				} else {
					toast.success(message);
				}
				return;
			}
			uploadError = (result.type === 'failure' && result.data?.message) || 'Încărcarea a eșuat.';
		};
	};

	const activityTypeLabels: Record<ActivityType, string> = {
		camp: 'Camp',
		hike: 'Drumeție',
		festival: 'Festival',
		training: 'Formare',
		meeting: 'Întâlnire',
		other: 'Alt tip'
	};
</script>

<form
	class="upload-form"
	method="POST"
	action="?/upload"
	enctype="multipart/form-data"
	use:enhance={upload}
>
	{#if showHeader}
		<div>
			<p class="panel-title">Încărcare document</p>
			<p class="panel-subtitle">PDF sau imagine convertită automat în PDF, maxim 15 MB.</p>
		</div>
	{/if}

	<p class="handoff-note">
		{handoffMode === 'direct_to_keez'
			? 'Documentul va fi trimis automat către contabilitate după încărcare.'
			: 'Documentul va fi gata de trimis către contabilitate pentru responsabilul financiar.'}
	</p>

	<label>
		<span>Document</span>
		<input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif" required />
	</label>

	{#if fixedActivityId}
		<input type="hidden" name="activityId" value={fixedActivityId} />
		<div class="fixed-activity">
			<span>Activitate</span>
			<strong>{fixedActivityLabel ?? 'Activitatea curenta'}</strong>
		</div>
	{:else}
		<label>
			<span>Activitate</span>
			<select name="activityId">
				<option value="">Fără activitate</option>
				{#each activities as activity (activity.id)}
					<option value={activity.id}>
						{activity.title} · {activityTypeLabels[activity.type]}
					</option>
				{/each}
			</select>
		</label>
	{/if}

	<label>
		<span>Notițe</span>
		<textarea name="notes" rows="4" placeholder="Opțional"></textarea>
	</label>

	{#if uploadError}
		<p role="alert">{uploadError}</p>
	{/if}
	<button type="submit" disabled={pending}>{pending ? 'Se încarcă…' : 'Trimite documentul'}</button>
</form>

<style>
	.upload-form {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
		align-content: start;
		gap: 14px;
	}

	.panel-title,
	p {
		margin: 0;
	}

	.panel-title {
		font-size: 1rem;
		font-weight: 600;
	}

	.panel-subtitle,
	.handoff-note {
		margin-top: 4px;
		color: var(--sc-muted);
		font-size: 0.92rem;
	}

	.handoff-note {
		border-left: 3px solid var(--sc-success);
		background: var(--sc-success-soft);
		padding: 10px 12px;
		font-weight: 600;
	}

	label {
		display: grid;
		min-width: 0;
		gap: 6px;
		font-weight: 600;
	}

	.fixed-activity {
		display: grid;
		gap: 4px;
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		background: var(--sc-canvas);
		padding: 10px 12px;
		color: var(--sc-ink);
	}

	.fixed-activity span {
		font-size: 0.78rem;
		font-weight: 600;
		letter-spacing: 0;
		text-transform: uppercase;
	}

	.fixed-activity strong {
		min-width: 0;
		overflow: hidden;
		color: var(--sc-ink);
		font-size: 0.95rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	input,
	select,
	textarea {
		width: 100%;
		min-width: 0;
		border: 1px solid var(--sc-control-border);
		border-radius: 8px;
		background: var(--sc-surface);
		padding: 10px 12px;
		color: var(--sc-ink);
	}

	textarea {
		resize: vertical;
	}

	button {
		min-height: 44px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-radius: 8px;
		background: var(--sc-accent);
		padding: 0 14px;
		color: var(--sc-on-accent);
		font-weight: 600;
		cursor: pointer;
	}

	button:hover {
		background: var(--sc-accent-hover);
	}

	@media (max-width: 620px) {
		button {
			width: 100%;
		}
	}
</style>
