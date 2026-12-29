<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	const messages: Record<string, string> = {
		done: 'Acțiunea a fost înregistrată.',
		declined: 'Ai refuzat acțiunea.',
		revoked: 'Conexiunea a fost revocată.',
		failed: 'Operația a fost respinsă. Verifică datele în aplicație.',
		uncertain: 'Rezultatul este în verificare. Nu repeta acțiunea.',
		invalid:
			'Solicitarea a expirat, datele s-au schimbat sau accesul a fost retras. Cere o previzualizare nouă.'
	};
	const labels: Record<string, string> = {
		title: 'Titlu',
		name: 'Denumire',
		memberName: 'Membru',
		method: 'Metodă',
		period: 'Perioadă',
		body: 'Mesaj',
		note: 'Motiv',
		reference: 'Referință',
		receivedOn: 'Data încasării',
		status: 'Stare',
		quantity: 'Cantitate',
		action: 'Acțiune',
		role: 'Rol',
		grade: 'Clasă',
		date: 'Data',
		users: 'Utilizatori',
		devices: 'Dispozitive',
		published: 'Publicat',
		destination: 'Destinație',
		value: 'Valoare',
		field: 'Câmp',
		startDate: 'Început',
		endDate: 'Sfârșit',
		location: 'Loc',
		amountBani: 'Sumă',
		totalBani: 'Total',
		paidBani: 'Plătit',
		obligation: 'Obligație',
		receipt: 'Încasare',
		items: 'Articole',
		firstName: 'Prenume',
		lastName: 'Nume',
		revision: 'Versiune',
		type: 'Tip',
		coordinatorName: 'Coordonator',
		state: 'Stare',
		reason: 'Motiv',
		plan: 'Plan'
	};
	const money = new Intl.NumberFormat('ro-RO', { style: 'currency', currency: 'RON' });
	const format = (key: string, value: unknown) =>
		key.endsWith('Bani') && typeof value === 'number'
			? money.format(value / 100)
			: value === true
				? 'Da'
				: value === false
					? 'Nu'
					: value === 'cash'
						? 'Numerar'
						: value === 'bank'
							? 'Transfer bancar'
							: String(value ?? '—');
</script>

<svelte:head><title>Asistenți conectați | Resurse</title></svelte:head>
{#snippet details(values: object)}
	<dl>
		{#each Object.entries(values) as [key, value] (key)}
			<div>
				<dt>{labels[key] ?? key}</dt>
				<dd>
					{#if value && typeof value === 'object'}{@render details(value)}{:else}{format(
							key,
							value
						)}{/if}
				</dd>
			</div>
		{/each}
	</dl>
{/snippet}
<article>
	<a href={resolve('/profile')}>← Profil</a>
	<h1>Asistenți conectați</h1>
	<p>Contul tău · {data.user.displayName}</p>
	{#if form?.status}<section role="status">
			{messages[form.status] ?? messages.invalid}
		</section>{/if}
	{#if data.consent && !form}
		<section>
			<h2>Permiți accesul pentru {data.consent.name}?</h2>
			<p>
				Destinația este <strong>{data.consent.destination}</strong>. Asistentul poate primi date din
				Resurse în limitele drepturilor tale, inclusiv numele membrilor vizibili și solduri.
				Conectează doar aplicații în care ai încredere.
			</p>
			<p>Accesul expiră după 30 de zile. Îl poți revoca aici oricând.</p>
			{#if data.consent.write}<p>
					Cu drept de modificare poate crea direct obiective și activități, înregistra și aloca
					încasări, realoca plăți, verifica ONCR și sincroniza Orgo, în limitele rolului tău.
					Acțiunile se înscriu în jurnal. Stornările se confirmă separat.
				</p>{/if}
			<form method="POST">
				<input type="hidden" name="id" value={data.consent.id} />
				<button name="choice" value="deny">Refuz</button>
				<button name="choice" value="read">Doar citire</button>
				{#if data.consent.write}<button class="primary" name="choice" value="write"
						>Citire și modificare</button
					>{/if}
			</form>
		</section>
	{:else if data.preview && !form}
		<section>
			<h2>{data.preview.description}</h2>
			<p>
				Cerere de la {data.preview.client}. Verifică datele înainte de a confirma. Cererea este
				valabilă 10 minute.
			</p>
			<h3>Schimbarea cerută</h3>
			{@render details(data.preview.args)}
			<h3>Date actuale</h3>
			{@render details(data.preview.summary)}
			<form method="POST">
				<input type="hidden" name="id" value={data.preview.id} />
				<button name="choice" value="decline">Refuz</button>
				<button class="primary" name="choice" value="approve">Confirm acțiunea</button>
			</form>
		</section>
	{:else if (data.connect || data.operation) && !form}<section>{messages.invalid}</section>{/if}
	{#if !data.connect && !data.operation}
		<section>
			<h2>Conectează un asistent</h2>
			<p>Adaugă adresa serverului MCP în asistentul tău și revino aici pentru autorizare.</p>
			<code>{data.url}</code>
		</section>
		<h2>Conexiuni active</h2>
		{#each data.connections as connection (connection.id)}
			<section>
				<h3>{connection.client}</h3>
				<p>
					{connection.scope.includes('resurse.write') ? 'Citire și modificare' : 'Doar citire'} · Expiră
					la {new Date(connection.expires).toLocaleDateString('ro-RO', {
						timeZone: 'Europe/Bucharest'
					})}
				</p>
				<form method="POST">
					<input type="hidden" name="id" value={connection.id} /><button
						name="choice"
						value="revoke">Revocă accesul</button
					>
				</form>
			</section>
		{:else}<p>Nu ai asistenți conectați.</p>{/each}
	{:else}<a href={resolve('/profile/mcp')}>Vezi conexiunile active</a>{/if}
</article>

<style>
	article {
		max-width: 44rem;
		margin-inline: auto;
		line-height: 1.55;
		overflow-wrap: anywhere;
		color: var(--sc-ink);
	}
	section {
		padding: clamp(16px, 4vw, 28px);
		border: 1px solid var(--sc-border-strong);
		background: var(--sc-surface);
		border-radius: 12px;
		margin: 20px 0;
	}
	a {
		color: var(--sc-link);
	}
	h1 {
		font-size: clamp(24px, 4vw, 32px);
		line-height: 1.15;
		margin-bottom: 8px;
	}
	h2 {
		font-size: 21px;
		line-height: 1.3;
	}
	h3 {
		font-size: 16px;
	}
	section :is(h2, h3):first-child {
		margin-top: 0;
	}
	p,
	dt {
		color: var(--sc-muted);
	}
	dl {
		margin: 0;
	}
	dl > div {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
		border-top: 1px solid var(--sc-border-strong);
		padding: 8px 0;
		font-size: 14px;
	}
	dd {
		margin: 0;
		white-space: pre-wrap;
	}
	dd dl > div {
		display: block;
	}
	form {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin-top: 20px;
	}
	button {
		padding: 10px 14px;
		min-height: 44px;
		background: var(--sc-surface);
		border: 1px solid var(--sc-border-strong);
		border-radius: 8px;
		font: inherit;
		font-weight: 600;
		color: inherit;
		cursor: pointer;
	}
	button:hover {
		border-color: var(--sc-link);
	}
	button.primary {
		background: var(--sc-ink);
		color: var(--sc-surface);
	}
</style>
