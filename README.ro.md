# MoodleBot

*[English](README.md)*

Întreabă un AI direct din chatul Moodle. Scrie-ți ție un mesaj care începe cu `!`, iar răspunsul apare în aceeași conversație, pe calculator și pe telefon.

**[Descarcă pentru Windows](../../releases/latest/download/MoodleBot-Windows.exe)** · gratuit · fără instalare

![Ecranul principal MoodleBot, cu două întrebări și răspunsurile lor](docs/images/home-ro.png)

> **Citește mai întâi**
> - MoodleBot este neoficial. Nu este afiliat cu Moodle sau cu vreo universitate și nu este aprobat de ele.
> - Respectă regulile școlii sau universității tale despre AI și despre programele automate.
> - **Nu îl folosi în timpul testelor, quizurilor sau examenelor.**
> - Răspunsurile AI pot fi greșite. Verifică tot ce contează.

## Cum îl pornești

Ai nevoie de Windows 10 sau 11, un cont Moodle și cam cinci minute.

1. **Descarcă aplicația** din linkul de mai sus și deschide-o. Apare în circa 10 secunde. Dacă Windows arată un avertisment albastru, vezi [mai jos](#windows-ți-a-protejat-pc-ul).
2. **Autentifică-te în Moodle.** Deschide Moodle în browser, copiază adresa în aplicație, apasă **Autentifică-te în Moodle** și folosește pagina obișnuită a universității. Aplicația nu îți vede niciodată parola.
3. **Alege un AI** și apasă **Obține o cheie**. Vezi [cum obții una gratuită](#obține-o-cheie-ai-gratuită).
4. **Lipește cheia** și apasă **Testează și salvează**.
5. **Apasă „Trimite o întrebare de test”.** Când vezi „Funcționează”, ești gata.

Dacă Moodle spune că nu ai încă o conversație cu tine, deschide Mesaje în Moodle, caută-ți numele și trimite-ți o dată orice mesaj.

### Windows ți-a protejat PC-ul

Windows arată acest mesaj (în engleză „Windows protected your PC”) pentru aplicațiile care nu sunt semnate cu un certificat plătit, iar aceasta nu este. Avertismentul înseamnă că Windows nu cunoaște aplicația. Nu spune nimic despre cât e de sigură.

Dacă ai descărcat-o de pe această pagină, apasă **Mai multe informații** (More info), apoi **Se execută oricum** (Run anyway). Dacă ai primit fișierul din altă parte, șterge-l și descarcă-l de aici.

Ca să fii sigur că fișierul este cel original, deschide PowerShell în dosarul Descărcări, rulează linia de mai jos și compară rezultatul cu `SHA256SUMS.txt` de pe [pagina versiunii](../../releases/latest):

```powershell
Get-FileHash MoodleBot-Windows.exe
```

### Obține o cheie AI gratuită

Cheia este un cod lung cu care aplicația folosește un AI în numele tău. Google Gemini e un început bun, pentru că citește și imagini și PDF-uri:

1. Deschide [Google AI Studio](https://aistudio.google.com/apikey) și autentifică-te cu un cont Google.
2. Creează o cheie API și copiaz-o.
3. Lipește-o în MoodleBot și apasă **Testează și salvează**.

Și Groq are o variantă gratuită, iar OpenRouter are câteva modele gratuite. OpenAI și Anthropic costă bani. Ollama este gratuit și rulează pe calculatorul tău.

![Lista serviciilor AI din setări](docs/images/ai-ro.png)

Nu da nimănui cheia. Cine o are îți poate consuma limita sau banii.

## Ce poți scrie

| Mesaj | Ce se întâmplă |
|---|---|
| `!de ce e cerul albastru` | Răspunde la întrebare |
| `!file un rezumat al capitolului 3` | Scrie răspunsul într-un fișier și pune linkul |
| `!img o pisică în halat de laborator` | Face o imagine, dacă serviciul AI poate |
| `!new` | Uită întrebările de până acum |
| `!model` | Arată modelele sau trece la cel pe care îl numești |
| `!status` | Arată modelul și de cât timp rulează botul |
| `!stop` | Pune botul pe pauză |
| `!help` | Arată această listă |

Dacă mesajul are un link către un fișier de pe același Moodle, botul citește fișierul și îl trimite la AI.

## Lasă-l pornit cu calculatorul oprit (beta)

În mod normal, botul răspunde cât timp calculatorul este pornit și aplicația deschisă. Dacă vrei răspunsuri oricând, poate rula în contul tău gratuit Cloudflare. Este opțional și oprit la început.

**Înainte să alegi asta:** autentificarea Moodle, cheia AI și ultimele întrebări și răspunsuri se păstrează atunci în contul tău Cloudflare. Cine intră în acel cont le-ar putea folosi. Aplicația îți cere întâi acordul.

1. În MoodleBot, deschide Setări → **Găzduire** și alege **Cloudflare**.
2. Apasă **Deschide Cloudflare** și autentifică-te sau fă-ți un cont gratuit.
3. Apasă **Continue to summary**, apoi **Create token**, și copiază codul.
4. Lipește-l în aplicație, apasă **Mută botul pe Cloudflare** și confirmă. Prima dată poate dura până la trei minute.

![Setările de găzduire](docs/images/hosting-ro.png)

De aici schimbi totul din aplicație. Ca să revii, alege **Acest PC** în același loc. Botul se șterge de pe Cloudflare, cu tot ce a păstrat acolo.

Este o variantă beta: se poate opri dacă Cloudflare schimbă ceva. Un AI care rulează pe calculatorul tău, cum e Ollama, nu poate fi folosit așa.

## Datele tale

- Botul citește și scrie doar în conversația ta cu tine.
- Întrebările ajung la Moodle și la serviciul AI ales. Nimic nu te urmărește, iar aplicația nu are un server propriu.
- Autentificarea Moodle, cheile AI și codul Cloudflare sunt criptate pe calculatorul tău. Tot acolo stă și istoricul, necriptat, și îl poți opri.
- În varianta gratuită, Google folosește ce trimiți ca să-și îmbunătățească produsele. Nu trimite nimic privat.
- Fișierele ajung în dosarul „MoodleBot” din fișierele tale private de pe Moodle. Dacă Moodle refuză unul, se salvează în Documente. Un site public de fișiere se folosește doar dacă îl activezi tu.
- Aplicația întreabă GitHub o dată pe zi dacă există o versiune nouă. Poți opri asta.

Mai multe detalii, în engleză, sunt în [SECURITY.md](SECURITY.md).

## Dacă ceva nu merge

| Problemă | Încearcă |
|---|---|
| Botul nu răspunde | Verifică dacă aplicația arată „Îți ascultă conversația” și dacă mesajul începe cu `!`. Trebuie să fie în conversația cu tine. |
| „Autentificarea în Moodle a expirat” | Apasă din nou **Autentifică-te în Moodle**. |
| Ai atins limita gratuită | Așteaptă puțin sau alege alt model ori alt serviciu în Setări → AI. |
| Serviciul AI are o problemă | E supraîncărcat. Încearcă peste un minut sau alege alt model. |
| Fișierele nu pot fi trimise sau citite | Site-ul tău Moodle a oprit accesul mobil. Întrebările merg în continuare. |
| `!img` nu merge | Multe servicii și multe variante gratuite nu pot face imagini. |
| Cloudflare refuză codul | Creează unul nou din linkul din aplicație și copiază-l în întregime. |
| Fereastra a dispărut | Aplicația încă rulează. Apasă pe iconița ei de lângă ceas. |

Tot nu merge? [Raportează problema](../../issues/new/choose). Pagina este publică, așa că **nu publica niciodată chei, coduri sau date de autentificare**.

## Cum îl ștergi

1. În aplicație, deschide Setări → Date personale și apasă **Deconectează-mă și șterge toate datele**. Se șterge și botul găzduit.
2. Click dreapta pe iconița de lângă ceas și alege **Închide de tot**.
3. Șterge `MoodleBot-Windows.exe` și, dacă nu vrei să rămână nicio urmă, dosarul `%APPDATA%\moodlebot`.
4. Ca să anulezi și codurile:
   - **Moodle:** Preferințe → Chei de securitate (`/user/managetoken.php` pe site-ul tău), apoi **Resetare** lângă serviciul mobil. Unele site-uri nu arată pagina. Atunci cere ajutorul echipei Moodle.
   - **Cheia AI:** șterge-o de pe site-ul serviciului AI.
   - **Cloudflare:** deschide [API tokens](https://dash.cloudflare.com/profile/api-tokens) și șterge **MoodleBot**.

Mesajele și fișierele de pe Moodle rămân, la fel și fișierele din Documente.

## Linux și macOS

Încă nu sunt disponibile.

## Pentru programatori

Instrucțiunile sunt în [README-ul în engleză](README.md#for-developers).

[Licența MIT](LICENSE)
