# Projektplan – Fa. Gretzinger Hörgeräte

## Status
App läuft produktiv auf Vercel (`fa-gretzinger.vercel.app`), Daten in Supabase (`gzurjjuhfjbcafmfdaog`).

## Erledigt (2026-08-11) — E-Mail Stufe 1 + Kontaktliste
- Classic/Modern-Switcher entfernt → nur noch moderne Ansicht
- **Testumgebung-Switch** (Localhost-Banner): Rechnungen werden nicht gespeichert / zählen nicht zum Umsatz; E-Mail-Versand bleibt aktiv
- Admin-Reiter **E-Mails**: Templates (KV / Rechnung / beides), Rich-Text, Platzhalter, Gesendet-Log; Eingang als Stufe-2-Platzhalter
- Mail-Icon + Spalte „KV versendet“ / „Rechnung versendet“ (grün/orange)
- Send-Modal: Empfänger + Template editierbar vor Versand; Mitarbeiter dürfen KV senden, Rechnungen nur Admin (wie bisher)
- Resend: From `info@oag-media.top` (verifiziert), Reply-To `info@oag-media.top`; später Domain-Tausch auf `fa-gretzinger.de` nur in Env / `emailConfig.js`
- Local: `npm run email:dev` (Port 3002) liest `.env.local`; Production: Vercel `/api/send-email` + Env `RESEND_API_KEY`
- **Kontaktliste**: Sync aus `exportierte-kontakte` (165 VCF) → Supabase `imported_contacts`; Tabs Akustiker / Kontaktliste / Übereinstimmung; Merge nur manuell (grüner Haken) → `customers.email`
- DB: `customers.email`, `repair_orders.kv_email_*`, `invoices.email_*`, `email_templates`, `email_logs`, `imported_contacts`

## Erledigt (2026-08-12) — E-Mail Stufe 2 (Postfach)
- **Postfach** (nur Admin): Eingang + Gesendet, Outlook-Layout, ungelesen-Badge, Antworten / Allen antworten, freie E-Mails
- Compose: Cc/Bcc, Empfänger-Pills, Drag & Drop zwischen An/Cc/Bcc, Signatur standardmäßig an
- Vorlagen-Typ **Standard / frei** für Mails ohne KV/Rechnung
- DB `email_logs`: zusätzlich `cc_address`, `bcc_address`
- Reply-To auf `info@oag-media.top` (Antworten landen im Resend-Inbound-Postfach)
- Resend Inbound: Webhook `/api/resend-inbound`, manueller Sync `/api/sync-inbound`
- DB `email_logs`: `read_at`, `in_reply_to_id`, `message_id`, `body_text`, `resend_received_id`
- Zentrale Konfiguration: `src/emailConfig.js` — später nur Domain/Env tauschen
- Vercel-Env: `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_REPLY_TO=info@oag-media.top`, Webhook auf `email.received`

## Erledigt (2026-08-20) — Zwei Postfächer fa-gretzinger.de
- Domain: `kv@fa-gretzinger.de` (KV) + `info@fa-gretzinger.de` (allgemein/Rechnungen)
- Admin: zwei Menüpunkte mit Ungelesen-Badge; Mitarbeiter: nur KV-Postfach
- Absender/Reply-To je Postfach; Antworten ohne Auto-Cc ans andere Postfach
- Akustiker: Filial-E-Mail + Rechnungs-E-Mail (+ Button „= Filiale“)
- Testmodus entfernt
- Hybrid-Anleitung: `knowledge/email-hybrid-setup.md` (Hostinger IMAP + Resend Versand + Forward)
- AppNotice statt Browser-alert (E-Mail-Flows); KV speichert Filial-E-Mail wie Rechnung
- Postfach: Anhänge-Vorschau (Download/Öffnen), Löschen/Archivieren + Ordner, verschiebbare Spalten
- DB: `email_logs.attachments`, `deleted_at`, `archived_at`; Storage-Bucket `email-attachments`

## Erledigt (2026-11-01) — Postfach Spam
- Ordner **Spam** unter Gelöscht; „Als Spam“ + „Absender blockieren“ (kv@ / info@)
- DB: `email_logs.spam_at`, Tabelle `email_blocked_senders`; blockierte Absender landen beim Import automatisch im Spam

## Erledigt (2026-11-18) — Anhänge / IDO-PDF / Seriennr.
- Inbound-Anhänge: IMAP+Resend → Storage `email-attachments`; Sync-Backfill + `/api/ensure-inbound-attachments`
- KV-PDF: Arbeitszeit aus `ido_hdo` (IDO=26 / HDO=22); Labels+Kalkulation bereinigt; alte DB-Werte getauscht
- Seriennummer-Check beim Auftrag: Hinweis Garantie (&lt;6 Monate) bzw. außerhalb, mit Eingangsdatum
- Rechnungen nutzen `nettopreis` → Beträge waren bereits korrekt

## Offen / als Nächstes
- Hostinger+Resend Hybrid-Empfang fertig einrichten (Checkliste in `knowledge/email-hybrid-setup.md`)
- Restliche Browser-`alert()` in App.js / Kunden / Rechnungen auf AppNotice umstellen
- Später: Outlook-Threading, Ordner, IMAP-Gesendet-Sync

## Später (nicht jetzt)
- IMAP-Sync „Gesendet“ vom Handy → App
- Langer: prüfen ob Hauptakustiker statt Filiale angelegt / doppelte Rechnungen über Accounts

## Zukunft — iOS-App (Idee)
- Native App für Papa: Postfach + freie E-Mails von zu Hause (gleiche Supabase/Resend-API)
- Erst nach stabilem Postfach in Production; kein aktiver Sprint

## Erledigt (2026-11-01)
- Rechnungen: echtes Soft-Archiv (`invoices.archived`) + Archiv-Ansicht / Wiederherstellen (vorher Hard-Delete)
- PDF/UI: USt-ID immer anzeigen wenn hinterlegt; Land aus `billing_country` (kein stilles DE)
- Rechnungsland Pflicht beim Akustiker-Anlegen und Rechnung speichern
- Rechnung **8558** wiederhergestellt: PDF aus Hostinger Sent; Entwurf 8590 (identisch) → Nr. 8558, Status sent, Mail an kuk@optikbauer.at
- Rechnungen-Liste: Sortierung (Default Nr.), Status = Versandstatus; Auge-Vorschau (PdfGrabPreview, mehrseitig)
- Rechnungsnr.: rot bei Duplikat (Speichern blockiert), gelb bei Nummernlücke (+ Bestätigung beim Speichern)

## Erledigt (2026-07-29)
- Gutschrift in Kommission-Spalte (UI/PDF/Excel)
- Excel-Export für Rechnungspositionen
- Doppelte Rechnungsnummer-Fix (Auto-Save upsert statt doppeltem INSERT)
- PDF: „Steuerschuldnerschaft des Leistungsempfängers“ für Österreich / Optik Bauer (auch bestehende Rechnungen per PDF-Download, inkl. 0%-MwSt)
- Akustiker archivieren + Archiv-Ansicht; archivierte fehlen bei Reparaturaufträgen
- Akustiker: Mehrfacheinträge (exakt Name+Straße, ähnlich ohne große Ketten wie Langer)
- Ähnliche Mehrfacheinträge: grüner Haken (duplicate_ok) + Gruppe OK + Aktualisieren
- Erstellte Rechnungen: Live-Suche + Monats-/Zeitraumfilter + Akustiker-Dropdown (Nr., Name, Datum, Beträge)
- DB: `customers.archived`, `customers.duplicate_ok`

## Erledigt (2026-08-02)
- Filiale-Filter bei Reparaturaufträgen
- Doppelverrechnung blockiert (draft/invoiced) inkl. Hinweis „bereits in Rechnung XY“
- Auto-Split nach Filiale wieder entfernt (Filiale-Filter reicht; eine Rechnung für die Auswahl)
- Entfernte Aufträge aus Rechnungsentwurf werden wieder freigegeben (invoice_status = null)
- Reparaturauftrag: Unrepariert kostenlos+ohne Porto; Unrepariert/Verschrotten mit per/Datum wie KV
- PDF neu (pdf_version≥2): „Auftrag von:“ statt „Sendedatum“; alte Aufträge unverändert
- Arbeiten: Noahlink/nEARcom-Label, Preisfelder rechtsbündig, max. 3 manuelle Positionen (+ Linie)
- Einstellungen-Kachel: Länder/Steuer/Porto (Tabelle `country_settings`)
- Modern-Dashboard (Sidebar, KPIs, Charts), Switcher, Default „Neu“
- Rollen: Mitarbeiter (ohne Rechnungen/Umsatz) + Admin (`A-Gretz`)
- Hinweis: Logins früher hardcoded — siehe Security-Abschnitt unten

## Erledigt (2026-08-02 Admin-Analytics)
- Admin-Home: Kacheln mit eigenem Zeitraum + Chart-Switcher (Icon-Cycle), Prefs in `localStorage`
- Umsatz nur monatsweise; laufendes Jahr bis aktueller Monat (z. B. Jan–Jul)
- Top-Kunden-Umsatz-Ranking; Aufträge umschaltbar auf Kunden-Ranking (Anzahl)
- Menü **Finanzen** (Admin): Filter 35% / Visualisierung 65% + Kunden-Tabelle + Analyse-PDF (kein Rechnungs-PDF)

## Erledigt (2026-08-02 Security — Supabase Auth + RLS)
- Login über **Supabase Auth** (gleiche UX, gehashte Passwörter nur in Supabase)
  - Mitarbeiter: `Fa-Gretzinger` / `2026-GretzFa!$`
  - Admin: `A-Gretz` / `Loefish2026!` (unverändert)
- **Keine Passwörter mehr im Frontend-Code**
- RLS auf allen Tabellen aktiv: ohne Login → keine API-Daten
- `invoices` / `invoice_items`: nur Rolle **admin**
- `customers` / `repair_orders` / `country_settings`: nur **authenticated**
- Alte `localStorage`-only-Sessions werden verworfen (erneut anmelden)

## Erledigt (2026-12-01 Fixpreise konfigurierbar)
- Tabelle `fixed_price_settings` + Spalte `repair_orders.fixed_prices` (Snapshot)
- Einstellungen: alle Fixpreise global **oder** pro Land (DE/AT), Speichern nur für **neue** KVs
- KV-Form/PDF/Rechnung: Preise aus Snapshot; ohne Snapshot → LEGACY (alte KVs unverändert)
- Bleistift am Auftrag: sofort speichern; wenn verrechnet → Warnung + Rechnung mitziehen oder Abbrechen
- **Noch nicht deployed** — Commit/Push erst nach Freigabe

## Offen / Hinweise
- Optional: Postgres-Upgrade in Supabase Dashboard; HaveIBeenPwned / MFA später
- Eventuell bestehende Entwürfe mit doppelter Nummer-Historie manuell prüfen
- Production Branch in Vercel sollte `master` sein (sonst nur Preview)
- **Security-Deploy:** Auth+RLS ist in Supabase schon live; App-Code zuerst auf Localhost testen, dann auf `master` pushen
- **Backup / NAS:** Tägliche lokale Sicherheitskopie der Supabase-Daten (importierbares ZIP) auf NAS – Angst vor Totalverlust berechtigt; Dashboard-Backups allein reichen nicht (nicht downloadbar / Free oft ohne). Geplant: `pg_dump` → ZIP → NAS via Windows-Aufgabenplanung. Datenmenge klein (~250 Kunden, ~3.5k Aufträge, ~330 Rechnungen). Setup noch offen (NAS-Pfad, DB-Passwort sicher hinterlegen).
- Fixpreise: Localhost testen, dann Commit + Push auf `master`

## E-Rechnung / Pflicht ab 01.01.2028 — Gap-Analyse
**Kurzantwort: Noch nicht erfüllt.** Aktuell nur klassisches **PDF** (`jsPDF`) — das gilt **nicht** als E-Rechnung.

### Was bereits gilt / gelten wird (DE, B2B inland)
| Frist | Pflicht |
| --- | --- |
| seit 01.01.2025 | **Empfang** von E-Rechnungen möglich sein |
| ab 01.01.2027 | **Versand** für Unternehmen mit Vorjahresumsatz > 800.000 € |
| ab **01.01.2028** | **Versandpflicht für alle** inländischen B2B-Umsätze |

Zulässige Formate (EN 16931): **XRechnung** (XML) und/oder **ZUGFeRD** ≥ 2.0.1 (PDF/A-3 + eingebettetes XML; Profile MINIMUM/BASIC-WL reichen nicht). Quelle u. a. [BMF-FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html).

### Ist-Zustand in dieser App
- Rechnungs-Export = visuelles PDF ohne strukturiertes XML
- Kein XRechnung-/ZUGFeRD-Generator, kein Validator, kein E-Rechnungs-Import/Empfang
- Pflichtfelder für EN 16931 nur teilweise vorhanden (z. B. USt-Id Kunde, Positionen, Steuer) — Leitweg-ID / Buyer Reference etc. fehlen für den strukturierten Datensatz

### Was noch gebaut werden muss (Phase „E-Rechnung“)
1. **Versand:** ZUGFeRD (hybride PDF+XML) und/oder XRechnung-XML aus denselben Rechnungsdaten erzeugen
2. Pflichtfelder EN 16931 absichern (Verkäufer/Käufer, USt-Id, Steuersätze, Positionen, Rechnungsnr./Datum, Zahlungsbedingungen)
3. Optional: Validierung vor Download/Versand (EN 16931 / KoSIT)
4. **Empfang:** Upload/Archiv eingehender E-Rechnungen (mind. speichern + anzeigen) — seit 2025 relevant, organisatorisch ggf. auch per Mail/Steuerberater lösbar
5. GoBD: Originalformat (XML bzw. ZUGFeRD) revisionssicher aufbewahren (nicht nur gerendertes PDF)

Priorität: vor 2027 prüfen, ob Umsatz > 800k → sonst spätestens Q3/Q4 2027 umsetzen.

## Tech
- React (CRA), Supabase, jsPDF (+ autotable für Finanzanalyse)
- Localhost: siehe `regeln.md` (Port 3001, Dev-Pfad)
- DB: `country_settings`, `repair_orders.pdf_version`, `repair_orders.unrepariert_kostenlos`
- Prefs: `localStorage` Key `gretzinger_admin_dashboard_prefs`
