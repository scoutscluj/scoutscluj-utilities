# Consiliul Centrului Local

Un superadministrator configurează componența în **Admin → Consiliul Centrului Local** (`/admin/council`). Caută persoana după nume, selectează membrul, completează opțional expirarea și apasă **Adaugă în consiliu**. Persoana trebuie să fie adult activ din structura Cluj și să aibă un cont asociat, activ. Dacă lipsește din listă, verifică asocierea contului, data nașterii și starea din fișa membrului.

Mandatul activ acordă acces la funcțiile operaționale pentru întregul centru, inclusiv Cluj și Florești: membri, unități, înscrieri, cotizații, finanțe, activități, bucătărie, inventar, acorduri parentale, documentele adulților (vizualizare, descărcare și validare), jurnal și notificări. Administrarea conturilor și a rolurilor tehnice, precum și modificarea componenței consiliului, rămân la superadministratori. Membrii consiliului pot consulta lista.

**Încheie mandatul** retrage drepturile provenite din acel mandat. Expirarea și suspendarea/retragerea membrului au același efect pentru accesul derivat. Verificarea se repetă la fiecare cerere autentificată; nu este necesară închiderea sesiunii. Drepturile independente ale persoanei sunt păstrate. Modificările mandatelor sunt înregistrate în jurnal.

Pagina folosește responsabilitățile `council` existente. Mandatele existente sunt evaluate după aceleași reguli de valabilitate și proveniență. Rolurile manuale nu sunt modificate și nu este acordat permanent `super_admin`. Decizia comună este în `council-access.ts`; răspunsul pentru utilizatorul autentificat conține `councilMember` și rolurile operaționale efective. Rutele operaționale rezervate anterior superadministratorilor acceptă explicit consiliul, iar administrarea utilizatorilor rămâne restricționată.

Nu este necesară o migrare nouă a bazei de date. Pentru publicare trebuie livrate împreună API-ul și aplicația web.

Verificări relevante: testele API `council-access.spec.ts`, `members.http.spec.ts`, `adult-documents.http.spec.ts`, `users.service.spec.ts`, `roles.guard.spec.ts`; testele browser `playwright.council.config.ts` acoperă adăugarea și încheierea pe desktop/mobil și restricțiile pentru consiliu și utilizatorii obișnuiți.
