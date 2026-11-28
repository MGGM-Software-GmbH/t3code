# MGGM SQL-Scripts

Für OPS, OMS, KLIMM und PU stehen im Thread-Detailbereich und in der Command-Palette native Aktionen zum Erstellen von SQL-Scripts zur Verfügung. VSCode und ein Coding-Agent werden dafür nicht benötigt.

## Update-Script erstellen

Wähle **Update-Script erstellen**. Füge SQL ausdrücklich in das Formular ein oder gib eine UTF-8-SQL-Datei relativ zum zugeordneten Anwendungsprojekt an. Ein geladener Dateipfad bleibt die Quelle der Vorschau; eine Bearbeitung des SQL-Textes wechselt zur direkten Texteingabe.

Trage Scriptname, Kurzbeschreibung und Autor ein. Ein verknüpfter FogBugz-Fall wird vorgeschlagen, kann aber geändert oder leer gelassen werden. Der Autor wird persönlich im Browser gespeichert. **Vorschau aktualisieren** aktualisiert das betreffende SVN-Verzeichnis und zeigt die nächste Nummer sowie den erzeugten Inhalt. Dafür sind Datei- und Versionsverwaltungsschreibrechte sowie ein funktionierender SVN-Zugang erforderlich.

Erst **Datei erstellen** schreibt die bestätigte Datei mit UTF-8-BOM und CRLF. Bestehende Dateien werden nicht überschrieben. Bei geändertem Nummernstand oder geänderter Quelle ist eine neue Vorschau erforderlich. Eine lokale Vorschau reserviert keine Nummer für andere Entwickler.

Updates werden durch diese Integration niemals ausgeführt.

## Hotfix erstellen

Wähle eine gespeicherte Datei des Update-Verzeichnisses und **Hotfix aus Update erstellen**, oder öffne **Hotfix erstellen** und gib den Quellpfad an. Der Dialog verwendet den eigenen Hotfix-Nummernkreis und das zum Projekt passende Registrierungsformat. Die Update-Quelldatei bleibt unverändert.

Für KLIMM ist das SQL-Hotfixformat noch nicht belegt. Deshalb bleibt dort die Hotfix-Erstellung mit einem konkreten Hinweis gesperrt; Update-Scripts können erstellt werden. Es werden keine Datenbankstrukturen angelegt oder Ersatzvorlagen angenommen.

## Hotfix-Ausführungsstatus

Die Ausführung ist in diesem lokalen Integrationsstand gesperrt. Ohne `database/hotfix.bat` nennt die Oberfläche die fehlende Voraussetzung. Auch bei vorhandener Datei, derzeit in OPS, ist zunächst die gesonderte DelphiMCP-Batchbrücke erforderlich.

Es existiert kein direkter SQL-Ausführungspfad. Die spätere Batchbrücke darf ausschließlich die vorhandene `hotfix.bat` mit einer geprüften Hotfix-Datei starten. Die Batchdatei bestimmt ihre Datenbankziele selbst, gegebenenfalls einschließlich Live-Systemen.
