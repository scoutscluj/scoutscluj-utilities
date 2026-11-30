<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import DateInput from '$lib/components/ui/DateInput.svelte';
	import { matchesSearch } from '$lib/components/ui/table-search';

	let { data, form } = $props();
	let search = $state('');
	let memberId = $state('');
	let pending = $state(false);
	const candidates = $derived(
		data.council.candidates.filter((member) => matchesSearch(member.name, search))
	);
	const activeCount = $derived(data.council.mandates.filter((mandate) => mandate.active).length);
	const submit: SubmitFunction = () => {
		pending = true;
		return async ({ update, result }) => {
			try {
				await update();
				if (result.type === 'success') {
					memberId = '';
					search = '';
				}
			} finally {
				pending = false;
			}
		};
	};
	const date = (value: string) =>
		new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeZone: 'Europe/Bucharest' }).format(
			new Date(value)
		);
</script>

<svelte:head><title>Consiliul Centrului Local · Scouts Cluj</title></svelte:head>

<section class="council-page" aria-labelledby="council-title">
	<header>
		<p class="eyebrow">Administrare</p>
		<h1 id="council-title">Consiliul Centrului Local</h1>
		<p>
			Membrii cu mandat activ au acces la toate funcțiile operaționale ale centrului, inclusiv
			finanțe și validarea documentelor adulților.
		</p>
	</header>

	{#if form?.message}<p class="feedback" class:failed={!form.success} role="status">
			{form.message}
		</p>{/if}

	<section class="roster" aria-labelledby="roster-title">
		<div class="section-heading">
			<h2 id="roster-title">Componența consiliului</h2>
			<span>{activeCount} {activeCount === 1 ? 'mandat activ' : 'mandate active'}</span>
		</div>
		{#if data.council.mandates.length === 0}
			<p class="empty">
				Nu există mandate de consiliu. Adaugă primul membru pentru a-i acorda acces.
			</p>
		{:else}
			<ul>
				{#each data.council.mandates as mandate (mandate.id)}
					<li>
						<div class="member">
							<strong>{mandate.name}</strong><span
								>{mandate.expiresAt
									? `Până la ${date(mandate.expiresAt)}`
									: 'Fără termen de expirare'}</span
							>
						</div>
						<span class="status" class:inactive={!mandate.active}
							>{mandate.active ? 'Acces activ' : 'Fără acces · verifică mandatul sau contul'}</span
						>
						{#if data.council.canManage}
							<form method="POST" use:enhance={submit}>
								<input type="hidden" name="action" value="end" />
								<input type="hidden" name="memberId" value={mandate.memberId} />
								<input type="hidden" name="assignmentId" value={mandate.id} />
								<button type="submit" class="secondary" disabled={pending}>Încheie mandatul</button>
							</form>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.council.canManage}
		<section class="add-member" aria-labelledby="add-title">
			<h2 id="add-title">Adaugă un membru în consiliu</h2>
			<p>
				Sunt eligibili adulții activi din structura Cluj cu un cont asociat. Administrarea
				conturilor și rolurilor rămâne la superadministratori.
			</p>
			<form method="POST" use:enhance={submit} aria-busy={pending}>
				<input type="hidden" name="action" value="add" />
				<fieldset disabled={pending}>
					<label
						>Caută după nume<input
							type="search"
							bind:value={search}
							oninput={() => (memberId = '')}
							placeholder="Numele membrului"
						/></label
					>
					<label
						>Membru<select name="memberId" bind:value={memberId} required
							><option value="">Alege un membru</option
							>{#each candidates as candidate (candidate.id)}<option value={candidate.id}
									>{candidate.name}</option
								>{/each}</select
						></label
					>
					<label>Expirarea mandatului (opțional)<DateInput name="expiresAt" /></label>
					<button type="submit" class="primary" disabled={!memberId || pending}
						>{pending ? 'Se salvează…' : 'Adaugă în consiliu'}</button
					>
				</fieldset>
			</form>
			{#if candidates.length === 0}<p class="empty">
					{search
						? 'Niciun membru eligibil nu corespunde căutării.'
						: 'Nu mai există membri eligibili de adăugat. Verifică starea, data nașterii și asocierea contului în fișa membrului.'}
				</p>{/if}
		</section>
	{:else}
		<p class="muted">Doar superadministratorii pot adăuga membri sau încheia mandate.</p>
	{/if}
</section>

<style>
	.council-page {
		display: grid;
		gap: 24px;
		max-width: 1100px;
		min-width: 0;
	}
	h1 {
		margin: 0;
		font-size: 30px;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	h2 {
		margin: 0;
		font-size: 18px;
		font-weight: 600;
	}
	p {
		color: var(--sc-muted);
		font-size: 14px;
		line-height: 1.6;
	}
	header p {
		max-width: 760px;
		margin: 8px 0 0;
	}
	.eyebrow {
		font-size: 12px;
		margin: 0 0 8px;
	}
	.roster,
	.add-member {
		border: 1px solid var(--sc-border);
		border-radius: 10px;
		background: var(--sc-surface);
		overflow: hidden;
	}
	.section-heading {
		padding: 20px;
		display: flex;
		gap: 12px;
		align-items: center;
		justify-content: space-between;
		border-bottom: 1px solid var(--sc-border);
	}
	.section-heading span,
	.member span {
		color: var(--sc-muted);
		font-size: 12px;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		padding: 16px 20px;
		display: flex;
		gap: 20px;
		align-items: center;
		border-bottom: 1px solid var(--sc-border);
		flex-wrap: wrap;
	}
	li:last-child {
		border-bottom: 0;
	}
	.member {
		display: grid;
		gap: 6px;
		flex: 1;
		min-width: 160px;
	}
	strong {
		font-size: 15px;
		font-weight: 600;
	}
	.status {
		font-size: 12px;
		color: var(--sc-ink);
	}
	.inactive,
	.muted {
		color: var(--sc-muted);
	}
	.empty {
		margin: 0;
		padding: 20px;
	}
	.add-member {
		padding: 20px;
	}
	.add-member .empty {
		padding: 16px 0 0;
	}
	fieldset {
		margin: 20px 0 0;
		padding: 0;
		border: 0;
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		align-items: end;
		gap: 16px;
	}
	label {
		display: grid;
		gap: 8px;
		color: var(--sc-muted);
		font-size: 12px;
		min-width: 0;
	}
	input,
	select,
	button {
		min-height: 44px;
		border: 1px solid var(--sc-border-strong);
		border-radius: 7px;
		padding: 8px 12px;
		color: var(--sc-ink);
		background: var(--sc-inset);
		font: inherit;
		box-sizing: border-box;
	}
	input,
	select {
		width: 100%;
		min-width: 0;
		font-size: 14px;
	}
	button {
		font-size: 13px;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.primary {
		justify-self: start;
		font-weight: 600;
		background: var(--sc-ink);
		color: var(--sc-surface);
	}
	.secondary {
		background: var(--sc-surface);
	}
	.feedback {
		border: 1px solid var(--sc-border-strong);
		padding: 12px 16px;
		border-radius: 7px;
		margin: 0;
		color: var(--sc-ink);
	}
	.failed {
		border-style: dashed;
	}
	@media (max-width: 700px) {
		fieldset {
			grid-template-columns: minmax(0, 1fr);
		}
		.section-heading {
			align-items: start;
			flex-direction: column;
		}
		li {
			gap: 12px;
		}
		li form {
			width: 100%;
		}
	}
</style>
