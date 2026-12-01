<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import type { SubmitFunction } from '@sveltejs/kit';
	import FormFeedback from '$lib/components/ui/FormFeedback.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import type { LocalAccessMember } from './+page.server';
	let { data, form } = $props();
	let busy = $state(false);
	let revokeTarget = $state<LocalAccessMember | null>(null);
	let revokeOpen = $state(false);
	const categories = { lideri: 'Lideri', scouteri: 'Scouteri', voluntari: 'Voluntari' };
	const submit: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			try {
				await update();
				if (result.type === 'success' || result.type === 'failure') revokeOpen = false;
			} finally {
				busy = false;
			}
		};
	};
	const date = (value: string) =>
		new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium' }).format(new Date(value));
</script>

<svelte:head><title>Acces local | Scouts Cluj Utilities</title></svelte:head>

<section class="access-page">
	<header>
		<a href={resolve('/admin/users')}>← Utilizatori</a>
		<h1>Acces pentru persoane din alte centre</h1>
		<p>
			Aprobă individual colaboratorii activi în Cluj. Centrul lor din Membri Scout rămâne păstrat.
		</p>
	</header>
	{#if form?.message}<FormFeedback
			message={form.message}
			kind={form.success ? 'success' : 'error'}
		/>{/if}
	<section class="panel" aria-labelledby="verify-title">
		<h2 id="verify-title">Acordă acces local</h2>
		<form method="POST" action="?/preview" use:enhance={submit} class="lookup">
			<label for="identifier">ID din Membri Scout</label>
			<div class="lookup-controls">
				<input
					id="identifier"
					name="identifier"
					required
					maxlength="40"
					value={form?.identifier ?? ''}
					aria-describedby="identifier-help"
				/>
				<button disabled={busy}>{busy ? 'Se verifică…' : 'Verifică persoana'}</button>
			</div>
			<p id="identifier-help" class="muted">
				Introdu ID-ul numeric Orgo sau codul de membru. Persoana poate fi aprobată înainte de prima
				autentificare.
			</p>
		</form>
		{#if form?.preview}
			{@const person = form.preview}
			<div class="identity" aria-live="polite">
				<h3>{person.name}</h3>
				<p>
					{person.localCenterName} · ID Orgo {person.orgoId}{person.cardId
						? ` · ${person.cardId}`
						: ''}
				</p>
				<p class="muted">Membru activ, adult verificat în Membri Scout.</p>
			</div>
			<form method="POST" action="?/grant" use:enhance={submit} class="approval">
				<input type="hidden" name="identifier" value={person.orgoId} />
				<input type="hidden" name="version" value={person.version} />
				<label for="category">Încadrare locală</label>
				<select id="category" name="category" value={person.category}>
					{#each Object.entries(categories) as [value, label] (value)}<option {value}
							>{label}</option
						>{/each}
				</select>
				<label for="reason">Motivul accesului</label>
				<textarea
					id="reason"
					name="reason"
					required
					minlength="3"
					maxlength="1000"
					rows="2"
					placeholder="De exemplu: lider la temerari în Cluj"
				></textarea>
				<p class="muted">
					După aprobare, atribuie responsabilitățile de lider sau scouter din fișa membrului.
					Aprobarea nu acordă roluri de administrator.
				</p>
				<button disabled={busy}>Acordă acces pentru {person.name}</button>
			</form>
		{/if}
	</section>
	<section aria-labelledby="approved-title" class="approved">
		<h2 id="approved-title">Aprobări locale</h2>
		{#if !data.members.length}<p class="muted">Nu există persoane cu acces local aprobat.</p>{/if}
		{#each data.members as member (member.id)}
			<article class="panel member">
				<div class="member-heading">
					<div>
						<h3>{member.name}</h3>
						<p class="muted">
							{member.localCenterName ?? 'Alt centru'} · ID Orgo {member.orgoId}{member.cardId
								? ` · ${member.cardId}`
								: ''}
						</p>
					</div>
					<span class="status" class:active={member.enabled && member.status === 'active'}
						>{!member.enabled
							? 'Acces retras'
							: member.status === 'active'
								? 'Acces aprobat'
								: 'Acces suspendat'}</span
					>
				</div>
				<p>{member.reason}</p>
				<p class="muted">
					Aprobat la {date(member.grantedAt)} · {member.hasAccount
						? 'Cont asociat'
						: 'În așteptarea primei autentificări'}
				</p>
				{#if member.enabled && member.status !== 'active'}<p class="muted">
						Aprobarea este păstrată, dar starea curentă a membrului nu permite accesul.
					</p>{/if}
				<div class="member-actions">
					<a class="secondary" href={resolve(`/units/${member.id}`)}>Fișă și responsabilități</a>
					{#if member.enabled}<button
							class="secondary"
							disabled={busy}
							onclick={() => {
								revokeTarget = member;
								revokeOpen = true;
							}}>Retrage accesul</button
						>{/if}
				</div>
			</article>
		{/each}
	</section>
</section>

<Modal
	bind:open={revokeOpen}
	title={`Retragi accesul pentru ${revokeTarget?.name ?? ''}?`}
	description="Responsabilitățile locale se încheie, iar drepturile acordate în aplicație se dezactivează. Contul și afilierea din Membri Scout rămân păstrate."
>
	<form method="POST" action="?/revoke" use:enhance={submit} class="member-actions">
		<input type="hidden" name="id" value={revokeTarget?.id ?? ''} />
		<button type="button" class="secondary" onclick={() => (revokeOpen = false)}>Anulează</button>
		<button disabled={busy}>Confirmă retragerea accesului</button>
	</form>
</Modal>

<style>
	.access-page {
		display: grid;
		gap: 24px;
		max-width: 960px;
		min-width: 0;
	}
	header,
	.panel,
	.approved {
		display: grid;
		gap: 12px;
		min-width: 0;
	}
	h1,
	h2,
	h3,
	p {
		margin: 0;
		overflow-wrap: anywhere;
	}
	h1 {
		font-size: 1.75rem;
		letter-spacing: -0.02em;
	}
	h2 {
		font-size: 1.125rem;
	}
	h3 {
		font-size: 1rem;
	}
	p {
		line-height: 1.5;
	}
	.muted {
		color: var(--sc-muted);
		font-size: 0.875rem;
	}
	.panel {
		background: var(--sc-surface);
		border: 1px solid var(--sc-border);
		border-radius: 10px;
		padding: 20px;
	}
	.lookup,
	.approval {
		display: grid;
		gap: 8px;
	}
	.lookup-controls {
		display: flex;
		gap: 12px;
	}
	.lookup-controls input {
		flex: 1;
	}
	label {
		font-weight: 600;
		font-size: 0.875rem;
	}
	input,
	select,
	textarea {
		min-width: 0;
		width: 100%;
		padding: 10px 12px;
		border: 1px solid var(--sc-control-border);
		border-radius: 7px;
		background: var(--sc-inset);
		color: var(--sc-ink);
		font: inherit;
	}
	input,
	select {
		min-height: 44px;
	}
	textarea {
		resize: vertical;
	}
	button,
	a.secondary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		padding: 8px 16px;
		border: 1px solid transparent;
		border-radius: 7px;
		background: var(--sc-accent);
		color: var(--sc-on-accent);
		font: inherit;
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.6;
		cursor: wait;
	}
	.secondary {
		background: var(--sc-surface);
		color: var(--sc-ink);
		border-color: var(--sc-border);
	}
	.identity {
		display: grid;
		gap: 4px;
		background: var(--sc-inset);
		border-radius: 7px;
		padding: 16px;
	}
	.approval {
		gap: 12px;
	}
	.approval button {
		justify-self: start;
	}
	.member-heading,
	.member-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.member-heading > div {
		flex: 1;
		min-width: 180px;
	}
	.member-actions {
		justify-content: flex-start;
	}
	.status {
		padding: 4px 8px;
		border-radius: 7px;
		background: var(--sc-inset);
		color: var(--sc-muted);
		font-size: 0.8rem;
		font-weight: 600;
	}
	.status.active {
		background: var(--sc-success-soft);
		color: var(--sc-success);
	}
	button:focus-visible,
	a:focus-visible,
	input:focus-visible,
	textarea:focus-visible,
	select:focus-visible {
		outline: 2px solid var(--sc-focus);
		outline-offset: 2px;
	}
	@media (max-width: 600px) {
		.lookup-controls {
			flex-direction: column;
		}
		.panel {
			padding: 16px;
		}
		.member-actions > *,
		.approval button {
			width: 100%;
		}
	}
</style>
