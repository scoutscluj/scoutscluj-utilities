# Asistenți conectați la Resurse

## Pentru membri

Deschide **Profil → Asistenți conectați → Instrucțiuni și capacități**. Alege aplicația și apasă **Continuă** pentru a copia adresa sau comenzile. În **Ce poți face** găsești exemple de întrebări, iar în **Ajutor** poți afla cum schimbi sau retragi accesul. În client adaugă un server MCP prin Streamable HTTP, cu OAuth. Pe domeniul centrului, adresa este `https://resurse.scoutscluj.ro/api/mcp`.

1. Conectează-te prin Orgo în fereastra deschisă de asistent. Verifică numele contului, aplicația și adresa de revenire. Refuză dacă nu ai inițiat conectarea.
2. Alege **Doar citire** pentru consultare. **Citire și modificare** permite acțiuni directe auditate în limitele rolului. Acestea includ crearea de obiective și activități, încasările și alocările pentru cotizații și adeziuni, realocarea validată, verificarea ONCR și sincronizarea Orgo. Stornările cer confirmare separată.
3. Pentru o modificare sensibilă, deschide linkul primit, verifică persoana, suma, destinația și efectul și alege **Confirm acțiunea** sau **Refuz**. Linkul expiră în 10 minute. Deschiderea lui nu execută acțiunea.
4. Din profil poți revoca o conexiune, inclusiv cererile ei neexecutate. Datele deja primite de client pot rămâne în istoricul lui. Folosește doar clienți acceptați de centru, cu un cont personal.

### Conectare

- În ChatGPT adaugă un conector MCP cu OAuth și înregistrare automată (DCR). Pentru configurarea manuală folosește ID-ul public `chatgpt`. [Documentația OpenAI](https://developers.openai.com/plugins/build/auth)
- În Claude adaugă un conector personalizat cu OAuth și „Automatic registration (DCR)” sau „Your own OAuth client” cu ID-ul `claude`, fără secret. [Documentația Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- În Codex adaugă serverul din terminal. Dacă l-ai adăugat deja, rulează doar comanda de autentificare. Codex trimite automat parametrul OAuth `resource`.

```sh
codex mcp add scoutscluj --url https://resurse.scoutscluj.ro/api/mcp
codex mcp login scoutscluj --scopes resurse.read,resurse.write
```

Dacă organizația ta gestionează conectorii centralizat, administratorul adaugă serverul o singură dată. Fiecare membru își autorizează propriul cont. Pentru o verificare fără modificări poți cere „Arată-mi profilul meu din Resurse”.

### Exemple

În **Ce poți face**, caută după acțiune sau subiect, inclusiv fără diacritice. Pentru fiecare exemplu vezi dacă asistentul citește date, face o modificare directă sau pregătește o cerere pe care trebuie să o confirmi. Catalogul prezintă toate posibilitățile, iar accesul efectiv depinde de rol și de permisiunile conexiunii.

- „Ce activități avem luna viitoare și ce locuri sunt disponibile?”
- „Adaugă-mi obiectivul Pregătire camp cu descrierea Verifică lista de materiale și termen 12 iulie 2030.”
- „Arată-mi cotizațiile restante din unitatea mea, pentru perioada activă.”
- „Parcurge toate paginile de cotizații din perioada activă a centrului. Separă sumele neachitate de cele plătite parțial și arată soldurile în lei.”
- „Caută corturile din inventar și pregătește actualizarea cantității pentru articolul ales.”
- „Din planul de mese al campului, adaugă necesarul rămas la lista de aprovizionare.”

Cele 76 de instrumente sunt disponibile în funcție de drepturile tale. De exemplu, consultarea dosarelor adulților cere dreptul specific de verificare a dosarelor. Permisiunile din Resurse rămân valabile la fiecare apel. Dacă un nume este ambiguu, alege mai întâi persoana sau activitatea exactă. Nu introduce acte, date medicale, numere de card, parole, tokenuri sau fotografii în conversație. Pentru înscrieri de beneficiari care cer răspunsuri private, deschide formularul din rezultatul instrumentului `inscriere_detalii`. Agentul poate iniția înscrierea proprie ca adult în echipă. Pentru acorduri, poate actualiza activitățile și echipamentul din formatul fix existent. Editorul vechi rămâne suspendat.

### Reverificarea cotizației naționale

Administratorii cu drept de scriere pot corecta direct încasări existente. Ambele operații cer motiv, se auditează și păstrează identificatorul încasării.

- Cu `cotizatie_corectie_extras`, verifică suma și data veche înainte de a reduce viramentul și alocarea cu exact 5 lei. Data din extras poate fi aceeași sau ziua următoare. Creditul ONCR integral și viramentul corectat trebuie să acopere exact baza.
- Cu `cotizatie_imparte_excedent`, confirmă mai întâi relația de familie din documente sau cu titularul și indică motivul. Un nume comun nu dovedește rudenia. Resurse verifică suprapunerea plății cu cardul cu plata ONCR și lipsa unei plăți naționale a destinatarului. Excedentul trebuie să acopere exact baza acestuia. Verifică ambele solduri și suma celor două alocări.

Administratorii pot folosi `cotizatie_diagnostic` pentru a compara alocarea unei plăți cu cardul cu obligația de pe fișa activă. Verifică identitatea și perioada înainte de a cere `cotizatie_realocare`. Resurse mută integral alocarea pe fișa activă și păstrează fișa înlocuită ca istoric inactiv. Nu se creează o încasare suplimentară și nu se transferă conturi sau roluri. Verifică ambele solduri și singura alocare valabilă a încasării.

Pentru o cotizație neachitată integral a unui membru activ, administratorul sau responsabilul financiar cu acces de scriere poate apela `cotizatie_verifica_oncr`. Serviciul citește situația din Orgo și aplică regulile existente de reconciliere locală. Nu trimite bani și nu înregistrează o nouă plată în Orgo. Recitește soldul din `cotizatii` după operațiune. Finalizarea verificării nu garantează stingerea soldului. Rezultatul `unpaid` indică zero achitat și exact suma națională așteptată ca datorie. Pentru `unknown`, verifică motivul și istoricul înaintea oricărei corecții.

Cu `cotizatie_situatie_oncr` poți citi separat perioada națională, sumele în bani și motivul rezultatului. Opțiunea `delegated: true` citește prin accesul Orgo al titularului, pentru comparație. Interogarea nu schimbă solduri și nu trimite plăți. Verifică separat dacă o sumă a fost încasată la centru.

Câmpul `currencySource` indică sursa monedei. Dacă lipsește din toate datele Orgo, `annual_plan` identifică acoperirea celor 12 luni din octombrie până în septembrie la tariful exact al planului ONCR, cu zero datorat. Acest criteriu nu permite trimiterea vreunei plăți. Datele contradictorii rămân neconfirmate.

La acoperirea integrală verificată de responsabilul financiar, încercările de plată a cotizației mai vechi de 48 de ore fără încasare, în starea `pending` sau `unknown`, sunt păstrate pentru verificare. O confirmare târzie a procesatorului va cere reconciliere manuală.

Dacă o plată manuală acoperă deja tariful de bază și soldul este exclusiv diferența de procesare de 5 lei, responsabilul financiar poate folosi `cotizatie_accepta_baza` cu un motiv. Operația directă, auditată, reduce suma datorată la tariful de bază. Nu creează o încasare. Sunt excluse perioadele inactive, plățile recente sau în curs de inițiere, încasările contestate sau rambursate, transferurile naționale și cazurile în verificare.

### Adeziuni și viramente

Administratorii și responsabilii financiari pot verifica în `cotizatii` situația fiecărei obligații, inclusiv suma plătită direct la ONCR (deja inclusă în suma plătită), structura și adeziunea unică, indiferent de perioadă. Absența dovezii adeziunii nu înseamnă automat datorie. La încasări, `admissionBani` arată alocările manuale de adeziune, iar `availableBani` indică soldul manual disponibil după restituiri și ambele tipuri de alocări. Sumele sunt în bani.

Cu drept de scriere, aceiași utilizatori pot folosi `adeziune_incasare` pentru un virament nou cu până la zece adeziuni sau `adeziune_alocare` pentru un virament existent. Selecția folosește ID-ul obligației din perioadă. Verifică data, suma și identitatea. Folosește o referință unică fără date bancare. Pentru tariful istoric cu 5 lei mai mic, indică explicit suma integrală în `expectedBani` și justifică diferența în notă. Alocă separat soldul destinat cotizației. Verifică soldul după executare. Pentru corecții folosește stornarea în Resurse sau `cotizatie_stornare` cu confirmarea titularului pentru alocarea cotizației.

Administratorul poate actualiza registrul local cu `orgo_actualizeaza`, verifica progresul cu `orgo_stare` și relua o sincronizare eligibilă prin `orgo_reincearca`. Acțiunile de scriere se execută direct, iar procesarea poate continua în fundal. Nu sunt disponibile transferuri bancare sau ștergeri definitive prin aceste instrumente.

Jurnalul financiar păstrează identificatorul operațiunii MCP și valorile înainte și după alocare. La reîncercare păstrează cheia cererii și referința inițială a încasării. Cererile vechi în așteptare nu se execută automat.

## Pentru administratori

Publicarea pe EC2 activează implicit MCP doar pentru `https://resurse.scoutscluj.ro`. În celelalte medii integrarea este oprită implicit. Configurarea cere un domeniu comun pentru aplicație și API, o bază migrată și identități Orgo asociate membrilor activi. Verifică `ORGO_LOCAL_CENTER_ID`, `AUTH_SESSION_SECRET`, `WEB_ORIGIN`, `PUBLIC_API_BASE_URL` și originea publică SvelteKit. Un membru extern are nevoie de accesul local acordat în Resurse.

1. Rulează migrările normale ale API-ului. `Migration20261219000100` adaugă tabelele `mcp_grants` și `mcp_operations`.
2. Pe EC2, valorile opționale din secretul aplicației au prioritate. `MCP_ENABLED=false` dezactivează integrarea. `MCP_CLIENTS` înlocuiește lista de clienți aprobați. Scriptul de deploy preia originea din `WEB_ORIGIN` și transmite opțiunea de activare ambelor servicii. În afara EC2, setează `MCP_ENABLED=true` pentru ambele servicii, iar în API setează `MCP_ORIGIN` la originea HTTPS fără cale sau slash final și `MCP_CLIENTS` la lista serializată pe o singură linie.
3. Fiecare client are un ID unic, numele afișat membrului și adresa exactă de revenire din configurarea clientului. Lista folosită de publicarea în producție este cea din `deploy/ec2-deploy.sh`. Identificatorul emitentului (`iss`) trebuie să coincidă cu `MCP_ORIGIN` atât la succes cât și la eroare.

```json
[
  {
    "id": "chatgpt",
    "name": "ChatGPT",
    "redirect": "https://chatgpt.com/connector_platform_oauth_redirect"
  },
  {
    "id": "claude",
    "name": "Claude",
    "redirect": "https://claude.ai/api/mcp/auth_callback"
  },
  {
    "id": "codex",
    "name": "Codex",
    "redirect": "http://127.0.0.1/callback"
  }
]
```

4. Folosește în producție numai adrese verificate ale clienților reali. Serverul acceptă clienți publici cu `token_endpoint_auth_method=none`, Authorization Code cu PKCE S256 și parametrul `resource` egal cu URL-ul MCP. Clientul fie utilizează ID-ul configurat, fie apelează înregistrarea cu un singur URI deja aprobat. Pentru callback local, SDK-ul permite porturi variabile pe aceeași adresă loopback. Clienții care cer secret de client sau exclusiv CIMD necesită integrare suplimentară. Nu publica secretele Orgo în configurarea asistentului.
5. Verifică prin proxy `/.well-known/oauth-protected-resource/api/mcp`, `/.well-known/oauth-authorization-server`, `/api/mcp/oauth/*`, `/api/mcp` și `/profile/mcp`. Proxy-ul trebuie să păstreze antetele de autorizare și să dezactiveze cache-ul pe zonele private. Configurațiile Caddy din EC2 și CDK direcționează metadatele spre API.
6. Verifică într-un mediu de test cu un membru și un administrator înainte de activarea pentru centru. Confirmă că lista de instrumente, refuzul unei operații și revocarea funcționează în clientul ales. Testele automate folosesc SDK-ul oficial TypeScript și Chromium. Compatibilitatea cu fiecare client comercial necesită verificarea configurării lui reale.

### Comportament operațional

- Grantul durează 30 de zile. Tokenul de acces durează o oră. Reînnoirea rotește tokenurile fără a prelungi grantul. Autorizațiile cookie și Orgo nu sunt acceptate drept tokenuri MCP.
- `tools/list` descrie catalogul pentru cont și conexiune. Accesul la resursă se verifică separat, inclusiv în momentul confirmării. Vezi [domeniile și acțiunile](../openspec/changes/add-member-mcp/design.md).
- Fiecare scriere cere `requestKey`, un identificator unic de 8–100 caractere alfanumerice, cratimă sau underscore. La reîncercare, păstrează cheia și argumentele. Nu schimba cheia la o eroare de transport. `operatie_stare` consultă rezultatul pe conexiunea inițială.
- `pending` cere confirmare, `running` înseamnă execuție în curs, `done` indică acceptarea de serviciul de domeniu. Livrările externe pot continua asincron. Pentru `uncertain`, verifică jurnalul și starea din modul înainte de altă operație. `failed`, `declined` și `expired` nu produc o nouă încercare automată.
- Limita este de 90 de cereri MCP pe minut pe conexiune și instanță. Corpul JSON este limitat la 64 KiB. Jurnalul folosește tipul de entitate `MCP`. Argumentele temporare sunt eliminate la confirmare, refuz sau curățarea periodică după expirare.
- Pentru oprire, setează `MCP_ENABLED=false` și repornește ambele servicii. Aceasta oprește accesul și nu șterge date de domeniu. Pentru retragerea definitivă, revocă și granturile înainte de reactivare. Dezactivarea singură nu le invalidează înainte de expirare.

### Test izolat

Pregătește o bază PostgreSQL locală dedicată, numită `mcp_test`, fără date reale. Configurează `MCP_TEST_DATABASE_URL` și `DATABASE_URL` spre aceeași bază pe `127.0.0.1`. Testul adaugă înregistrări sintetice. Pentru a include pagina de confirmare, setează `MCP_TEST_WEB=true` și instalează Chromium pentru Playwright.

```sh
pnpm install --frozen-lockfile
pnpm --filter @scouts-cluj/parental-consent-schema build
pnpm --filter api build
node apps/api/dist/migrate.js
pnpm --filter web build
node apps/api/test/mcp.integration.cjs
```

Testul pornește serviciile pe porturile locale 36547 și 36548, cu sesiuni sintetice și fără autentificare externă. Verifică autorizarea, izolarea, idempotența, confirmările concurente, modificarea datelor după previzualizare, expirarea, încasarea și jurnalul, revocarea și suspendarea.
