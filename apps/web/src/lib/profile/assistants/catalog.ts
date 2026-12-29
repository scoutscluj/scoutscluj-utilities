export type Example = {
	tool: string;
	mode: 'read' | 'direct' | 'confirm';
	action: string;
	prompt: string;
};
type Topic = { title: string; note?: string; examples: Example[] };

const example =
	(mode: Example['mode']) =>
	(tool: string, action: string, prompt: string): Example => ({ tool, mode, action, prompt });
const read = example('read');
const direct = example('direct');
const confirm = example('confirm');

export const topics: Topic[] = [
	{
		title: 'Profil și obiective personale',
		examples: [
			read(
				'profil',
				'Verifică identitatea și drepturile conexiunii',
				'Ce nume apare în profilul meu din Resurse? Ce roluri am și pot face modificări prin această conexiune?'
			),
			read(
				'obiective',
				'Vezi obiectivele și termenele tale',
				'Arată-mi obiectivele din Resurse în ordinea termenelor. Marchează-le pe cele cu termen săptămâna aceasta.'
			),
			direct(
				'obiectiv_nou',
				'Adaugă un obiectiv personal',
				'Adaugă-mi obiectivul „Pregătire camp”, cu descrierea „Verifică lista de materiale” și termen vinerea viitoare.'
			)
		]
	},
	{
		title: 'Calendar, sediu și regulamente',
		examples: [
			read(
				'calendar',
				'Consultă calendarul de evenimente',
				'Ce evenimente sunt în calendar în următoarele două săptămâni? Grupează-le pe zile și arată locul și ora.'
			),
			read(
				'calendar',
				'Verifică rezervările de la sediu',
				'Ce rezervări sunt la sediu sâmbăta viitoare între orele 10 și 16, ora României?'
			),
			read(
				'documente_referinta',
				'Găsește statutul și regulamentele',
				'Dă-mi linkurile din Resurse către statut, regulamente și regulile de folosire a sediului.'
			)
		]
	},
	{
		title: 'Activități și echipe',
		examples: [
			read(
				'activitati',
				'Caută activități',
				'Ce activități avem luna viitoare? Arată-mi denumirea, perioada și locul fiecăreia.'
			),
			read(
				'activitate',
				'Vezi detaliile și echipa unei activități',
				'Caută „Camp de vară”. Dacă găsești mai multe activități, lasă-mă să aleg. Arată-mi apoi detaliile și echipa.'
			),
			read(
				'echipa_optiuni',
				'Caută persoane eligibile pentru echipă',
				'Întreabă-mă ce nume caut, apoi arată-mi ce persoane cu acel nume pot adăuga în echipa activității.'
			),
			direct(
				'activitate_noua',
				'Creează o activitate planificată',
				'Creează o drumeție planificată numită „Pe urmele pădurii”, sâmbăta viitoare, în Făget. Păstrează înscrierile închise.'
			),
			confirm(
				'activitate_modifica',
				'Schimbă detaliile activității',
				'Pregătește schimbarea locului drumeției „Pe urmele pădurii” în „Pădurea Hoia”. Păstrează restul datelor.'
			),
			confirm(
				'activitate_modifica',
				'Actualizează echipa',
				'Arată-mi echipa actuală a campului și întreabă-mă pe cine vreau să adaug ca administrator. Păstrează toți administratorii existenți.'
			)
		]
	},
	{
		title: 'Înscrieri și participanți',
		note: 'Pentru înscrierea unui copil, cere linkul și completează datele personale numai în formularul din Resurse.',
		examples: [
			read(
				'inscrieri_eligibile',
				'Găsește activitățile la care te poți înscrie',
				'Pentru ce activități pot vedea înscrierile deschise acum?'
			),
			read(
				'inscriere_detalii',
				'Verifică locurile și obține formularul',
				'Când se închid înscrierile la campul de vară? Câte locuri mai sunt? Dă-mi linkul către formular.'
			),
			read(
				'inscrieri_proprii',
				'Verifică propriile înscrieri',
				'Arată-mi înscrierile mele la campul de vară și starea fiecăreia.'
			),
			read(
				'participanti',
				'Consultă participanții și starea acordurilor',
				'Pentru campul de vară, numără înscrierile după stare și arată câte au acordul înregistrat. Verifică toate paginile.'
			),
			confirm(
				'inscriere_echipa',
				'Înscrie-te ca adult în echipă',
				'Pregătește înscrierea mea ca adult în echipa campului de vară și dă-mi linkul de confirmare.'
			),
			confirm(
				'participare_modifica',
				'Acceptă, respinge sau retrage o înscriere',
				'Arată-mi înscrierile în așteptare la camp. Lasă-mă să aleg una, apoi pregătește acceptarea ei.'
			),
			confirm(
				'inscrieri_publicare',
				'Deschide sau închide înscrierile',
				'Verifică dacă înscrierile pentru camp sunt deschise. Dacă da, pregătește închiderea lor.'
			)
		]
	},
	{
		title: 'Acorduri parentale',
		note: 'Semnarea se face în Resurse. Schimbările la acordul standard se publică odată cu salvarea dacă înscrierile sunt deja publice.',
		examples: [
			read(
				'acord_curent',
				'Verifică dacă acordul este publicat',
				'Ce versiune a acordului parental pentru campul de vară este publicată acum?'
			),
			read(
				'acord_istoric',
				'Consultă versiunile anterioare',
				'Arată-mi istoricul versiunilor acordului pentru campul de vară, începând cu cea mai recentă.'
			),
			confirm(
				'acord_modifica',
				'Actualizează echipamentul sau activitățile din acord',
				'Pregătește înlocuirea observațiilor despre echipament cu „Etichetați obiectele personale”. Spune-mi dacă schimbarea se va publica imediat.'
			)
		]
	},
	{
		title: 'Inventar și echipament',
		examples: [
			read(
				'inventar',
				'Caută articole și cantități',
				'Caută corturile din inventar și arată-mi cantitatea și starea fiecărui model.'
			),
			read(
				'inventar_articol',
				'Vezi detaliile unui articol',
				'Lasă-mă să aleg un cort din inventar, apoi spune-mi în ce stare este și unde se află.'
			),
			read(
				'inventar_optiuni',
				'Verifică opțiunile de inventariere',
				'Ce categorii, locații și stări pot alege când înregistrez echipament?'
			),
			confirm(
				'inventar_adauga',
				'Adaugă un articol',
				'Verifică dacă avem „Lanternă de cort”. Dacă lipsește, pregătește adăugarea a 4 bucăți.'
			),
			confirm(
				'inventar_modifica',
				'Modifică un articol',
				'Pentru articolul „Cort de 3 persoane”, arată-mi cantitatea actuală și pregătește schimbarea ei la 6 bucăți.'
			),
			confirm(
				'inventar_sterge',
				'Șterge articolul și imaginea asociată',
				'Arată-mi articolele cu numele „Lanternă de test”. Lasă-mă să aleg exact unul înainte să pregătești ștergerea lui și a imaginii.'
			)
		]
	},
	{
		title: 'Meniu și aprovizionare',
		examples: [
			read(
				'ingrediente',
				'Consultă ingredientele',
				'Arată-mi ingredientele disponibile pentru campul de vară și unitățile lor de măsură.'
			),
			read(
				'retete',
				'Caută rețete și porții',
				'Ce rețete de supă avem pentru campul de vară și pentru câte porții este fiecare?'
			),
			read(
				'meniu',
				'Vezi mesele și necesarul de ingrediente',
				'Arată-mi meniul pe zile pentru campul de vară și ce cantități de ingrediente mai lipsesc.'
			),
			read(
				'aprovizionare',
				'Verifică listele de cumpărături',
				'Ce cumpărături sunt planificate pentru campul de vară și ce cantități avem pe fiecare listă?'
			),
			confirm(
				'bucatarie_plan',
				'Creează sau actualizează planul de mese',
				'Pregătește planul de mese pentru 32 de participanți la campul de vară. Dacă există deja un plan, arată-mi câți participanți are.'
			),
			confirm(
				'masa_noua',
				'Adaugă o masă',
				'În prima zi din planul campului, pregătește o cină numită „Seara la cort”.'
			),
			confirm(
				'masa_reteta',
				'Atașează o rețetă unei mese',
				'Pregătește adăugarea rețetei de supă de roșii la prânzul din a doua zi de camp.'
			),
			confirm(
				'aprovizionare_noua',
				'Creează o listă de cumpărături',
				'Pregătește o listă nouă de cumpărături pentru campul de vară, cu numele „Piață, ziua 1”.'
			),
			confirm(
				'aprovizionare_completeaza',
				'Completează lista cu necesarul rămas',
				'Pentru campul de vară, arată-mi ce mai lipsește și pregătește adăugarea acelor cantități pe lista „Piață, ziua 1”.'
			)
		]
	},
	{
		title: 'Cotizații, adeziuni și încasări',
		note: 'Poți consulta propriile sume. Responsabilii văd membrii din aria lor, iar administratorii și responsabilii financiari pot verifica întregul centru. Plata cu cardul se face pe pagina de plată.',
		examples: [
			read(
				'cotizatii_proprii',
				'Verifică propriile cotizații',
				'Care este situația cotizațiilor mele? Arată-mi pentru fiecare perioadă suma datorată, suma plătită și restul de plată în lei.'
			),
			read(
				'cotizatii',
				'Listează restanțele din tot centrul',
				'Listează cotizațiile neplătite și cele achitate parțial în perioada activă a centrului. Separă membrii care nu au plătit deloc de cei care au plătit parțial. Parcurge toate paginile și arată suma rămasă în lei pentru fiecare membru și totalul fiecărui grup.'
			),
			read(
				'cotizatii_unitate',
				'Găsește restanțele unei unități sau grupe',
				'Lasă-mă să aleg unitatea și, dacă vreau, grupa. Pentru perioada activă, arată-mi toți membrii cu cotizații neachitate integral, de la suma cea mai mare la cea mai mică, în lei.'
			),
			read(
				'membru_cotizatii',
				'Verifică situația unui membru',
				'Ajută-mă să aleg un membru din unitatea mea și arată-mi ce a plătit și cât mai are de achitat pentru fiecare perioadă vizibilă.'
			),
			read(
				'cotizatii',
				'Verifică perioadele de cotizație',
				'Arată-mi perioadele de cotizație cu datele de început și sfârșit. Care este activă?'
			),
			read(
				'cotizatii',
				'Compară sumele datorate cu cele achitate',
				'Lasă-mă să aleg o perioadă. Calculează în lei cât se datorează în total, cât s-a achitat și cât a rămas de plată. Include toate paginile.'
			),
			read(
				'cotizatii',
				'Consultă încasările',
				'Pentru perioada activă, listează încasările cu data, metoda și suma în lei. Calculează separat totalul în numerar și prin bancă.'
			),
			read(
				'cotizatii',
				'Urmărește repartizarea unei încasări',
				'Ajută-mă să identific o încasare după dată și sumă. Arată-mi cum a fost repartizată între cotizații și ce alocări au fost stornate.'
			),
			read(
				'cotizatii',
				'Verifică adeziunile și plățile directe la ONCR',
				'Compară încasările cu adeziunile și cotizațiile membrilor din Cluj și Florești. Separă sumele plătite direct la ONCR și arată soldul disponibil pentru fiecare virament.'
			),
			read(
				'cotizatie_diagnostic',
				'Compară două fișe Orgo',
				'Verifică dacă o plată cu cardul de pe fișa inactivă poate fi realocată pe fișa activă. Arată-mi datele plății și eventualele blocaje.'
			),
			direct(
				'cotizatie_realocare',
				'Realocă plata pe fișa activă',
				'Realocă integral încasarea existentă pe fișa activă și păstrează fișa veche ca istoric inactiv. Apoi verifică ambele solduri.'
			),
			read(
				'cotizatie_situatie_oncr',
				'Consultă perioada și sumele din Orgo',
				'Verifică perioada națională, suma achitată și suma datorată la ONCR, fără să modifici soldul local.'
			),
			direct(
				'cotizatie_corectie_extras',
				'Corectează viramentul după extras',
				'Verifică suma și data din extras. Corectează încasarea existentă dacă s-au înregistrat 5 lei în plus și verifică soldul după ajustare.'
			),
			direct(
				'cotizatie_imparte_excedent',
				'Împarte o plată în familie',
				'După ce confirm relația de familie, alocă excedentul verificat la ONCR din încasarea existentă celuilalt membru indicat. Verifică ambele solduri și totalul încasării.'
			),
			direct(
				'cotizatie_accepta_baza',
				'Acceptă tariful de bază achitat',
				'Pentru membrul ales, dacă tariful de bază este acoperit și rămân exact 5 lei de procesare, ajustează cotizația cu motivul indicat și verifică soldul.'
			),
			direct(
				'cotizatie_verifica_oncr',
				'Reverifică plata națională în Orgo',
				'Pentru membrul ales, verifică ce încasări sunt deja alocate cotizației. Dacă mai are de plată, reverifică plata la ONCR. Apoi recitește soldul și semnalează orice suprapunere.'
			),
			direct(
				'adeziune_incasare',
				'Înregistrează un virament nou pentru adeziuni',
				'Verifică dacă viramentul de 200 lei pentru două adeziuni a fost deja înregistrat. Identifică membrii, verifică tariful și înregistrează o singură încasare cu două alocări de 100 lei dacă documentele le justifică.'
			),
			direct(
				'adeziune_alocare',
				'Alocă bani dintr-un virament existent pentru adeziune',
				'Verifică soldul viramentului și adeziunea membrului ales. Alocă suma disponibilă pentru adeziune fără să dublezi încasarea.'
			),
			direct(
				'cotizatie_incasare',
				'Înregistrează o încasare în numerar sau prin bancă',
				'Ajută-mă să aleg cotizația pentru care am primit azi 120 lei în numerar. Cere-mi referința unică și o explicație, verifică soldul și înregistrează încasarea.'
			),
			direct(
				'cotizatie_alocare',
				'Repartizează o sumă deja încasată',
				'Arată-mi încasările cu sume disponibile. Lasă-mă să aleg încasarea și cotizația, apoi alocă 50 lei pentru plata parțială.'
			),
			confirm(
				'cotizatie_stornare',
				'Stornează o alocare greșită',
				'Ajută-mă să identific alocarea greșită. Verifică dacă a fost deja stornată, cere-mi motivul și pregătește stornarea doar pentru acea alocare.'
			)
		]
	},
	{
		title: 'Documente financiare',
		examples: [
			read(
				'finante_sumar',
				'Vezi situația generală a documentelor',
				'Fă-mi un rezumat al situației documentelor financiare din Resurse.'
			),
			read(
				'documente_financiare',
				'Consultă documentele și starea lor',
				'Ce documente financiare ale campului de vară mai așteaptă verificarea?'
			),
			read(
				'document_istoric',
				'Urmărește schimbările unui document',
				'Lasă-mă să aleg un document financiar, apoi arată-mi cum i s-a schimbat starea și când.'
			),
			confirm(
				'document_stare',
				'Schimbă starea documentului',
				'Pregătește trecerea documentului pe care îl aleg în starea „În verificare”.'
			),
			confirm(
				'document_trimite',
				'Trimite un document la contabilitate',
				'Arată-mi documentele pregătite pentru trimitere. Lasă-mă să aleg unul și pregătește trimiterea lui către contabilitate.'
			)
		]
	},
	{
		title: 'Membri, grupe și consiliu',
		examples: [
			read(
				'unitati',
				'Consultă structura centrului',
				'Ce unități și grupe pot vedea? Așază grupele sub unitatea de care aparțin.'
			),
			read(
				'membri',
				'Găsește membri și responsabilitățile lor',
				'Întreabă-mă ce grupă aleg și arată-mi membrii vizibili din ea și responsabilitățile lor.'
			),
			read(
				'consiliu',
				'Verifică mandatele din consiliu',
				'Cine are mandat activ în consiliul local și când expiră fiecare mandat?'
			),
			confirm(
				'membru_clasa',
				'Actualizează clasa școlară',
				'Lasă-mă să aleg membrul din grupă. Arată-mi clasa actuală și întreabă-mă ce clasă să trecem înainte de a pregăti modificarea.'
			),
			confirm(
				'membru_grupa',
				'Mută un membru între grupe',
				'Arată-mi grupele disponibile în aceeași structură. Lasă-mă să aleg membrul și destinația, apoi pregătește mutarea.'
			)
		]
	},
	{
		title: 'Dosare pentru adulți, admiteri și Orgo',
		note: 'Aici poți verifica starea dosarelor. Deschide Resurse pentru fișiere și acte originale. Aprobarea unei admiteri poate transmite date către Orgo.',
		examples: [
			read(
				'dosar_propriu',
				'Verifică dosarul tău de adult',
				'Este complet dosarul meu de adult pentru anul cercetășesc curent? Dă-mi linkul unde pot verifica actele.'
			),
			read(
				'dosare_adulti',
				'Consultă starea dosarelor adulților',
				'Câte dosare de adult sunt incomplete? Verifică toate paginile și arată-mi doar numărul.'
			),
			read(
				'admiteri',
				'Verifică cererile de admitere',
				'Câte cereri de admitere pot vedea? Grupează-le după unitate și starea cererii.'
			),
			confirm(
				'admitere_decizie',
				'Pregătește o decizie de admitere',
				'Arată-mi cererile în așteptare. După ce aleg o cerere și îți comunic decizia mea, pregătește-o pentru confirmare.'
			),
			read(
				'orgo_sincronizari',
				'Verifică sincronizările cu Orgo',
				'Ce sincronizări Orgo sunt în așteptare? Grupează-le după tip și stare.'
			),
			read(
				'orgo_stare',
				'Verifică ultima actualizare a registrului',
				'Când s-a actualizat ultima dată cu succes registrul local din Orgo?'
			),
			direct(
				'orgo_actualizeaza',
				'Actualizează registrul local din Orgo',
				'Pornește actualizarea din Orgo și verifică separat starea sincronizării.'
			),
			direct(
				'orgo_reincearca',
				'Reia o sincronizare permisă',
				'Arată-mi sincronizările Orgo care pot fi reluate și reia sincronizarea doar pentru cea aleasă de mine.'
			)
		]
	},
	{
		title: 'Notificări și jurnal',
		examples: [
			read(
				'notificari',
				'Verifică notificările tale',
				'Am notificările configurate? Câte dispozitive active am?'
			),
			read(
				'audienta',
				'Estimează câți abonați vor primi mesajul',
				'Câți utilizatori și câte dispozitive sunt abonate la notificările generale?'
			),
			confirm(
				'notificare_generala',
				'Trimite o notificare tuturor abonaților',
				'Pregătește pentru toți abonații notificarea cu titlul „Calendar actualizat” și mesajul „Verificați programul lunii în Resurse.” Arată-mi audiența înainte de confirmare.'
			),
			read(
				'jurnal_activitate',
				'Consultă istoricul unei activități',
				'Care sunt ultimele schimbări din jurnalul campului de vară? Arată-mi acțiunea și data.'
			),
			read(
				'jurnal',
				'Verifică jurnalul aplicației',
				'Arată-mi cele mai recente 10 acțiuni din jurnalul centrului și ce tipuri de date au fost afectate.'
			),
			read(
				'utilizatori',
				'Consultă conturile locale',
				'Arată-mi numele conturilor locale din Resurse, în ordine alfabetică.'
			),
			read(
				'operatie_stare',
				'Verifică rezultatul unei cereri',
				'Ce stare are ultima cerere pe care am făcut-o prin această conexiune? Verifică rezultatul fără să repeți acțiunea.'
			)
		]
	}
];

function normalize(text: string) {
	return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export function searchTopics(query: string) {
	const words = normalize(query).trim().split(/\s+/);
	if (!words[0]) return topics;
	return topics
		.map((topic) => ({
			...topic,
			examples: topic.examples.filter((item) => {
				const text = normalize([topic.title, item.action, item.prompt].join(' '));
				return words.every((word) => text.includes(word));
			})
		}))
		.filter((topic) => topic.examples.length > 0);
}
