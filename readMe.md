# midiAutoDJ with Hybrid Phrase-Matching

This is a modified version of the original `[midiAutoDJ` script]([Auto-DJ extension for beatmatching and harmonic mixing - Controller mappings - Mixxx](https://www.mixxx.org/forums/viewtopic.php?f=7&t=8318)) (by Sophia Herzog & Stephen Larroque). It introduces a **Hybrid Mixing Engine** that decides whether to beatmatch or simply fade based on tempo differences, and adds **Automatic Phrase Matching** to align intros and outros perfectly.

## Key Features

### 1. Hybrid Sync Logic

Standard Auto DJ scripts force every song to sync, often leading to "Chipmunk" or "Monster" vocals when BPM differences are large.

- **Small BPM Gap (e.g., 120 → 124):** The script acts as a sync engine. It pitches the tracks to match beats perfectly.

- **Large BPM Gap (e.g., 100 → 140):** The script acts as a radio fader. It disables sync and fades the new track in at its original tempo to preserve the musical quality.

### 2. Automatic Phrase Matching

The script analyzes the **Intro** and **Outro** lengths of your tracks (requires analyzed tracks in Mixxx).

- **Scenario A (Intro > Outro):** The script automatically seeks ahead in the new track so that the Intro ends exactly when the old track's Outro finishes (The Drop happens on time).

- **Scenario B (Outro > Intro):** The script performs a hard cut as soon as the new track's Intro finishes, preventing energy dips.

### 3. "Ghost Sync" Prevention

Includes logic to aggressively reset sync states after every transition. This prevents the "Pitch Jump" artifact, where a playing track suddenly changes tempo when a new track is loaded into the idle deck.

### 4. Smarter EQ & Fader Handling

- **Bass Reset Fix:** Ensures Low/Bass EQs are always reset to center after a mix, even if the queue is empty.

- **Startup Safety:** Removed the annoying default behavior of forcing the Crossfader to the left on startup.

---

## Mixxx Configuration

**FOR THIS SCRIPT TO WORK, YOU MUST ADJUST MIXXX SETTINGS!**

The Phrase-Matching logic relies on Mixxx triggering the transition at a specific moment. Go to **Options -> Preferences -> Auto DJ** and set:

1. **Transition Mode:** Set to **"Fade at Outro Start"**.
   
   - *Reason:* The script needs a fixed reference point (the start of the Outro cue).

2. **Default Transition Duration:** Set to **20 Seconds** (or higher).
   
   - *Reason:* Do not set this to the length you *want* the fade to be. Set it to the **maximum possible** length of your Intros.
   
   - *How it works:* The script acts as a limiter. If you set 20s, but the tracks only have a 5s overlap, the script will force the transition to end after 5s. If you set this too low (e.g., 5s), Mixxx will cut the mix before the script can do its magic.

---

## Installation

1. **Download** the `.js` and `.xml` files from this repository.

2. Open **Mixxx**.

3. Go to **Options -> Preferences -> Controllers**.

4. Click the **"Open User Mapping Folder"** button.

5. Copy the `midiAutoDJ.js` and `midiAutoDJ.xml` files into that folder.

6. **Virtual MIDI Port:**
   
   - **Windows:** Install [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html). Create a port named "midiAutoDJ".
   
   - **Mac/Linux:** Create a virtual MIDI port via your OS tools.

7. In Mixxx **Controllers** preferences, select your virtual MIDI port on the left.

8. In the **"Load Mapping"** dropdown, select `midiAutoDJ`.

9. Click **Apply** and **OK**.

10. **Restart Mixxx** (Important!).

---

## Script Configuration (Variables)

You can tweak the behavior by editing the top section of `midiAutoDJ.js`.

| Variable                       | Default | Description                                                                                           |
| ------------------------------ | ------- | ----------------------------------------------------------------------------------------------------- |
| `midiAutoDJ.maxBpmAdjustment`  | `300`   | Maximum allowed BPM difference to accept a track (set high to allow genre changes).                   |
| `midiAutoDJ.pitchLimit`        | `40`    | **The Hybrid Threshold.** <br>Diff < 40: **SYNC** (Beatmatch). <br>Diff > 40: **FADE** (No Pitching). |
| `midiAutoDJ.adaptiveBpmSearch` | `0`     | Set to `1` to force the script to look for close BPM matches first.                                   |
| `midiAutoDJ.bpmSync`           | `1`     | Master switch for beatmatching logic.                                                                 |

---

## Usage

1. Add tracks to the Auto DJ queue.

2. Ensure tracks have **Analyzed BPM** and (optional but recommended) **Intro/Outro Cue Points**.

3. Click the **"Enable Auto DJ"** button in Mixxx.

4. To intervene manually: Simply disable Auto DJ. The script shuts down immediately and releases control of the mixer.

---

## Credits

- Original Author: **Sophia Herzog** (2016-2017)

- Update to Mixxx 2.3: **Stephen Larroque** (2021)

- Hybrid/Phrase-Matching Mod: **budul100** (2025)


