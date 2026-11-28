# MGGM SQL-Scripts

Für OPS, OMS, KLIMM und PU stehen im Thread-Detailbereich und in der Command-Palette native Aktionen zum Erstellen von SQL-Scripts zur Verfügung. VSCode und ein Coding-Agent werden dafür nicht benötigt.

## Update-Script erstellen

Wähle **Update-Script erstellen** und füge SQL in das Formular ein. Eine vorhandene UTF-8-SQL-Datei kannst du im T3-Datei-Explorer über das Kontextmenü **Update-Script aus SQL erstellen** übernehmen. Ihr Inhalt wird beim Öffnen automatisch geladen und angezeigt. Eine Bearbeitung des SQL-Textes wechselt zur direkten Texteingabe.

SQL-Codeblöcke in Antworten besitzen bei den unterstützten Projekten die Aktion **Update-Script erstellen**. Sie übernimmt ausschließlich den gewählten Block, nicht die gesamte Antwort. Während einer laufenden Antwort ist die Aktion nicht verfügbar. Copy/Paste und das Laden einer Projektdatei bleiben ebenfalls möglich.

Scriptname und Kurzbeschreibung werden, soweit ableitbar, aus Dateiname, SQL-Objekt, führendem SQL-Kommentar oder Threadtitel vorgeschlagen. Alle Vorschläge sind bearbeitbar. Ohne geeigneten Bezug bleibt der Scriptname leer.

Unter **Einstellungen > MGGM > SQL-Scripts > SQL-Script-Autor** kannst du deinen persönlichen Autor hinterlegen. Ohne Vorgabe wird der konfigurierte FogBugz-Benutzername vorgeschlagen. Der Autor bleibt im Dialog bearbeitbar; eine Änderung dort ändert nicht die persönliche Einstellung. Ein verknüpfter FogBugz-Fall wird vorgeschlagen, kann aber geändert oder leer gelassen werden.

Die Autorvorgabe wird auf dem jeweiligen Gerät beziehungsweise im Browserprofil gespeichert. Hinterlege deinen Namen daher auch in weiteren verwendeten Browserprofilen oder auf anderen Arbeitsstationen. Für Autor und Beschreibung sind weder Zeilenumbrüche noch SQL-Kommentarmarker (`/*` und `*/`) zulässig.

**Vorschau aktualisieren** aktualisiert das betreffende SVN-Verzeichnis und zeigt die nächste Nummer sowie den erzeugten Inhalt. Dafür sind Datei- und Versionsverwaltungsschreibrechte sowie ein funktionierender SVN-Zugang erforderlich.

Die SVN-Anmeldung verwendet die vorhandenen Password-Depot-Zuordnungen `SVN_USERNAME` und `SVN_PASSWORD` aus der persönlichen MGGM-Konfiguration. Der pd-secrets-Cache muss angemeldet sein. Bei fehlender Anmeldung im T3-Terminal `pd-secrets login` ausführen und die Vorschau erneut anfordern. Es werden keine SVN-Passwörter im Dialog abgefragt oder im SVN-Authentifizierungscache gespeichert. Das Passwort wird ausschließlich über einen privaten Prozesskanal an SVN übergeben.

Anmeldefehler, gesperrte Arbeitskopien, Zertifikatsfehler, Zeitüberschreitungen und Konflikte werden getrennt gemeldet. Die Aktualisierung wird nicht übersprungen. Zielnummer und Dateiname erscheinen erst in der erfolgreichen Vorschau. Bei SQL-Text und Codeblöcken ist keine Quelldateiangabe nötig. Während der Prüfung bleibt der Bearbeitungsstatus sichtbar; nach einer fehlgeschlagenen Aktualisierung ist eine neue gültige Vorschau erforderlich.

Erst **Datei erstellen** schreibt die bestätigte Datei mit UTF-8-BOM und CRLF. Vor dem Schreiben wird der aktive Scriptbestand erneut mit SVN abgeglichen; Archiv-Unterverzeichnisse bleiben außerhalb dieses Abgleichs. Bestehende Dateien werden nicht überschrieben. Bei geändertem Nummernstand oder geänderter Quelle ist eine neue Vorschau erforderlich. Eine lokale Vorschau reserviert keine Nummer für andere Entwickler.

Die Quelldatei wird auch nach dem erneuten SVN-Abgleich unmittelbar vor dem Schreiben geprüft. Eine während der Wartezeit geänderte Quelle führt zum Abbruch, nicht zu einer stillschweigenden Übernahme anderer Inhalte oder Nummern. Gültige verschachtelte SQL-Kommentare und PostgreSQL-Escape-Strings bleiben bei der Erkennung von Registrierungen und Transaktionsgrenzen erhalten. Nicht abgeschlossene Kommentare, Strings und quotierte Bezeichner werden als Eingabefehler gemeldet; dies ersetzt keine allgemeine fachliche oder syntaktische SQL-Prüfung.

Bereits mehrfach vergebene Nummern werden in der Vorschau als Hinweis gemeldet. Die neue Nummer ist die höchste vorhandene Nummer plus eins. Vorhandene Dateien bleiben unverändert; ungültige Nummern und zwischenzeitlich belegte neue Nummern verhindern die Erstellung weiterhin.

Updates werden durch diese Integration niemals ausgeführt.

## Hotfix erstellen

Wähle eine gespeicherte Datei des Update-Verzeichnisses und **Hotfix aus Update erstellen**, oder verwende nach einer Update-Erstellung **Hotfix daraus erstellen**. Die gewählte Update-Datei wird automatisch geladen und als Quelle angezeigt; eine erneute Pfadeingabe oder ein zusätzlicher Ladeklick entfällt. Beim direkten Übergang aus der Update-Erstellung werden auch Scriptname, Kurzbeschreibung, Autor und Fallnummer übernommen. Nur beim unabhängigen Einstieg **Hotfix erstellen** ohne gewählte Datei wird eine Quelldateiangabe benötigt. Der Dialog verwendet den eigenen Hotfix-Nummernkreis und das zum Projekt passende Registrierungsformat. Die Update-Quelldatei bleibt unverändert.

Für KLIMM ist das SQL-Hotfixformat noch nicht belegt. Deshalb bleibt dort die Hotfix-Erstellung mit einem konkreten Hinweis gesperrt; Update-Scripts können erstellt werden. Es werden keine Datenbankstrukturen angelegt oder Ersatzvorlagen angenommen.

## Keine Datenbankausführung

Diese Erweiterung erstellt ausschließlich Dateien. Sie bietet keine Ausführungsaktion und keine DelphiMCP-Batchbrücke an. Das gilt für Updates und Hotfixes unabhängig davon, ob im Projekt eine Batchdatei existiert.
