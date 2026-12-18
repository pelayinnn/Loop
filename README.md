# Trainer – Web-App für Wahoo KICKR / Zwift Hub mit virtuellem Schalten

Statische Web-App (kein Server, kein Build) zum Fahren auf dem Rollentrainer:

- Verbindet sich per **Web Bluetooth (FTMS)** mit dem Trainer und zeigt Watt, Trittfrequenz, Geschwindigkeit, Strecke, Zeit.
- **ERG-Modus** (feste Wattzahl) und **Steigungsmodus** mit **24 virtuellen Gängen**.
- Schalten mit **Zwift Click** (v1 und v2), Zwift Ride/Play, Bildschirm-Tasten oder Tastatur.
- Virtuelles Schalten **nativ im Trainer** über das Zwift-Protokoll (KICKR CORE Zwift One, KICKR CORE 2, Zwift Hub). Bei Trainern ohne dieses Protokoll wird der Gang über eine angepasste Steigung simuliert.

## Browser

| Gerät | Browser |
| --- | --- |
| iPad / iPhone | **Bluefy** (App Store). Safari und Chrome auf iOS können kein Bluetooth. |
| Mac | **Chrome** (oder Edge). Safari kann kein Web Bluetooth. |

Web Bluetooth braucht HTTPS, daher Hosting über GitHub Pages. Updates: Seite neu laden.

## Benutzung

1. Zwift-App, Wahoo-App usw. schließen, damit sie den Trainer nicht blockieren.
2. **Trainer verbinden** antippen und den KICKR / Zwift Hub auswählen.
3. Eine Taste am Click drücken (weckt ihn auf), dann **Schalter verbinden** und „Zwift Click“ auswählen.
4. Losfahren. „Letzte Taste“ unten zeigt, ob die Tasten ankommen.

### Tasten

| Taste | Steigungsmodus | ERG |
| --- | --- | --- |
| Click `+` (rechts) | schwerer schalten | +10 W |
| Click `−` (links) | leichter schalten | −10 W |
| Click v2 `B` | leichter schalten | −10 W |
| Click v2 `Y` / `A` | Steigung + / − | Watt + / − |
| Click v2 `Z` | zu ERG wechseln | zu Steigung wechseln |
| Tastatur ↑ / ↓ | Gang | Watt |
| Tastatur + / − | Steigung | Watt |
| Tastatur E | Modus wechseln | |

### Zwift Click v2: linker Puck

Der linke Puck des Click v2 hört laut Community-Berichten nach ca. einer Minute auf, Tasten zu senden, wenn er nicht kürzlich in der Zwift-App benutzt wurde. Der rechte Puck ist davon nicht betroffen. Deshalb schaltet `B` auf dem rechten Puck ebenfalls leichter, so dass der rechte Puck allein reicht.

## Strecke, Erkunden und Strava

- **Strecke:** bekannte Anstiege, selbst gezeichnete Route oder GPX-Datei. 3D-Karte (OpenStreetMap/OpenFreeMap, MapLibre), die Steigung aus echten Höhendaten geht automatisch an den Trainer.
- **Erkunden:** an einem Punkt starten und an jeder Kreuzung selbst abbiegen. Click v2: Z = links, Y = geradeaus, A = rechts. Bildschirm-Pfeile, Tastatur ← / → / G, U = umdrehen. Ohne Wahl geht es geradeaus bzw. der Straße nach. Das Straßennetz kommt aus denselben Vektorkacheln wie die Karte.
- **Zufall:** startet „Erkunden“ an einem zufälligen von 86 Orten weltweit (Liste in `js/places.js`), jedes Mal leicht verschoben.
- **3D-Rad:** Statt eines Punkts fährt ein Rennrad mit Fahrer (three.js, `js/bike3d.js`, gebündelt in `vendor/three-lite.min.js`). Es tritt im Takt deiner Kadenz und neigt sich mit der Steigung. Die Kamera bleibt schräg von oben; das Rad ist dafür vergrößert dargestellt. Vorschau ohne Karte: `tests/bike-preview.html` lokal über einen Webserver öffnen.
- **Für Strava speichern:** speichert die Fahrt als TCX (GPS, Höhe, Watt, Trittfrequenz, Puls). Auf dem iPad öffnet sich das Teilen-Menü („In Dateien sichern“). Danach auf strava.com/upload hochladen und als „Virtuelle Radfahrt“ markieren. „Fahrt zurücksetzen“ beginnt eine neue Aufzeichnung.

## Virtuelle Welten

Zwei erfundene Inseln (im Atlantik verortet, komplett aus Formeln in `js/worlds.js`):

- **Küste** – flache Küsten- und Landstraße, Leuchtturm auf der Landzunge, Monte (~300 m).
- **Berge** – flache Seerunde, Klamm, Hochjoch-Pass (1150 m) mit Serpentinen.

Unter „Strecke wählen → Virtuelle Welten“ gibt es feste Runden (Distanz und Höhenmeter stehen dabei) oder „frei fahren“ mit Abbiegen per Click. Gelände-Kacheln für die Karte werden über das Protokoll `loopdem://` erzeugt (außerhalb der Welten werden die AWS-Kacheln durchgereicht), die Steigung kommt aus derselben Höhenformel.

## Einstellungen (⚙︎)

- Fahrer- und Radgewicht (für Geschwindigkeit und Trainer-Physik)
- Schaltung: automatisch / nativ / simuliert
- echte Übersetzung am Trainer (nur für den simulierten Modus wichtig, Standard 34/14)

## Entwicklung

```
python3 -m http.server 8000     # dann http://localhost:8000/?demo
node --test tests/*.mjs
```

`?demo` startet einen simulierten Trainer ohne Hardware. Das **Protokoll** unten auf der Seite zeigt alle Bluetooth-Befehle, hilfreich bei Problemen.

## Protokoll-Quellen

- FTMS: Bluetooth SIG Fitness Machine Service
- Zwift Click/Ride Tasten und Zwift-Trainerbefehle: reverse engineering von [makinolo](https://www.makinolo.com), [qdomyos-zwift](https://github.com/cagnulein/qdomyos-zwift), [OpenBikeControl](https://github.com/OpenBikeControl/bikecontrol)

Bei jeder Änderung die Versionsnummer in `index.html`, `js/app.js` und `js/ride.js` (`?v=…`) erhöhen, sonst liefert GitHub Pages bis zu 10 Minuten alte Dateien aus dem Cache.

## Aktivitäten und Profile

- **Start / Pause / Beenden** oben rechts. Gezählt (Zeit, km, kJ, Aufzeichnung) wird nur während „Aufnahme“. In der Pause bleibt auch das Rad auf der Strecke stehen. Beenden fragt immer nach; danach **Speichern** oder **Löschen**.
- Gespeichert wird pro Sekunde: Ort/Strecke, Position und Höhe, Leistung, Trittfrequenz, Puls, Tempo, Steigung, Gang. Ablage: IndexedDB im Browser dieses Geräts (`js/store.js`), kein Server. Nicht im privaten/Inkognito-Modus benutzen.
- **Meine Aktivitäten**: Liste, Details mit Strecke, Kennzahlen (inkl. Normalized Power), Leistungs-/Höhenkurve, TCX-Export für Strava, Löschen. **Sicherung** exportiert/importiert die Aktivitäten des aktiven Profils als JSON.
- **Profile** (Button mit dem Namen oben): eigene Einstellungen und eigener Verlauf je Person auf demselben Gerät. Kein Passwortschutz.
- **Rückblick:** Nach „Beenden“ (und im Verlauf über „Rückblick abspielen“) fliegt die Kamera in ca. 7–12 s über die gefahrene Strecke, die Zahlen zählen mit (`js/replay.js`). Ohne 3D-Karte wird die Strecke als Linie gezeichnet.

## Cloud-Sync (Supabase)

- Projekt `Loop` (Ref `iicwmalcpacckjycveyy`), Tabelle `public.activities` mit Row Level Security: jeder Nutzer sieht nur seine eigenen Zeilen (`docs/supabase.sql`).
- `js/cloud.js` spricht Auth und REST direkt per `fetch` an (kein SDK). Im Code stehen nur URL und **Publishable Key**, die für den Browser gedacht sind. Der Secret/Service-Role-Key gehört nie in die App.
- Unter „Meine Aktivitäten“ → **Anmelden** (oder **Konto erstellen**). Die Anmeldung gilt pro Profil. Synchronisiert wird beim Öffnen des Verlaufs, nach dem Speichern und Löschen, beim App-Start und wenn das Gerät wieder online ist. Löschungen werden als `deleted = true` markiert, damit andere Geräte sie mitbekommen.
