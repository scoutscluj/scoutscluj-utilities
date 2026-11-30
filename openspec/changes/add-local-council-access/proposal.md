# Consiliul Centrului Local și accesul în aplicație

## Cerința

Utilizatorul dorește să configureze componența Consiliului Centrului Local într-un loc vizibil și ca membrii consiliului să aibă acces la toate elementele aplicației. Cazul concret este vizualizarea și validarea documentelor adulților de către Daniela Ungur.

## Situația actuală

- Responsabilitatea `council` există în fișa membrului și generează rolul efectiv `admin`.
- Documentele adulților cer separat `centralMemberAdmin` și un rol manual de administrator; mandatul de consiliu nu îndeplinește această condiție.
- Finanțele, jurnalul, acordurile parentale și alte module folosesc verificări distincte. Rolul `admin` nu asigură acces complet.
- Interfața nu oferă o pagină dedicată componenței consiliului.

## Comportamentul propus

1. Adăugăm **Admin → Consiliul Centrului Local**, cu lista mandatelor curente, căutarea membrilor eligibili, adăugare, încheiere și expirare opțională. Folosim mandatele `council` existente, fără o a doua listă de persoane.
2. Un mandat valid conferă acces complet la funcțiile operaționale ale centrului: membri și unități din Cluj și Florești, înscrieri, documente adulți și validarea lor, cotizații, finanțe, activități, înscrieri la activități, bucătărie, inventar, acorduri parentale și jurnal. Sunt incluse paginile, API-urile și operațiile de administrare corespunzătoare.
3. Drepturile provin din mandatul activ și identitatea verificată. Încheierea, expirarea, suspendarea sau retragerea elimină accesul derivat la următoarea cerere, inclusiv într-o sesiune deja deschisă. Drepturile independente rămân valabile.
4. Modificările componenței intră în jurnal cu autor, persoana vizată și mandat. Nu promovăm permanent conturile la `super_admin` și nu rescriem rolurile manuale.
5. Mandatele existente eligibile primesc același acces, fără reintroducerea persoanelor.

## Decizie confirmată

Utilizatorul a aprobat propunerea: doar superadministratorii modifică componența consiliului. Consiliul are acces complet la funcțiile operaționale; administrarea conturilor și rolurilor tehnice rămâne la superadministratori.

## Validare

Teste API pentru accesul la fiecare familie de module, respingerea utilizatorilor obișnuiți, mandat expirat/încheiat, cont suspendat și păstrarea drepturilor independente. Teste de integrare pentru documente adulți și finanțe; verificare browser a paginii consiliului și navigației; typecheck, build și lint pentru fișierele modificate.

## Aprobare

Aprobată de utilizator la 30 noiembrie 2026.
