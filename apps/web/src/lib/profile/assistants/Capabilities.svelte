<script lang="ts">
	import { asset } from '$app/paths';
	import CopyText from './CopyText.svelte';
	const topics = [
		{
			title: 'Profil și obiective personale',
			read: 'Cere numele din profil, drepturile conexiunii și obiectivele tale cu termenele lor.',
			direct: 'Poți adăuga un obiectiv personal cu titlu, descriere și termen.',
			example: 'Arată-mi obiectivele din Resurse în ordinea termenelor.'
		},
		{
			title: 'Calendar, sediu și regulamente',
			read: 'Verifică evenimentele dintr-o perioadă, programul sediului și legăturile către statut și regulamente.',
			example:
				'Ce este în calendar în următoarele două săptămâni? Include și rezervările de la sediu.'
		},
		{
			title: 'Activități și echipe',
			read: 'Caută activități și vezi datele, locul, echipa și locurile disponibile.',
			direct:
				'Creează o activitate planificată, doar cu tine în echipă. Înscrierile rămân închise.',
			confirm: 'Editează detaliile, schimbă echipa sau publică înscrierile.',
			example: 'Ce activități avem luna viitoare și unde mai sunt locuri?'
		},
		{
			title: 'Înscrieri, participanți și acorduri',
			read: 'Vezi la ce te poți înscrie, propriile înscrieri, lista de participanți permisă și versiunile acordului parental.',
			confirm:
				'Înscrie-te ca adult în echipă, actualizează participarea sau modifică activitățile și echipamentul din acordul standard.',
			limit: 'Pentru înscrierea unui copil, cere linkul și completează formularul în Resurse.',
			example: 'La ce activități pot participa ca adult în echipă?'
		},
		{
			title: 'Inventar și echipament',
			read: 'Caută articole și verifică detalii, cantități și opțiunile din inventar.',
			confirm: 'Adaugă, modifică sau șterge un articol. Verifică atent denumirea și cantitatea.',
			example: 'Caută corturile din inventar și grupează-le după capacitate.'
		},
		{
			title: 'Meniu și aprovizionare',
			read: 'Caută ingrediente și rețete. Verifică meniul, necesarul și lista de cumpărături.',
			confirm:
				'Creează planul de mese, schimbă numărul de participanți, adaugă mese și rețete sau completează lista de aprovizionare.',
			example: 'Pentru următorul camp, ce ingrediente mai lipsesc de pe lista de cumpărături?'
		},
		{
			title: 'Cotizații și încasări',
			read: 'Află ce ai de plătit. Persoanele responsabile pot consulta și situația membrilor sau a unei unități.',
			confirm:
				'Înregistrează o încasare, repartizează o sumă sau anulează o înregistrare prin stornare.',
			limit: 'Plata cu cardul se face pe pagina de plată.',
			example: 'Care este situația cotizațiilor mele? Arată sumele în lei.'
		},
		{
			title: 'Documente financiare',
			read: 'Consultă situația generală, documentele și istoricul lor.',
			confirm: 'Schimbă starea documentului sau trimite-l către contabilitate.',
			example: 'Ce documente financiare mai așteaptă verificarea?'
		},
		{
			title: 'Membri, grupe și consiliu',
			read: 'Caută membri din aria ta, consultă unitățile și mandatele din consiliu.',
			confirm: 'Actualizează clasa unui membru sau mută-l în altă grupă.',
			example: 'Ce unități sunt în centrul nostru și ce grupe au?'
		},
		{
			title: 'Dosare pentru adulți, admiteri și Orgo',
			read: 'Verifică starea dosarului tău. Cu drepturile necesare, poți consulta situația altor dosare, admiterile și sincronizările Orgo.',
			confirm: 'Înregistrează o decizie de admitere sau reia o sincronizare permisă.',
			limit: 'Încarcă și verifică actele originale în Resurse.',
			example: 'Ce documente mai lipsesc din dosarul meu de adult?'
		},
		{
			title: 'Notificări și jurnal',
			read: 'Verifică notificările tale. Responsabilii pot vedea câți abonați ar primi mesajul și pot consulta jurnalul aplicației sau al unei activități.',
			confirm:
				'Trimite o notificare generală tuturor abonaților. Verifică textul și numărul de destinatari.',
			example: 'Am notificările active? Pe câte dispozitive?'
		}
	];
</script>

<h3>Ce poți cere asistentului</h3>
<p>
	Deschide un subiect și copiază o întrebare. Vezi doar datele permise de rolul tău în Resurse. Dacă
	ai ales „Doar citire”, asistentul nu poate face modificări.
</p>
<details class="safety">
	<summary>Când trebuie să confirm o schimbare?</summary>
	<p>
		Cu acces la modificări, doar crearea unui obiectiv personal și a unei activități planificate se
		pot face direct. Pentru orice altă schimbare, asistentul îți dă un link valabil 10 minute.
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
{#each topics as topic (topic.title)}
	<details name="mcp-topic">
		<summary>{topic.title}</summary>
		<p>{topic.read}</p>
		{#if topic.direct}<p><b>Direct, cu drept de modificare</b> · {topic.direct}</p>{/if}
		{#if topic.confirm}<p><b>Cu confirmare în Resurse</b> · {topic.confirm}</p>{/if}
		{#if topic.limit}<p>{topic.limit}</p>{/if}
		<CopyText text={topic.example} label="Copiază întrebarea" />
	</details>
{/each}

<style>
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
