# Acțiuni în Resurse Scouts Cluj prin MCP

## Why

Membrii centrului vor să folosească un asistent pentru sarcini curente, de exemplu „Ce activități avem în mai?”, „Adaugă-mi un obiectiv pentru camp” sau „Pregătește înregistrarea acestei încasări”. Fiecare operație trebuie atribuită persoanei conectate și limitată la drepturile sale actuale.

## What Changes

- Un singur URL propus, `https://resurse.scoutscluj.ro/api/mcp`, pentru clienți MCP prin Streamable HTTP. Fiecare membru se conectează prin fluxul existent Orgo și autorizează separat aplicația client prin OAuth. Poate limita accesul la citire și poate deconecta clientul din profil.
- Instrumente explicite cu descrieri în română pentru fiecare domeniu din [catalog](design.md). Acoperirea se face pe fluxuri de lucru. Nu expunem automat fiecare rută HTTP.
- Acțiuni directe cu risc redus, precum crearea unui obiectiv personal sau a unei activități planificate fără publicare. Pentru operații cu impact asupra altora, bani, publicări, ștergeri sau modificări în Orgo, agentul pregătește acțiunea și titularul o confirmă în Resurse.
- Răspunsuri limitate la datele necesare. Fișierele private, datele medicale, identificatorii sensibili și secretele nu ajung în conversație. Pentru verificări care cer documentul complet, utilizatorul deschide pagina protejată.
- Administrarea rolurilor tehnice, accesului local și componenței consiliului rămâne în interfața actuală. Nu se delegă autentificarea, semnarea, introducerea datelor de card sau configurarea furnizorilor.

## Impact

NestJS, SvelteKit, PostgreSQL, rutele de descoperire OAuth, jurnalul și teste cu date fictive. Migrare aditivă, activare configurabilă, implicit activă pe domeniul de producție. Testele folosesc date sintetice.

## Approval

Utilizatorul a aprobat implementarea cu autentificare individuală și confirmarea acțiunilor sensibile. Ulterior, utilizatorul a autorizat publicarea în producție, activarea OAuth pentru ChatGPT, Claude și Codex și introducerea unei verificări MCP pentru fiecare funcționalitate nouă.
