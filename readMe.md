# midiAutoDJ with Hybrid Phrase-Matching

This is a modified version of the original [`midiAutoDJ`](https://www.mixxx.org/forums/viewtopic.php?f=7&t=8318) script (by Sophia Herzog & Stephen Larroque). It adds a **Hybrid Mixing Engine** that decides whether to beatmatch or simply fade based on the relative tempo gap, and **Automatic Phrase Matching** to align intros and outros.

## Key Features

### 1. Hybrid Sync Logic

- **Small tempo gap (default up to 8 %, e.g. 120 → 128):** The script syncs. The outgoing track is slowly pitched towards the incoming tempo, the incoming track follows. After the fade the incoming track plays at its original tempo again.
- **Large tempo gap (e.g. 100 → 140):** The script does not touch the tempo and fades at the original tempo.
- The gap is **relative** (percent), and half/double time counts as a match (70 vs 140 BPM is a gap of 0 %).
- Tracks without analysed BPM are faded plainly, their tempo is never touched.

### 2. Automatic Phrase Matching

Requires analysed tracks with Intro/Outro cues in Mixxx.

- **Intro longer than Outro:** The script starts the new track further into its intro, so that the intro ends exactly when the old track's outro ends (the drop lands on time). The calculation respects the playback rate of both decks, uses the outro end cue if present, and snaps to the closest beat.
- **Outro longer than Intro:** Handled natively by Mixxx in "Fade at Outro Start" mode (it cuts off the end of the longer outro). Optionally the script can force the crossfader instead, see `hardCutAtIntroEnd`.

### 3. State machine, no permanent writes

The script distinguishes IDLE (one deck plays) and FADING (both play). A newly loaded track is inspected **once** (skip check, tempo preset, phrase seek). Cleanup (sync off, bass, quick effects, tempo reset) runs once when a fade ends. Manual changes on the playing deck (pitch, EQ) are therefore no longer overwritten twice a second.

### 4. Smarter EQ & Fader Handling

- **Bass cut tied to crossfade progress**, so it scales with the transition length. Optional bass swap for the incoming deck.
- **Filter and bass only during a transition.** The waiting deck is never pre-filtered. A deck that becomes audible without a real transition (single track in the queue, started by hand) therefore always has its full bass. Both decks are reset to neutral when a transition ends.
- **Clean hand-over:** Disabling Auto DJ releases sync, bass cut and quick effects on both decks, even in the middle of a fade.
- The crossfader is not forced on startup.

### 5. Your start position wins

Set the start position of the waiting deck by hand (click into its waveform while it is stopped). The script remembers it, skips its own phrase seek and puts the deck back on that position the instant Mixxx starts it. Editing a cue of the waiting track keeps your position. Without a manual position, phrase matching works as before.

### 6. Controls in the Mixxx UI

- **Transition filter on/off:** the Quick Effect button of each deck (mixer section, next to the filter knob). Switched off on a deck, the script does not touch that deck's filter. Switch both off for no filter at all. Option `respectQuickEffectButton`.
- **Status:** a script cannot create buttons or lamps. If your skin defines a control (e.g. `[Skin],midiAutoDJ_active`), set `midiAutoDJ.statusControl = ["[Skin]", "midiAutoDJ_active"]`. The script writes 0 (off), 1 (armed) and 2 (transition running) into it.

---

## Mixxx Configuration

**FOR THIS SCRIPT TO WORK, YOU MUST ADJUST MIXXX SETTINGS!**

Go to **Options -> Preferences -> Auto DJ** and set:

1. **Transition Mode:** **"Fade at Outro Start"**
   - The script needs a fixed reference point (the start of the Outro cue).
2. **Default Transition Duration:** **20 Seconds** (or higher).
   - Used by Mixxx for tracks without intro/outro cues. With cues, Mixxx derives the length from them.
3. Keep the queue filled (re-queue or random queue), otherwise the last track plays out.

---

## Installation

1. Download `midiAutoDJ-scripts.js` and `midiAutoDJ-scripts.midi.xml`.
2. Open **Mixxx** -> **Options -> Preferences -> Controllers** -> **Open User Mapping Folder**.
3. Copy both files into that folder.
4. **Virtual MIDI Port:**
   - **Windows:** Install [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) and create a port named "midiAutoDJ".
   - **Mac/Linux:** Create a virtual MIDI port via your OS tools.
5. Select the virtual MIDI port, load the mapping `midiAutoDJ`, **Apply**, **OK**.
6. **Restart Mixxx.**

---

## Script Configuration (Variables)

All options are at the top of `midiAutoDJ-scripts.js`.

| Variable | Default | Description |
| --- | --- | --- |
| `maxBpmAdjustment` | `300` | Maximum BPM difference to accept a track (tracks above are skipped). |
| `pitchLimitPercent` | `8.0` | **Hybrid threshold in percent.** Gap <= limit: SYNC. Gap > limit: plain FADE. Replaces the old absolute `pitchLimit`. |
| `bpmSync` | `1` | Master switch for beatmatching. |
| `bpmSyncFade` | `1` | `1`: slow tempo ramp. `0`: abrupt sync at the first beat. |
| `releaseSyncAt` | `0.75` | Fade progress where the sync lock is released. `1.0` keeps it until the fade ends. |
| `adaptiveBpmSearch` | `0` | Look for close BPM matches first, widen after `skipsTillSurrender` skips. |
| `shuffleAfterSkip` | `0` | Shuffle the queue after `skipsTillSurrender` skips. |
| `skipsTillSurrender` | `0` | `0` disables the widen/shuffle logic. |
| `careAboutKey` / `adjustKey` | `0` / `0` | Harmonic track selection / key adjustment late in the fade. |
| `fadeQuickEffect`, `reverseQuickEffect`, `fadeRange` | `1`, `0`, `0.25` | Quick effect filter fade. |
| `bassCut` | `1` | Cut the outgoing bass during the fade. |
| `bassCutStart` / `bassCutEnd` | `0.25` / `0.6` | Fade progress range of the bass cut. Replaces the old `lowChangeRate`. |
| `respectQuickEffectButton` | `1` | `1`: the deck's Quick Effect button is the live switch for the transition filter. `0`: ignore the buttons. |
| `bassCutIncoming` | `0` | `1`: incoming deck starts without bass and gets it back over the same range. |
| `phraseSeek` | `1` | Start the incoming track further into a longer intro (needs cues). |
| `snapSeekToBeat` | `1` | Snap the phrase seek to the closest beat. |
| `hardCutAtIntroEnd` | `0` | **`0`: native, Mixxx alone drives the crossfader.** `1`: script forces the crossfader to the incoming deck when its intro has ended. |
| `resetTempoOnDisable` | `1` | `1`: switching Auto DJ off puts both decks back to their original tempo. |
| `statusControl` | `null` | Optional `[group, key]` of a skin control that receives 0 / 1 / 2 (off / armed / transition). |
| `refineDuration` / `sleepDuration` | `500` / `200` | Settle time before inspecting a new track / timer interval (ms). |
| `debug` | `0` | `1`: log decisions (gap, sync, seek, fade start/end) to the Mixxx log. |

---

## Usage

1. Add tracks to the Auto DJ queue.
2. Ensure tracks have **Analyzed BPM** and (recommended) **Intro/Outro Cue Points**.
3. Click **"Enable Auto DJ"**.
4. To intervene manually: disable Auto DJ. The script stops and releases sync, bass cut and quick effects on both decks.

## Verifying on your setup

Set `midiAutoDJ.debug = 1` and watch the log during a few transitions:

- `prepared deck N: ... seek=...` shows the gap and the phrase seek target.
- `fade start: incoming pos ..., seek target ...` shows whether Mixxx kept the seek. If the position is far behind the target, the script re-applies it once.
- `sync engaged` / `sync released` show the sync window.
- `manual start position on deck N: ...` shows that your position was noticed, `user start position restored: A -> B` that Mixxx had moved the deck at the start and the script put it back.

---

## Credits

- Original Author: **Sophia Herzog** (2016-2017)
- Update to Mixxx 2.3: **Stephen Larroque** (2021)
- Hybrid/Phrase-Matching Mod and state machine rewrite: **budul100** (2025)
- Filter only during transitions, manual start position, Quick Effect button switch, skip loop fix: **budul100** (2026)
