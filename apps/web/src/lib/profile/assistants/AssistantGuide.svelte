<script lang="ts">
	import { resolve, asset } from '$app/paths';
	import { ArrowRight, ArrowLeft, ExternalLink, Check, LockKeyhole } from '@lucide/svelte';
	import CopyText from './CopyText.svelte';
	import Capabilities from './Capabilities.svelte';
	let { url }: { url: string } = $props();
	const tabs = ['Conectare', 'Ce poți face', 'Ajutor'];
	const agents = ['ChatGPT', 'Claude', 'Codex', 'Alt asistent'];
	const steps = ['Alege asistentul', 'Adaugă Resurse', 'Acordă acces', 'Testează conexiunea'];
	let agent = $state('ChatGPT');
	let tab = $state(0);
	let step = $state(0);
	let body: HTMLDivElement;
	function go(section: number, index = step) {
		tab = section;
		step = index;
		body.scrollTop = 0;
	}
</script>

<nav aria-label="Secțiunile ghidului">
	{#each tabs as title, i (title)}
		<button type="button" aria-pressed={tab === i} onclick={() => go(i)}>{title}</button>
	{/each}
</nav>
<div class="body" bind:this={body}>
	{#if tab === 0}
		<div class="progress" aria-hidden="true">
			{#each steps as name, i (name)}<span class:filled={i <= step}></span>{/each}
		</div>
		<div class="heading" aria-live="polite" aria-atomic="true">
			<small>Pasul {step + 1} din 4{step > 0 ? ' · ' + agent : ''}</small>
			<h3>{steps[step]}</h3>
		</div>
		{#if step === 0}
			<p>
				Poți folosi Resurse dintr-o conversație cu un asistent. Legătura se numește <strong
					>MCP</strong
				>. O configurezi separat pentru fiecare aplicație, cu propriul cont Orgo.
			</p>
			<div class="agents" role="group" aria-label="Alege asistentul">
				{#each agents as name (name)}
					<button type="button" aria-pressed={agent === name} onclick={() => (agent = name)}
						>{#if agent === name}<Check size={16} />{/if}{name}</button
					>
				{/each}
			</div>
			{#if agent === 'ChatGPT'}
				<h4>Deschide ChatGPT într-o filă nouă</h4>
				<ol>
					<li>
						Intră în contul tău și deschide <a
							href="https://chatgpt.com/plugins"
							target="_blank"
							rel="noreferrer">Plugins în ChatGPT <ExternalLink size={14} /></a
						>.
					</li>
					<li>Apasă <b>+</b> și alege <b>Add custom MCP server</b> (adaugă un server propriu).</li>
					<li>
						Ține formularul deschis. Revino la acest ghid pentru adresa pe care o vei completa.
					</li>
				</ol>
			{:else if agent === 'Claude'}
				<h4>Deschide lista de conexiuni</h4>
				<ol>
					<li>
						Intră în contul tău și deschide <a
							href="https://claude.ai/customize/connectors"
							target="_blank"
							rel="noreferrer">Connectors în Claude <ExternalLink size={14} /></a
						>.
					</li>
					<li>
						Apasă <b>+ Add</b>, apoi <b>Add custom connector</b> (adaugă o conexiune proprie).
					</li>
					<li>
						Dacă organizația ta a adăugat deja Resurse, selectează-l și apasă <b>Connect</b>. Treci
						direct la pasul 3 din ghid.
					</li>
				</ol>
			{:else if agent === 'Codex'}
				<h4>Pregătește calculatorul</h4>
				<ol>
					<li>
						Aceste instrucțiuni sunt pentru <a
							href="https://developers.openai.com/codex/cli/"
							target="_blank"
							rel="noreferrer">Codex CLI <ExternalLink size={14} /></a
						>, varianta care primește comenzi scrise. Dacă nu o ai instalată, cere ajutor sau alege
						ChatGPT ori Claude.
					</li>
					<li>
						Pe Windows deschide Terminal din meniul Start. Pe Mac caută Terminal în Spotlight.
					</li>
					<li>
						Scrie <b>codex --version</b> și apasă Enter. Dacă apare un număr de versiune, continuă.
					</li>
				</ol>
			{:else}
				<h4>Verifică dacă aplicația este acceptată</h4>
				<p>
					Centrul a configurat ChatGPT, Claude și Codex. Pentru alt asistent, întreabă
					administratorul centrului dacă a aprobat aplicația și adresa ei de revenire după
					conectare.
				</p>
				<p>
					În setările asistentului caută <b>Connectors</b>, <b>Integrations</b> sau
					<b>MCP servers</b>. Alege adăugarea unui server la distanță. Continuă doar după
					confirmarea administratorului.
				</p>
			{/if}
			{#if agent === 'ChatGPT' || agent === 'Claude'}<p class="note">
					Lipsește opțiunea? Încearcă versiunea web pe calculator. Într-un cont de echipă,
					administratorul poate fi singurul care poate adăuga conexiuni.
				</p>{/if}
		{:else if step === 1}
			{#if agent === 'Codex'}
				<p>În Terminal, lipește pe rând comenzile de mai jos și apasă Enter după fiecare.</p>
				<h4>Adaugă serverul o singură dată</h4>
				<CopyText text={'codex mcp add scoutscluj --url ' + url} />
				<p>
					Dacă se deschide browserul, continuă cu pasul 3. Dacă serverul este deja adăugat sau vrei
					să te reconectezi, rulează doar comanda următoare.
				</p>
				<CopyText text="codex mcp login scoutscluj --scopes resurse.read,resurse.write" />
				<p>
					Lasă Terminalul deschis până se încheie conectarea. Vei alege drepturile pe pagina
					Resurse.
				</p>
			{:else}
				<p>
					Copiază adresa de mai jos în câmpul <b>MCP server URL</b> din {agent === 'Alt asistent'
						? 'aplicația ta'
						: agent}.
				</p>
				<CopyText text={url} label="Copiază adresa" />
				<div class="columns">
					<div>
						{#if agent === 'ChatGPT'}
							<ol>
								<li>
									Scrie <b>Resurse Scouts Cluj</b> la nume și „Activități și resurse ale centrului local”
									la descriere.
								</li>
								<li>
									La <b>Connection</b> alege adresa publică. La autentificare alege <b>OAuth</b>,
									apoi <b>DCR</b> (înregistrare automată) dacă ți se cere.
								</li>
								<li>
									Citește avertismentul. Dacă ești de acord, bifează confirmarea și apasă <b
										>Create as a plugin</b
									>. Instalează integrarea și apasă <b>Connect</b> dacă apare.
								</li>
							</ol>
						{:else if agent === 'Claude'}
							<ol>
								<li>
									După ce lipești adresa, apasă <b>Continue</b>. Verifică numele conexiunii. Poți
									folosi <b>Resurse Scouts Cluj</b>.
								</li>
								<li>
									La <b>Sign-in method</b> alege <b>OAuth</b>, apoi
									<b>Automatic registration (DCR)</b>. Claude completează automat datele de
									conectare.
								</li>
								<li>Salvează conexiunea. Selectează Resurse din listă și apasă <b>Connect</b>.</li>
							</ol>
						{:else}
							<ol>
								<li>
									Scrie <b>Resurse Scouts Cluj</b> la nume. Alege <b>Streamable HTTP</b> pentru tipul
									legăturii.
								</li>
								<li>
									Selectează <b>OAuth</b> și înregistrare automată (DCR) sau identificatorul public primit
									de la administrator.
								</li>
								<li>
									Salvează și apasă <b>Connect</b>. Dacă aplicația cere o cheie secretă, oprește-te
									și cere ajutor.
								</li>
							</ol>
						{/if}
					</div>
					<figure class="example">
						<div class="mock">
							<strong>Resurse Scouts Cluj</strong><small>MCP server URL</small><span>{url}</span
							><small>Autentificare</small><span>OAuth · DCR <Check size={16} /></span>
						</div>
						<figcaption>Exemplu de completare. Aspectul diferă în funcție de aplicație.</figcaption>
					</figure>
				</div>
			{/if}
		{:else if step === 2}
			<p>
				Se deschide o pagină Resurse. Verifică dacă ești pe <b>{new URL(url).hostname}</b> și intră
				prin Orgo dacă ți se cere. Verifică numele tău, asistentul și destinația. Dacă nu ai inițiat
				tu cererea, apasă <b>Refuz</b>.
			</p>
			<div class="columns">
				<div>
					<h4>Doar citire</h4>
					<p>
						Începe aici dacă vrei să pui întrebări. Asistentul poate vedea date la care ai acces,
						inclusiv nume sau solduri.
					</p>
					<h4>Citire și modificare</h4>
					<p>
						În limitele rolului, asistentul poate crea direct obiective și activități, înregistra
						și aloca încasări, realoca plăți, verifica ONCR și sincroniza Orgo. Acțiunile sunt
						auditate. Stornările se confirmă separat.
					</p>
				</div>
				<figure>
					<a href={asset('/assistants/acces.png')} target="_blank" rel="noreferrer">
						<img
							src={asset('/assistants/acces.png')}
							alt="Exemplu de autorizare în Resurse cu butoanele Refuz, Doar citire și Citire și modificare."
						/>
						Mărește imaginea <ExternalLink size={13} /></a
					>
					<figcaption>
						Exemplu pentru ChatGPT. Pentru Codex, adresa locală poate începe cu 127.0.0.1.
					</figcaption>
				</figure>
			</div>
			<p class="note">
				Apasă pe dreptul dorit. Așteaptă revenirea la asistent sau mesajul de succes din Terminal.
				Conexiunea este valabilă 30 de zile.
			</p>
		{:else}
			<p>
				Deschide o conversație nouă. {#if agent === 'ChatGPT'}Scrie <b>@</b> și selectează Resurse Scouts
					Cluj.{:else if agent === 'Claude'}Verifică dacă Resurse este activ în lista de conectori a
					conversației.{:else if agent === 'Codex'}Pornește o sesiune nouă de Codex pe același
					calculator.{:else}Activează Resurse în lista de instrumente.{/if}
			</p>
			<h4>Încearcă o întrebare simplă</h4>
			<CopyText
				text="Folosește Resurse Scouts Cluj și spune-mi numele din profilul meu și ce drepturi are această conexiune."
				label="Copiază întrebarea"
			/>
			<p>
				Verifică dacă apare numele tău. În Profil, reîncarcă pagina și caută asistentul în panoul de
				conexiuni. Dacă numele este greșit, retrage accesul și reconectează contul corect.
			</p>
			<p class="note">
				<LockKeyhole size={16} /> Păstrează parolele, codurile, actele, datele medicale și datele copiilor
				în afara conversației. Mesajele pot rămâne în istoricul asistentului.
			</p>
		{/if}
	{:else if tab === 1}
		<Capabilities />
	{:else}
		<h3>Ajutor și deconectare</h3>
		<details open>
			<summary>Cum retrag sau schimb accesul?</summary>
			<p>
				În <a href={resolve('/profile/mcp')}>Gestionează accesul</a>, caută asistentul și verifică
				nivelul de acces și expirarea. Apasă <strong>Revocă accesul</strong> pentru conexiunea aleasă.
				Cererile în așteptare se anulează. Datele deja primite pot rămâne în istoricul asistentului.
			</p>
			<p>
				Pentru alte drepturi, conectează-l din nou și alege nivelul dorit. Revocă imediat o
				conexiune pe care nu o recunoști.
			</p>
		</details>
		<details>
			<summary>Ce înseamnă MCP, OAuth și DCR?</summary>
			<p>
				MCP este legătura prin care asistentul poate pune întrebări aplicației Resurse. OAuth îți
				permite să alegi ce acces îi dai, fără să îi spui parola. DCR completează automat
				informațiile despre asistent la prima conectare.
			</p>
		</details>
		<details>
			<summary>Nu apare pagina de conectare</summary>
			<p>
				Verifică adresa copiată și deschide o singură conectare odată. Verifică dacă browserul a
				blocat fereastra. În Codex repetă comanda de autentificare dacă a expirat. Folosește ultima
				fereastră deschisă.
			</p>
		</details>
		<details>
			<summary>Aplicația cere o cheie sau refuză adresa</summary>
			<p>
				Alege OAuth și DCR. Nu introduce parola Orgo sau cheia altei aplicații. Dacă apare
				„invalid_redirect_uri”, cere administratorului să verifice adresa de revenire a
				asistentului. Trimite doar numele aplicației și textul erorii, fără linkul de autentificare.
			</p>
		</details>
		<details>
			<summary>Nu mă pot conecta prin Orgo</summary>
			<p>
				Intră întâi în Resurse cu contul tău de membru. Verifică în Profil legătura cu Orgo. Pentru
				acces ai nevoie de un cont activ, asociat centrului. Dacă datele lipsesc, contactează
				administratorul centrului.
			</p>
		</details>
		<details>
			<summary>Asistentul nu vede datele sau nu poate face o acțiune</summary>
			<p>
				Activează Resurse în conversație, verifică ce drepturi ai în aplicație și dacă ai ales doar
				citire. După 30 de zile trebuie să te reconectezi. Dacă rolul tău s-a schimbat,
				reîmprospătează lista de instrumente și încearcă o conversație nouă.
			</p>
		</details>
		<details>
			<summary>A expirat confirmarea sau lipsește rezultatul</summary>
			<p>
				Cere întâi asistentului să verifice starea cererii. Dacă a expirat, cere o nouă
				previzualizare. Dacă apare „în verificare”, controlează rezultatul în Resurse înainte să
				repeți operația, mai ales pentru bani și mesaje.
			</p>
		</details>
	{/if}
</div>
{#if tab === 0}
	<footer>
		<button type="button" disabled={step === 0} onclick={() => go(0, step - 1)}
			><ArrowLeft size={16} /> Înapoi</button
		>
		<button class="next" type="button" onclick={() => (step < 3 ? go(0, step + 1) : go(1))}
			>{step === 3 ? 'Vezi ce poți face' : 'Continuă'}<ArrowRight size={16} /></button
		>
	</footer>
{/if}

<style>
	nav,
	footer,
	.agents,
	.progress {
		display: flex;
		align-items: center;
	}
	nav {
		gap: 20px;
		border-bottom: 1px solid var(--sc-border);
		padding: 0 24px;
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 44px;
		background: transparent;
		color: var(--sc-muted);
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
		border: none;
	}
	nav button {
		border-bottom: 3px solid transparent;
		padding: 0 3px;
	}
	nav button[aria-pressed='true'] {
		color: var(--sc-link);
		border-color: var(--sc-link);
	}
	.body {
		flex: 1;
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable;
		padding: 20px 24px;
		font-size: 15px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.progress {
		gap: 5px;
		margin-bottom: 14px;
	}
	.progress span {
		height: 4px;
		flex: 1;
		border-radius: 4px;
		background: var(--sc-border);
	}
	.progress .filled {
		background: var(--sc-accent);
	}
	small {
		font-weight: 600;
		color: var(--sc-link);
		font-size: 13px;
	}
	h3,
	.body :global(h3) {
		margin: 0 0 8px;
		line-height: 1.3;
		font-size: 21px;
		letter-spacing: -0.02em;
	}
	h4 {
		font-size: 16px;
		margin: 12px 0 4px;
	}
	.body :global(p) {
		margin: 6px 0 12px;
	}
	.body :global(a) {
		font-weight: 600;
		color: var(--sc-link);
		text-underline-offset: 3px;
	}
	ol {
		padding-left: 22px;
		margin: 8px 0 14px;
	}
	li + li {
		margin-top: 8px;
	}
	li::marker {
		font-weight: 600;
		color: var(--sc-link);
	}
	.agents {
		gap: 8px;
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		margin: 18px 0;
	}
	.agents button,
	footer button {
		border: 1px solid var(--sc-border-strong);
		color: var(--sc-ink);
		border-radius: 8px;
		padding: 8px;
	}
	.agents button[aria-pressed='true'],
	button:not(:disabled):hover {
		background: var(--sc-accent-soft);
		color: var(--sc-link);
		border-color: var(--sc-link);
	}
	.note {
		padding: 10px 14px;
		background: var(--sc-info-soft);
		color: var(--sc-info);
		border-radius: 8px;
		font-size: 14px;
	}
	.columns {
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: center;
		gap: 22px;
	}
	figure {
		margin: 0;
		text-align: center;
		padding: 12px;
		background: var(--sc-inset);
		border-radius: 10px;
	}
	figure a {
		font-size: 13px;
	}
	figure img {
		width: 100%;
		border-radius: 8px;
	}
	figcaption {
		font-size: 13px;
		color: var(--sc-muted);
		margin-top: 6px;
	}
	.mock {
		padding: 16px;
		background: var(--sc-surface);
		border: 1px solid var(--sc-border);
		border-radius: 8px;
		text-align: left;
	}
	.mock span,
	.mock small {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 13px;
	}
	.mock span {
		padding: 6px 8px;
		border: 1px solid var(--sc-border-strong);
		border-radius: 5px;
	}
	.mock small {
		color: var(--sc-muted);
		margin: 10px 0 3px;
	}
	footer {
		border-top: 1px solid var(--sc-border);
		padding: 12px 24px;
		justify-content: space-between;
		gap: 8px;
	}
	footer button {
		padding-inline: 14px;
	}
	footer button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	footer .next {
		background: var(--sc-accent);
		color: var(--sc-on-accent);
		border-color: var(--sc-accent);
	}
	footer .next:hover {
		background: var(--sc-accent-hover);
		color: var(--sc-on-accent);
	}
	.body :global(details) {
		border-bottom: 1px solid var(--sc-border);
	}
	.body :global(summary) {
		font-weight: 600;
		cursor: pointer;
		padding: 14px 0;
	}
	.body :global(summary::marker) {
		color: var(--sc-link);
	}
	@media (max-width: 680px) {
		nav {
			padding: 0 14px;
			justify-content: space-between;
			gap: 6px;
		}
		nav button {
			padding: 0 1px;
			font-size: 13px;
		}
		.body {
			padding: 14px 16px;
			scrollbar-gutter: auto;
		}
		.columns {
			grid-template-columns: minmax(0, 1fr);
			gap: 8px;
		}
		.agents {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		footer {
			padding: 10px 14px;
		}
		footer button {
			padding-inline: 9px;
		}
	}
</style>
