<script lang="ts">
	import { asset } from '$app/paths';
	import { Search } from '@lucide/svelte';
	import CopyText from './CopyText.svelte';
	import { searchTopics } from './catalog';

	const labels = { read: 'Citire', direct: 'Modificare directă', confirm: 'Cu confirmare' };
	let query = $state('');
	const searching = $derived(!!query.trim());
	const results = $derived(searchTopics(query));
	const count = $derived(results.reduce((sum, topic) => sum + topic.examples.length, 0));
</script>

<h3>Ce poți cere asistentului</h3>
<p>
	Alege o acțiune, copiază exemplul și adaptează-l înainte să îl trimiți. Ghidul include toate
	acțiunile disponibile prin asistenți. Poți folosi doar ce permit rolul tău și accesul acordat
	asistentului.
</p>
<div class="search">
	<Search size={17} aria-hidden="true" />
	<input
		type="search"
		aria-label="Caută în exemple"
		placeholder="Caută, de exemplu, restanțe"
		bind:value={query}
	/>
	<small role="status">{count} {count === 1 ? 'exemplu' : 'exemple'}</small>
</div>
{#if !searching}
	<details class="safety">
		<summary>Când trebuie să confirm o schimbare?</summary>
		<p>
			În funcție de rol, asistentul poate crea direct obiective și activități, înregistra și aloca
			încasări, realoca plăți, verifica ONCR și sincroniza Orgo. Acțiunile se înscriu în jurnal.
			Pentru stornări și alte schimbări cu confirmare primești un link valabil 10 minute.
		</p>
		<ol>
			<li>Deschide linkul în Resurse. Simplul clic nu schimbă nimic.</li>
			<li>
				Compară datele actuale cu cele cerute. Verifică persoana, suma, cantitatea sau destinatarii.
				Dacă ceva nu corespunde, apasă <strong>Refuz</strong>.
			</li>
			<li>
				Apasă <strong>Confirm acțiunea</strong> doar dacă totul e corect. Revino în conversație și cere
				starea cererii.
			</li>
		</ol>
		<figure>
			<a target="_blank" rel="noreferrer" href={asset('/assistants/confirmare.png')}
				><img
					src={asset('/assistants/confirmare.png')}
					alt="Exemplu de confirmare a schimbării cantității din inventar de la cinci la șase corturi."
				/>
				Mărește imaginea</a
			>
			<figcaption>Exemplu de modificare pentru un articol din inventar.</figcaption>
		</figure>
	</details>
{/if}
{#each results as topic (topic.title)}
	<details name={searching ? undefined : 'mcp-topic'} open={searching}>
		<summary>{topic.title} <small>({topic.examples.length})</small></summary>
		{#if topic.note}<p class="note">{topic.note}</p>{/if}
		{#each topic.examples as item (item.prompt)}
			<section>
				<div class="action">
					<h4>{item.action}</h4>
					<span class={item.mode}>{labels[item.mode]}</span>
				</div>
				<CopyText text={item.prompt} label="Copiază exemplul" />
			</section>
		{/each}
	</details>
{:else}
	<p>
		Nu am găsit exemple. Încearcă un singur cuvânt, cum ar fi „camp”, „cotizații” sau „inventar”.
	</p>
{/each}

<style>
	.search,
	.action {
		display: flex;
		align-items: center;
		gap: 8px;
		justify-content: space-between;
	}
	.search {
		position: sticky;
		top: -20px;
		z-index: 1;
		background: var(--sc-surface-raised);
		padding: 10px 0;
		color: var(--sc-muted);
	}
	input {
		min-width: 0;
		flex: 1;
		min-height: 44px;
		background: var(--sc-surface);
		border: 1px solid var(--sc-control-border);
		border-radius: 8px;
		padding: 8px 10px;
		color: var(--sc-ink);
		font: inherit;
	}
	input:focus-visible {
		outline: 2px solid var(--sc-focus);
		outline-offset: 2px;
	}
	small,
	.note {
		color: var(--sc-muted);
		font-weight: 400;
	}
	.action {
		flex-wrap: wrap;
	}
	section {
		padding: 10px 0 6px;
	}
	h4 {
		margin: 0;
		line-height: 1.35;
		font-size: 15px;
		font-weight: 600;
	}
	span {
		border-radius: 5px;
		font-weight: 600;
		padding: 2px 7px;
		font-size: 12px;
	}
	.read {
		background: var(--sc-success-soft);
		color: var(--sc-success);
	}
	.direct {
		background: var(--sc-accent-soft);
		color: var(--sc-link);
	}
	.confirm {
		background: var(--sc-warning-soft);
		color: var(--sc-warning);
	}
	details {
		scroll-margin-top: 70px;
	}
	@media (max-width: 680px) {
		.search {
			top: -14px;
		}
		.search :global(svg) {
			display: none;
		}
		input {
			font-size: 16px;
		}
		.search small {
			font-size: 12px;
		}
	}
	.safety {
		color: var(--sc-ink);
		background: var(--sc-accent-soft);
		padding: 0 14px;
		border-radius: 8px;
		margin: 16px 0 4px;
	}
	figure {
		max-width: 480px;
		margin: 12px auto;
		text-align: center;
	}
	img {
		width: 100%;
		border-radius: 8px;
	}
	figcaption {
		font-size: 13px;
		color: var(--sc-muted);
	}
	ol {
		padding-left: 22px;
	}
	li + li {
		margin-top: 8px;
	}
</style>
