# Conectarea unui asistent la Resurse

## Flux pentru un membru

1. Membrul adaugă URL-ul MCP în client. La prima conectare se deschide Resurse. Dacă lipsește sesiunea, se folosește autentificarea Orgo existentă.
2. Resurse afișează identitatea locală, aplicația care cere acces, destinația datelor, durata și permisiunile. Membrul poate refuza, permite citirea sau autoriza și modificări. În profil vede conexiunile și poate retrage una fără a le afecta pe celelalte.
3. La „Adaugă-mi obiectivul de a pregăti meniul până vineri”, asistentul verifică data și descrierea necesare, apoi apelează instrumentul de creare. Rezultatul include identificatorul și termenul salvat. Contul rezultă din conexiune.
4. La „Înregistrează 120 lei încasați în numerar”, asistentul cere clarificări dacă lipsesc persoana, obligația sau perioada. Un operator autorizat primește în Resurse un rezumat al sumei, metodei, persoanei și efectului. Doar confirmarea din browser execută operația. Asistentul poate verifica starea operației.

## Catalog de operații propus

Fiecare celulă este limitată de drepturile din modulul respectiv. O liniuță indică lipsa unei operații în acea categorie. „Cu confirmare” presupune o solicitare inițiată de agent, executată la confirmarea titularului. Acțiunile rezervate interfeței în propunere rămân în afara catalogului.

| Domeniu | Consultare | Direct cu drept de scriere | Cu confirmare în Resurse |
| --- | --- | --- | --- |
| Profil și obiective | identitate minimală, drepturi, obiective proprii | creare obiectiv personal | — |
| Calendare și resurse | interval evenimente și sediu, linkuri spre regulamente și statut | — | — |
| Activități | listă, detalii și echipă vizibilă | creare în starea planificată, doar cu inițiatorul | editare, echipă, publicare înscrieri |
| Înscrieri și participare | eligibilitate, înscrieri proprii, locuri și situația participării | — | înscriere, actualizare participare, retragere permisă |
| Acorduri parentale | stare, versiune și istoric publicare | — | actualizare ciornă și publicare |
| Inventar | căutare, detalii și opțiuni | — | adăugare, editare, ștergere articol |
| Bucătărie și aprovizionare | ingrediente, rețete, mese, necesar, achiziții | — | planificare masă, alocare rețetă, actualizare achiziție |
| Membri și unități | căutare în aria autorizată, grupă, responsabilități | — | mutare între grupe, actualizare autorizată a fișei |
| Admitere, documente adulți și Orgo | cereri, starea dosarului și a sincronizării | — | decizie admitere, reluare sincronizare eligibilă |
| Cotizații | situația proprie, solduri permise, perioade | — | încasare manuală, alocare, stornare |
| Finanțe | sumar, stare document, istoric permis | — | schimbare stare, trimitere la contabilitate |
| Notificări | starea proprie și audiența permisă | — | transmitere mesaj cu audiență și text vizibile |
| Administrare și jurnal | conturi și mandate vizibile, evenimente filtrate, fără metadate brute | — | — |

Verificarea documentelor originale, semnarea, plata la procesator și încărcarea fișierelor folosesc legături interne curate către pagina autorizată. Excludem linkuri personale de înscriere, adrese de descărcare semnate și adrese cu token. Pentru o căutare ambiguă întoarcem opțiuni minimale și cerem alegerea explicită înainte de pregătirea operației.

## Integrare

- Folosim SDK-ul MCP pentru TypeScript cu Streamable HTTP la `/api/mcp`. Limităm corpul, frecvența și durata cererilor. Validăm Origin când este prezent. Originea publică este configurată explicit. O cerere neautentificată primește challenge Bearer cu link la metadatele resursei.
- Rutăm explicit metadatele OAuth de la `/.well-known/oauth-protected-resource/api/mcp` și `/.well-known/oauth-authorization-server` pe domeniul public. Caddy direcționează acum doar `/api/*` către NestJS. Păstrăm aceleași rute în configurațiile EC2 și CDK sau folosim rute SvelteKit pentru metadatele publice.
- Folosim un furnizor sau o bibliotecă OAuth întreținută. Clienți înregistrați cu adrese de revenire validate, Authorization Code cu PKCE S256, cod de unică folosință, protecție CSRF, resursă exactă, acces scurt și revocare verificată la fiecare cerere. Expunem `resurse.read` și `resurse.write`. O conexiune nu poate depăși drepturile contului. Tokenurile MCP nu deschid API-ul obișnuit. Cookie-urile aplicației și tokenurile Orgo nu sunt credențiale MCP.
- În NestJS, registrul asociază fiecărui instrument o schemă strictă de intrare și ieșire, permisiuni, tipul efectului și un apel către serviciul de domeniu. Extragem verificările comune cu gardienii de rută acolo unde serviciul singur nu verifică accesul. Nu oferim apeluri HTTP, SQL sau acces la fișiere arbitrare.
- Încărcăm contul curent prin mecanismul existent din UsersService, verificăm eligibilitatea locală, suspendarea și mandatul, apoi verificăm aria de acces pentru fiecare obiect. Nu acceptăm identitatea executantului din argumente. Ascundem uneltele nepermise și repetăm controlul la execuție chiar când un client păstrează o listă veche.
- Limităm rezultatele prin proiecții explicite și paginare după autorizare. Tratăm conținutul introdus de alți utilizatori ca date. Nu includem text liber inutil, date de contact, date de naștere, fotografii, acte, observații medicale, răspunsuri brute Orgo ori detalii bancare. Răspunsurile și paginile de aprobare sunt private, fără cache inclusiv în service worker.

## Execuție și recuperare

Migrări aditive pentru conexiuni și cereri de acțiune, cu referințe la utilizator, client, expirare și stare. Stocăm doar amprente pentru secretele opace, minimizăm și eliminăm datele temporare după utilizare sau expirare. Nu copiem bazele de date de domeniu.

Fiecare scriere are o cheie de idempotență legată de conexiune, instrument și argumentele normalizate. Reutilizarea cheii cu alte date este refuzată. Pentru operațiile sensibile, cererea expiră după 10 minute. Linkul deschide o pagină privată, fără efect la GET. Confirmarea prin POST cere sesiunea titularului, protecție CSRF și reverificarea conexiunii, a drepturilor și a stării vizate. Dacă detaliile s-au schimbat, se cere o nouă previzualizare. Nu există un instrument MCP care să aprobe cereri.

Rezervăm execuția atomic, inclusiv în cazul a două confirmări simultane. Refolosim tranzacțiile și mecanismele de reconciliere ale domeniului. La un rezultat extern incert raportăm „în verificare” și evităm retrimiterea automată. Jurnalul consemnează actorul, clientul, instrumentul, ținta, identificatorul operației, ora și rezultatul, fără argumente sau răspunsuri brute.

## Verificare și lansare

Validăm cu doi utilizatori, două conexiuni și date sintetice. Un lider nu poate opera în altă grupă, un membru nu poate modifica obiectivele altuia, un consilier cu mandat încheiat pierde imediat accesul derivat, iar un cont extern suspendat pierde accesul local. Testăm și respingerea unei cereri directe de instrument ascuns. Verificăm exact ce date primește clientul.

Prima verificare folosește o instanță izolată, servicii externe simulate și un client MCP real. Testăm separat în clienții vizați înainte de a declara compatibilitatea. Dezactivarea oprește autorizările, apelurile și confirmările restante. Revocăm conexiunile la retragerea integrării, păstrând jurnalul și datele de domeniu.

## Acoperirea verificată

Catalogul include 65 de instrumente. Un cont de test cu rolul `super_admin` a primit 64. Instrumentul `dosare_adulti` a apărut numai după acordarea dreptului separat pentru dosare. Catalogul se reconstruiește în funcție de drepturile actuale. Verificarea finală a fiecărei resurse rămâne la serviciile de domeniu.

Testul `apps/api/test/mcp.integration.cjs` verifică toate schemele și restricțiile de citire. Execută pe PostgreSQL fluxuri reprezentative, inclusiv obiective, activități, bucătărie, inventar, încasări și audit. Pentru documente, testează starea și accesul. Înscrierea directă prin agent este limitată la participarea proprie în echipa adultă. Înscrierile beneficiarilor folosesc formularul Resurse. Acordul fix se editează în setările înscrierii. Editorul suspendat de aplicație rămâne indisponibil.

La lansare se verifică separat autentificarea Orgo și adresele de revenire din clienții reali. Testele locale folosesc identități sintetice, SDK-ul MCP și Chromium. Nu au fost expediate notificări sau documente către persoane reale.

## Referințe

- [Autorizare MCP](https://modelcontextprotocol.io/specification/latest/basic/authorization)
- [Transport MCP](https://modelcontextprotocol.io/specification/latest/basic/transports)
- [Autentificarea clienților OpenAI](https://developers.openai.com/apps-sdk/build/auth/)
