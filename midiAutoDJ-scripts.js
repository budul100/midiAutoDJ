/*
    midiAutoDJ
    License: GPLv3, at your discretion
     Author: Sophia Herzog, 2016-2017
             Stephen Larroque, 2021 (update compatibility to Mixxx v2.3.0)
             budul100, 2025 (hybrid sync, phrase matching, state machine rewrite)

    Using MIDI scripting to improve the automatic DJ function:
        - sync bpm of decks (only if the tempo gap is small enough, otherwise plain fade)
        - align intro and outro phrases of consecutive tracks
        - select suitable tracks according to difference in BPM and (optionally) key

    ----------------------------------------------------------------------------
    MIXXX CONFIGURATION (Preferences -> Auto DJ):

    1. Transition Mode: "Fade at Outro Start"
       - The script relies on the exact start time of the Outro.
       - Mixxx cuts a longer outro itself in this mode (native behaviour).

    2. Default Transition Duration: 20s or more
       - Used by Mixxx when tracks have no intro/outro cues.
    ----------------------------------------------------------------------------

    Structure:
        The script is a small state machine driven by a timer.
        IDLE   : exactly one deck plays. The idle deck is inspected ONCE per loaded track
                 (skip check, tempo preset, phrase seek). No controls are written repeatedly.
        FADING : both decks play. Crossfader progress drives sync, bass cut, quick effect.
        The transition IDLE -> FADING and back is edge-triggered; cleanup runs once per edge.

        Rules that keep the sound clean:
        - Filter and bass of a deck are only ever non-neutral while a transition runs (crossfader moving).
          The waiting deck stays neutral, both decks are reset when a transition ends or Auto DJ is
          switched off. A deck that becomes audible without a transition (single track) sounds normal.
        - The Quick Effect button of a deck (mixer section) is the live switch of the transition filter:
          switched off on a deck, the script leaves that deck's filter alone (respectQuickEffectButton).
        - The user decides the start position of the waiting deck: a position set by hand on the stopped
          deck is remembered and restored when Mixxx starts the deck. It beats the phrase seek.

    Usage:
     1. Configure script options to your liking (see below)
     2. Install a virtual midi port/controller, eg, loopMIDI on Windows.
     3. Navigate to Options, Preferences, Controllers
        * click on the Open User Mapping Folder button and copy the .js and .xml files there.
        * select on the left side panel the virtual midi port you just created.
     4. In the Load Mapping dropdown selector, select midiAutoDJ.
     5. Check that the checkbox Enabled is checked.
     6. [Apply], [OK]
     7. Restart Mixxx
     8. Use Auto DJ as usual. Set midiAutoDJ.debug = 1 to see decisions in the Mixxx log.

    Notes and Troubleshooting:
     * When     using the Quick Effects fade, in Mixxx preferences, try to set Crossfader to
           Slow fade/Fast cut (additive), with  half logarithmic / scratching value
     * When not using the Quick Effects fade, in Mixxx preferences, try to set Crossfader to
           Constant power,                with fully linear      / mixing     value
     * The script starts / pauses / resumes automatically, when you enable / disable Auto DJ.
       Disabling Auto DJ releases sync, bass cut and quick effect of both decks.
     * If no next track is found or tracks are skipped before being properly displayed,
       try to increase midiAutoDJ.refineDuration in Advanced Options
     * If synchronising BPM or phase appears to lack sufficient time,
       try to increase Auto DJ fade duration in Mixxx (30 seconds is usually fine).
     * First, let Mixxx analyse your library for BPM, key and intro/outro cues.
     * Keep the Auto DJ queue filled (Auto DJ preferences: re-queue / random queue),
       otherwise the last track simply plays out.
     * On Windows, create 2 different loopback devices with two different softwares
       (eg, loopMIDI and LoopBe1) and set them both to midiAutoDJ controller, if the script
       stops getting inputs for some reason.
     * Helpful resources: https://github.com/mixxxdj/mixxx/wiki/Midi-Scripting
*/

var midiAutoDJ = {};

// Basic Options
midiAutoDJ.maxBpmAdjustment = 300;  // Maximum BPM difference to accept a track. Tracks above are skipped.
                                    // The difference may be twice as much by matching two beats to one
                                    // (half- or double-time). Set high to allow genre changes.
                                    // Unit: BPM; Range: 0 to MaxInt

midiAutoDJ.pitchLimitPercent = 8.0; // Hybrid sync threshold, RELATIVE to the current track's tempo.
                                    // Tempo gap <= limit -> SYNC (beatmatch, tracks get pitched).
                                    // Tempo gap >  limit -> plain FADE at original tempo.
                                    // Half/double time is considered (70 vs 140 BPM is a gap of 0%).
                                    // Unit: Percent; Default: 8.0

midiAutoDJ.bpmSync = 1;             // Toggles if BPM and beat phase are to be synced (1) or not (0).
                                    // Unit: Binary

midiAutoDJ.bpmSyncFade = 1;         // 1: BPM is synchronised slowly during the first part of crossfading.
                                    // 0: BPM is adjusted abruptly at the first beat found.
                                    // Requires bpmSync to be enabled (1).
                                    // Unit: Binary

midiAutoDJ.releaseSyncAt = 0.75;    // Crossfade progress at which the sync lock is released again.
                                    // Set to 1.0 to keep the lock until the transition has ended.
                                    // Unit: Float; Range: 0.0 to 1.0

midiAutoDJ.adaptiveBpmSearch = 0;   // Try to find a song which matches current BPM very closely (1),
                                    // or allow maxBpmAdjustment right from the start (0).
                                    // After skipping skipsTillSurrender songs, the acceptable
                                    // BPM difference is raised by 1/4 of maxBpmAdjustment until
                                    // maxBpmAdjustment is reached.
                                    // Unit: Binary

midiAutoDJ.shuffleAfterSkip = 0;    // Shuffle Auto-DJ queue after skipsTillSurrender skips.
                                    // Unit: Binary

midiAutoDJ.skipsTillSurrender = 0;  // Number of skips before widening the BPM window / shuffling.
                                    // 0 disables this logic.
                                    // Unit: Integer; Range: 0 to MaxInt

midiAutoDJ.careAboutKey = 0;        // Toggles if key is taken into account (1) when selecting the next track.
                                    // Unit: Binary

midiAutoDJ.adjustKey = 0;           // Toggles if key of the outgoing deck is adjusted (1) late in the fade.
                                    // Unit: Binary

// Quick Effect (filter) fade
midiAutoDJ.fadeQuickEffect = 1;     // Toggles if Quick Effect filter should be faded (1) or left alone (0).
                                    // Unit: Binary

midiAutoDJ.reverseQuickEffect = 0;  // 0: Outgoing deck fades to the left, incoming comes in from the right.
                                    // 1: Outgoing deck fades to the right, incoming comes in from the left.
                                    // Unit: Binary

midiAutoDJ.fadeRange = 0.25;        // How far the Quick Effect knob should turn.
                                    // 0.0: No fade at all; 0.5: out to 25% / in from 75%; 1.0: full range.
                                    // Unit: Float; Range: 0.0 to 1.0

midiAutoDJ.respectQuickEffectButton = 1; // LIVE SWITCH IN THE MIXXX UI: 1 = the script only fades the filter of a deck
                                    // while that deck's Quick Effect button (the on/off button next to the
                                    // filter knob in the mixer section) is switched on. Switch it off on both
                                    // decks to get no transition filter at all, without touching this file.
                                    // 0 = ignore the buttons.
                                    // Unit: Binary

// Bass cut (tied to crossfade progress, so it scales with the transition length)
midiAutoDJ.bassCut = 1;             // Cut the low EQ of the outgoing deck during the fade (1) or not (0).
                                    // Unit: Binary

midiAutoDJ.bassCutStart = 0.25;     // Crossfade progress where the outgoing bass starts to close.
                                    // Unit: Float; Range: 0.0 to 1.0

midiAutoDJ.bassCutEnd = 0.6;        // Crossfade progress where the outgoing bass is fully cut.
                                    // Unit: Float; Range: 0.0 to 1.0

midiAutoDJ.bassCutIncoming = 0;     // 1: Incoming deck starts without bass and gets it back over the same
                                    // range (classic bass swap). 0: incoming bass is left untouched.
                                    // Unit: Binary

// Phrase matching
midiAutoDJ.phraseSeek = 1;          // If the incoming intro is LONGER than the outgoing outro, start the
                                    // incoming track further into its intro, so that intro end and outro
                                    // end coincide (the drop lands exactly when the old track ends).
                                    // The opposite case (outro longer than intro) is handled by Mixxx itself
                                    // in "Fade at Outro Start" mode. Needs intro/outro cues.
                                    // Unit: Binary

midiAutoDJ.snapSeekToBeat = 1;      // Snap the phrase seek position to the closest beat of the incoming track.
                                    // Unit: Binary

midiAutoDJ.hardCutAtIntroEnd = 0;   // 0: NATIVE. Mixxx alone drives the crossfader (recommended).
                                    // 1: Script forces the crossfader to the incoming deck as soon as its
                                    //    intro has ended. Mixxx may overwrite this on its next update,
                                    //    use only if you really want the script's cut.
                                    // Unit: Binary

// Advanced Options
midiAutoDJ.refineDuration = 500;    // Time a newly loaded track must stay unchanged before it is inspected.
                                    // If Mixxx appears overwhelmed while searching for the next track, raise it.
                                    // Unit: Milliseconds

midiAutoDJ.sleepDuration = 200;     // Timer interval. Keep it low for best results.
                                    // Unit: Milliseconds

midiAutoDJ.resetTempoOnDisable = 1; // 1: When Auto DJ is switched off, both decks go back to their original tempo
                                    // (pitch slider centred). 0: leave the tempo as it is.
                                    // Unit: Binary

midiAutoDJ.statusControl = null;   // Optional status output for a skin element, as [group, key], e.g.
                                    // ["[Skin]", "midiAutoDJ_active"]. The control must be defined by the skin
                                    // (Mixxx scripts cannot create controls). Leave null if unused.
                                    // Values written: 0 = script off, 1 = armed (Auto DJ on), 2 = transition running.
                                    // Unit: Array or null

midiAutoDJ.debug = 0;               // 1: Log decisions to the Mixxx log (controller debug output).
                                    // Unit: Binary

// Note to developers: Indent with tabs, align with spaces.
// JSHint configuration block:
/* jshint curly: true, eqeqeq: true, forin: true, freeze: true, futurehostile: true, latedef: true, nocomma: true, nonew: true, shadow: outer, singleGroups: true, strict: implied, undef: true, unused: true */
/* globals engine: false, print: false */

// State
midiAutoDJ.sleepTimer = 0;          // 0 signifies no timer
midiAutoDJ.connected = 0;           // 1 signifies connected to [AutoDJ],enabled
midiAutoDJ.syncConnection = null;
midiAutoDJ.prevDeck = 0;            // Deck that plays "the old track"; 0 = unknown
midiAutoDJ.fading = 0;              // 1 while both decks play
midiAutoDJ.fadeProgress = 0.0;      // Latched crossfade progress, only ever increases within a fade
midiAutoDJ.syncing = 0;             // 1 signifies the script has requested a sync lock
midiAutoDJ.syncDone = 0;            // 1 signifies sync was already used (and released) in this fade
midiAutoDJ.plan = null;             // Tempo plan of the current transition
midiAutoDJ.skips = 0;               // Counts skips since last shuffle
midiAutoDJ.currMaxBpmAdj = midiAutoDJ.maxBpmAdjustment; // Current maximum BPM adjustment in adaptive search
midiAutoDJ.lastSig = "";            // Signature of the loaded tracks (samples + bpm) inspected last
midiAutoDJ.lastCueSig = "";         // Signature of the intro/outro cues of both decks inspected last
midiAutoDJ.lastSkipSig = "";        // Track signature at the last skip; the same pair is never skipped twice
midiAutoDJ.settleTicks = 0;         // Timer cycles since the signature last changed
midiAutoDJ.prepared = 0;            // 1 signifies the idle deck was inspected and prepared
midiAutoDJ.seekTarget = -1.0;       // Fractional play position of the phrase seek; -1 = none
midiAutoDJ.seekPending = 0;         // 1 signifies the beat snap is still to be done
midiAutoDJ.seekRetries = 0;         // Counts re-applications of the seek
midiAutoDJ.seekAge = 0;             // Timer cycles since the seek was written
midiAutoDJ.seekDeck = 0;            // Deck the script has moved by a phrase seek; 0 = none
midiAutoDJ.seekOrigin = -1.0;       // Play position of that deck before the seek; -1 = unknown
midiAutoDJ.idlePos = -1.0;          // Last known play position of the waiting deck (written or seen by the script)
midiAutoDJ.manualPos = -1.0;        // Start position chosen by the user on the waiting deck; -1 = none
midiAutoDJ.playConnections = [];    // Connections to [ChannelN],play

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

midiAutoDJ.group = function(deck) {
    return "[Channel" + deck + "]";
};

midiAutoDJ.quickEffectGroup = function(deck) {
    return "[QuickEffectRack1_[Channel" + deck + "]]";
};

midiAutoDJ.get = function(deck, control) {
    return engine.getValue(midiAutoDJ.group(deck), control);
};

midiAutoDJ.set = function(deck, control, value) {
    engine.setValue(midiAutoDJ.group(deck), control, value);
};

midiAutoDJ.isPlaying = function(deck) {
    return midiAutoDJ.get(deck, "play") > 0;
};

midiAutoDJ.clamp = function(value, low, high) {
    return Math.min(high, Math.max(low, value));
};

midiAutoDJ.log = function(message) {
    if (midiAutoDJ.debug) {
        print("midiAutoDJ: " + message);
    }
};

// 0 = script off, 1 = armed, 2 = transition running. No-op unless a skin control is configured.
midiAutoDJ.setStatus = function(state) {
    if (midiAutoDJ.statusControl) {
        engine.setValue(midiAutoDJ.statusControl[0], midiAutoDJ.statusControl[1], state);
    }
};

// Filter and bass of a deck back to neutral (Quick Effect centred, low EQ at unity).
// The script only ever leaves a non-neutral value on a deck while a transition is running.
midiAutoDJ.neutralizeDeck = function(deck) {
    if (midiAutoDJ.bassCut) {
        midiAutoDJ.set(deck, "filterLow", 1.0);
    }
    if (midiAutoDJ.fadeQuickEffect) {
        engine.setValue(midiAutoDJ.quickEffectGroup(deck), "super1", 0.5);
    }
};

// The Quick Effect button of a deck doubles as live switch for the transition filter.
midiAutoDJ.quickEffectOn = function(deck) {
    if (!midiAutoDJ.respectQuickEffectButton) {
        return true;
    }
    return engine.getValue(midiAutoDJ.quickEffectGroup(deck), "enabled") > 0;
};

// ---------------------------------------------------------------------------
// Lifecycle (called by Mixxx)
// ---------------------------------------------------------------------------

midiAutoDJ.init = function(id) { // Called by Mixxx
    id = 0; // Satisfy JSHint, but keep Mixxx function signature
    for (var deck = 1; deck <= 2; deck++) {
        midiAutoDJ.set(deck, "quantize", 1.0);
        midiAutoDJ.set(deck, "keylock", 1.0);
        midiAutoDJ.set(deck, "keylockMode", 0.0);
    }

    // The crossfader is intentionally left untouched at startup.

    // Reacts the instant a deck starts, to restore a start position the user has chosen
    for (var d = 1; d <= 2; d++) {
        var connection = engine.makeConnection(midiAutoDJ.group(d), "play", midiAutoDJ.onPlay);
        if (connection) {
            midiAutoDJ.playConnections.push(connection);
        }
    }

    midiAutoDJ.syncConnection = engine.makeConnection("[AutoDJ]", "enabled", midiAutoDJ.toggle);
    if (midiAutoDJ.syncConnection) {
        midiAutoDJ.connected = 1;
        midiAutoDJ.syncConnection.trigger();
    } else { // If connecting fails, this allows using the script anyway; least surprise.
        midiAutoDJ.log("could not connect to [AutoDJ],enabled, running permanently");
        midiAutoDJ.resetState();
        midiAutoDJ.startTimer();
    }
};

midiAutoDJ.shutdown = function(id) { // Called by Mixxx
    id = 0; // Satisfy JSHint, but keep Mixxx function signature
    if (midiAutoDJ.syncConnection) {
        midiAutoDJ.syncConnection.disconnect();
        midiAutoDJ.syncConnection = null;
    }
    for (var i = 0; i < midiAutoDJ.playConnections.length; i++) {
        midiAutoDJ.playConnections[i].disconnect();
    }
    midiAutoDJ.playConnections = [];
    midiAutoDJ.connected = 0;
    midiAutoDJ.stopTimer();
    midiAutoDJ.setStatus(0);
};

midiAutoDJ.startTimer = function() {
    if (!midiAutoDJ.sleepTimer) {
        midiAutoDJ.sleepTimer = engine.beginTimer(midiAutoDJ.sleepDuration, midiAutoDJ.main);
    }
};

midiAutoDJ.stopTimer = function() {
    if (midiAutoDJ.sleepTimer) {
        engine.stopTimer(midiAutoDJ.sleepTimer);
        midiAutoDJ.sleepTimer = 0;
    }
};

midiAutoDJ.toggle = function(value, group, control) { // Called by signal connection
    group = 0;   // Satisfy JSHint, but keep Mixxx function signature
    control = 0; // Satisfy JSHint, but keep Mixxx function signature
    if (value) {
        if (midiAutoDJ.sleepTimer) {
            return; // Already running; never create a second timer
        }
        midiAutoDJ.resetState();
        midiAutoDJ.releaseControls();
        midiAutoDJ.startTimer();
        midiAutoDJ.setStatus(1);
        midiAutoDJ.log("Auto DJ enabled");
    } else {
        midiAutoDJ.stopTimer();
        // Hand a clean mixer back to the user, even if a fade was in progress
        midiAutoDJ.releaseControls();

        // Tempo goes back to the original of the loaded track (the script may have pitched both decks)
        if (midiAutoDJ.resetTempoOnDisable) {
            for (var deck = 1; deck <= 2; deck++) {
                midiAutoDJ.set(deck, "rate", 0.0);
            }
        }

        // Put a stopped deck back where it was if the script (and not the user) moved it by a phrase seek
        midiAutoDJ.revertSeek(midiAutoDJ.seekDeck);
        midiAutoDJ.resetState();
        midiAutoDJ.setStatus(0);
        midiAutoDJ.log("Auto DJ disabled");
    }
};

midiAutoDJ.resetState = function() {
    midiAutoDJ.prevDeck = 0;
    midiAutoDJ.fading = 0;
    midiAutoDJ.fadeProgress = 0.0;
    midiAutoDJ.syncing = 0;
    midiAutoDJ.syncDone = 0;
    midiAutoDJ.plan = null;
    midiAutoDJ.lastSig = "";
    midiAutoDJ.lastCueSig = "";
    midiAutoDJ.lastSkipSig = "";
    midiAutoDJ.settleTicks = 0;
    midiAutoDJ.prepared = 0;
    midiAutoDJ.clearSeek();
    midiAutoDJ.seekDeck = 0;
    midiAutoDJ.seekOrigin = -1.0;
    midiAutoDJ.idlePos = -1.0;
    midiAutoDJ.manualPos = -1.0;
};

// Forgets the pending phrase seek (not the origin, which is needed to undo it)
midiAutoDJ.clearSeek = function() {
    midiAutoDJ.seekTarget = -1.0;
    midiAutoDJ.seekPending = 0;
    midiAutoDJ.seekRetries = 0;
    midiAutoDJ.seekAge = 0;
};

// Neutralises everything the script may have touched on the mixer
midiAutoDJ.releaseControls = function() {
    midiAutoDJ.disableSync();
    for (var deck = 1; deck <= 2; deck++) {
        midiAutoDJ.neutralizeDeck(deck);
    }
};

midiAutoDJ.disableSync = function() {
    for (var deck = 1; deck <= 2; deck++) {
        midiAutoDJ.set(deck, "sync_mode", 0.0);
        midiAutoDJ.set(deck, "sync_enabled", 0.0);
    }
};

// ---------------------------------------------------------------------------
// Main loop (called by timer)
// ---------------------------------------------------------------------------

// Note: Technically, it would be cleaner to use signal connections instead of a timer.
//       However, a timer keeps this simple; it's just a MIDI script, after all.
midiAutoDJ.main = function() {
    midiAutoDJ.updateRoles();
    var prev = midiAutoDJ.prevDeck;
    var next = 3 - prev;
    var bothPlaying = midiAutoDJ.isPlaying(1) && midiAutoDJ.isPlaying(2);

    if (bothPlaying && !midiAutoDJ.fading) {
        midiAutoDJ.startFade(prev, next);
    } else if (!bothPlaying && midiAutoDJ.fading) {
        midiAutoDJ.endFade();
        prev = midiAutoDJ.prevDeck;
        next = 3 - prev;
    }

    if (midiAutoDJ.fading) {
        midiAutoDJ.handleFade(prev, next);
    } else {
        midiAutoDJ.handleIdle(prev, next);
    }
};

// Decides which deck plays the old track ("prev"). Based on play state, not on play position:
// the position of the idle deck is moved by the phrase seek and must not influence the roles.
midiAutoDJ.updateRoles = function() {
    var play1 = midiAutoDJ.isPlaying(1);
    var play2 = midiAutoDJ.isPlaying(2);
    if (play1 && play2) {
        if (midiAutoDJ.prevDeck === 0) { // Script started in the middle of a fade
            var pos1 = midiAutoDJ.get(1, "playposition");
            var pos2 = midiAutoDJ.get(2, "playposition");
            midiAutoDJ.prevDeck = (pos1 >= pos2) ? 1 : 2;
        }
        // Otherwise keep the roles for the whole fade
    } else if (play1) {
        midiAutoDJ.prevDeck = 1;
    } else if (play2) {
        midiAutoDJ.prevDeck = 2;
    } else if (midiAutoDJ.prevDeck === 0) {
        midiAutoDJ.prevDeck = 1;
    }
};

// ---------------------------------------------------------------------------
// Tempo planning
// ---------------------------------------------------------------------------

// Decides between SYNC and plain FADE based on the RELATIVE tempo gap.
// g is the factor applied to the incoming file BPM so that it matches the outgoing BPM
// (1 = same time, 2 = incoming is half-time, 0.5 = incoming is double-time).
midiAutoDJ.planTransition = function(prev, next) {
    var prevBpm = midiAutoDJ.get(prev, "file_bpm");
    var nextBpm = midiAutoDJ.get(next, "file_bpm");
    var plan = {
        valid: false,
        sync: false,
        g: 1.0,
        pct: 0.0,
        prevBpm: prevBpm,
        nextBpm: nextBpm,
        nextAdj: nextBpm
    };
    if (!(prevBpm > 0) || !(nextBpm > 0)) {
        return plan; // Not analysed; plain fade, never write bpm
    }

    var factors = [1.0, 2.0, 0.5];
    var bestPct = Number.MAX_VALUE;
    var bestG = 1.0;
    for (var i = 0; i < factors.length; i++) {
        var pct = Math.abs(factors[i] * nextBpm - prevBpm) / prevBpm * 100.0;
        if (pct < bestPct) {
            bestPct = pct;
            bestG = factors[i];
        }
    }
    plan.valid = true;
    plan.g = bestG;
    plan.pct = bestPct;
    plan.sync = bestPct <= midiAutoDJ.pitchLimitPercent;
    plan.nextAdj = prevBpm / bestG; // BPM the incoming deck must show to match the outgoing deck
    return plan;
};

// ---------------------------------------------------------------------------
// IDLE: inspect the loaded track once, prepare the transition
// ---------------------------------------------------------------------------

// Identity of the two loaded tracks. A change means a new track was loaded.
midiAutoDJ.trackSignature = function(prev, next) {
    var sig = "";
    for (var i = 0; i < 2; i++) {
        var deck = (i === 0) ? prev : next;
        sig += deck + ":" + midiAutoDJ.get(deck, "track_samples") + ":" + midiAutoDJ.get(deck, "file_bpm") + "|";
    }
    return sig;
};

// The cues that feed the phrase seek. A change means the user edited a cue.
midiAutoDJ.cueSignature = function(prev, next) {
    return midiAutoDJ.get(prev, "outro_start_position") + ":" + midiAutoDJ.get(prev, "outro_end_position") + "|" +
           midiAutoDJ.get(next, "intro_start_position") + ":" + midiAutoDJ.get(next, "intro_end_position");
};

midiAutoDJ.handleIdle = function(prev, next) {
    var sig = midiAutoDJ.trackSignature(prev, next);
    if (sig !== midiAutoDJ.lastSig) { // New track loaded: wait until Mixxx has settled
        midiAutoDJ.lastSig = sig;
        midiAutoDJ.lastCueSig = midiAutoDJ.cueSignature(prev, next);
        midiAutoDJ.settleTicks = 0;
        midiAutoDJ.prepared = 0;
        midiAutoDJ.clearSeek();
        midiAutoDJ.seekDeck = 0; // Origin belongs to the previous track
        midiAutoDJ.seekOrigin = -1.0;
        midiAutoDJ.idlePos = -1.0;
        midiAutoDJ.manualPos = -1.0;
        return;
    }

    var cueSig = midiAutoDJ.cueSignature(prev, next);
    if (cueSig !== midiAutoDJ.lastCueSig) { // Cue edited: recompute, but keep a start position the user has set
        midiAutoDJ.lastCueSig = cueSig;
        midiAutoDJ.settleTicks = 0;
        midiAutoDJ.prepared = 0;
        midiAutoDJ.clearSeek();
        return;
    }

    if (!midiAutoDJ.prepared) {
        // Executed only once per refineDuration at most, to avoid overwhelming Mixxx
        if (midiAutoDJ.settleTicks * midiAutoDJ.sleepDuration < midiAutoDJ.refineDuration) {
            midiAutoDJ.settleTicks++;
            return;
        }
        midiAutoDJ.prepareTransition(prev, next);
        return;
    }

    midiAutoDJ.watchIdleDeck(next);
};

midiAutoDJ.prepareTransition = function(prev, next) {
    var plan = midiAutoDJ.planTransition(prev, next);
    midiAutoDJ.plan = plan;

    // Key advantage of trial and error: keeps code simple, does not mess with queue ordering.
    // The same pair is skipped only once: if Mixxx cannot skip (e.g. last track in the queue),
    // the script must not retry forever.
    if (midiAutoDJ.shouldSkip(prev, next, plan) && midiAutoDJ.lastSkipSig !== midiAutoDJ.lastSig) {
        midiAutoDJ.log("skip: bpm " + plan.prevBpm + " -> " + plan.nextBpm);
        midiAutoDJ.lastSkipSig = midiAutoDJ.lastSig;
        midiAutoDJ.doSkip();
        midiAutoDJ.settleTicks = 0; // Next inspection no sooner than refineDuration
        return;
    }

    // A re-inspection (cue edited) starts from where the deck was before the script moved it
    if (midiAutoDJ.manualPos < 0.0) {
        midiAutoDJ.revertSeek(next);
    }

    if (midiAutoDJ.adaptiveBpmSearch) {
        midiAutoDJ.currMaxBpmAdj = midiAutoDJ.maxBpmAdjustment / 4;
    }

    // Tempo preset of the idle deck. Always written, so a rate left over from the previous
    // track can never survive.
    if (plan.valid) {
        var presetBpm = plan.nextBpm;
        if (midiAutoDJ.bpmSync && midiAutoDJ.bpmSyncFade && plan.sync) {
            presetBpm = plan.nextAdj; // Start at the outgoing tempo; the fade ramps it back
        }
        midiAutoDJ.set(next, "bpm", presetBpm);
    } else {
        midiAutoDJ.set(next, "rate", 0.0); // Neutral rate; bpm is unknown
    }

    // The waiting deck stays neutral. Filter and bass are only touched while a transition runs,
    // so a deck that becomes audible without a proper fade (single track, manual start) sounds normal.
    midiAutoDJ.neutralizeDeck(next);

    // A start position chosen by the user wins over the phrase seek
    var target = -1.0;
    if (midiAutoDJ.manualPos < 0.0) {
        target = midiAutoDJ.computeSeekTarget(prev, next, plan);
    }
    if (target >= 0.0) {
        midiAutoDJ.applySeek(next, target);
    } else if (midiAutoDJ.manualPos < 0.0 && midiAutoDJ.idlePos < 0.0) {
        midiAutoDJ.idlePos = midiAutoDJ.get(next, "playposition"); // Baseline for detecting a manual change
    }

    midiAutoDJ.prepared = 1;
    midiAutoDJ.log("prepared deck " + next + ": sync=" + plan.sync + " gap=" + plan.pct.toFixed(1) +
                   "% seek=" + (target >= 0.0 ? target.toFixed(4) : "none") +
                   (midiAutoDJ.manualPos >= 0.0 ? " manual=" + midiAutoDJ.manualPos.toFixed(4) : ""));
};

midiAutoDJ.shouldSkip = function(prev, next, plan) {
    var skip = 0;
    if (plan.valid) {
        var diffBpm = Math.abs(plan.nextBpm - plan.prevBpm);
        var diffBpmDouble = 0; // diffBpm, with bpm of ONE track doubled
        // Note: Where appropriate, Mixxx will automatically match two beats to one.
        if (plan.nextBpm < plan.prevBpm) {
            diffBpmDouble = Math.abs(2 * plan.nextBpm - plan.prevBpm);
        } else {
            diffBpmDouble = Math.abs(2 * plan.prevBpm - plan.nextBpm);
        }
        if (diffBpm > midiAutoDJ.currMaxBpmAdj && diffBpmDouble > midiAutoDJ.currMaxBpmAdj) {
            skip = 1;
        }
    }
    if (midiAutoDJ.careAboutKey && !skip) {
        skip = midiAutoDJ.isKeyCompatible(prev, next) ? 0 : 1;
    }
    return skip;
};

// Harmonic mixing by key:
//   Mixxx internal numbering is based on Traditional key notation:
//   Major keys: C = 1, Db = 2, D = 3, Eb     = 4, E = 5, F = 6, F#/Gb= 7, G = 8, Ab = 9, A =10, Bb =11, B =12.
//   Minor keys: Cm=13, C#m=14, Dm=15, D#m/Ebm=16, Em=17, Fm=18, F#m  =19, Gm=20, G#m=21, Am=22, Bbm=23, Bm=24.
//   Compatible if either
//     1a difference is 0.0 (equal key)
//     1b difference corresponds to harmonic switch of tonality (major/minor at same position in circle of fifths)
//     2  both are of same tonality, and
//     2a difference corresponds to neighbours in the circle of fifths
//     2b difference corresponds to two  steps         clockwise in circle of fifths (energy mix)
//     2c difference corresponds to five steps counter-clockwise in circle of fifths (energy mix)
midiAutoDJ.isKeyCompatible = function(prev, next) {
    var prevKey = midiAutoDJ.get(prev, "key");
    var nextKey = midiAutoDJ.get(next, "key");
    var diffKey = Math.abs(prevKey - nextKey);
    var smallKey = Math.min(prevKey, nextKey);
    var largeKey = Math.max(prevKey, nextKey);

    if (diffKey === 0.0) { // 1a
        return true;
    }
    if (smallKey < 13 && largeKey > 12 &&                // 1b
        ((smallKey < 4 && diffKey === 21.0) ||
         (smallKey > 3 && diffKey === 9.0))) {
        return true;
    }
    if ((prevKey < 13 && nextKey < 13) || (prevKey > 12 && nextKey > 12)) { // 2
        if (diffKey === 5.0 || diffKey === 7.0 ||        // 2a
            diffKey === 2.0 || diffKey === 10.0 ||       // 2b
            diffKey === 1.0 || diffKey === 11.0) {       // 2c
            return true;
        }
    }
    return false;
};

midiAutoDJ.doSkip = function() {
    engine.setValue("[AutoDJ]", "skip_next", 1.0);
    engine.setValue("[AutoDJ]", "skip_next", 0.0); // Have to reset manually
    midiAutoDJ.skips++;
    if (midiAutoDJ.skipsTillSurrender > 0 && midiAutoDJ.skips >= midiAutoDJ.skipsTillSurrender) {
        midiAutoDJ.skips = 0;
        if (midiAutoDJ.adaptiveBpmSearch && midiAutoDJ.currMaxBpmAdj < midiAutoDJ.maxBpmAdjustment - 0.1) {
            // Subtracting 0.1 to account for potential rounding / float errors
            midiAutoDJ.currMaxBpmAdj += midiAutoDJ.maxBpmAdjustment / 4;
        }
        if (midiAutoDJ.shuffleAfterSkip) {
            engine.setValue("[AutoDJ]", "shuffle_playlist", 1.0);
            engine.setValue("[AutoDJ]", "shuffle_playlist", 0.0); // Have to reset manually
        }
    }
};

// ---------------------------------------------------------------------------
// Phrase matching (intro > outro: start the incoming track further into its intro)
// ---------------------------------------------------------------------------

// Returns the fractional play position for the incoming deck, or -1 if no seek is needed.
// All positions are in samples. Real durations scale with the playback rate, so the outro
// length is converted into incoming-track samples using the rate ratio of both decks.
midiAutoDJ.computeSeekTarget = function(prev, next, plan) {
    if (!midiAutoDJ.phraseSeek) {
        return -1.0;
    }
    var outroStart = midiAutoDJ.get(prev, "outro_start_position");
    var outroEndRaw = midiAutoDJ.get(prev, "outro_end_position");
    var prevTotal = midiAutoDJ.get(prev, "track_samples");
    var introStartRaw = midiAutoDJ.get(next, "intro_start_position");
    var introEnd = midiAutoDJ.get(next, "intro_end_position");
    var nextTotal = midiAutoDJ.get(next, "track_samples");

    if (!(outroStart > 0) || !(introEnd > 0) || !(prevTotal > 0) || !(nextTotal > 0)) {
        return -1.0; // Missing cue data
    }

    // Use the outro end cue if present (trailing silence would distort the length otherwise)
    var outroEnd = (outroEndRaw > outroStart) ? outroEndRaw : prevTotal;
    var introBegin = (introStartRaw > 0) ? introStartRaw : 0; // Mixxx starts the track here
    var outroSamples = outroEnd - outroStart;

    var ratePrev = midiAutoDJ.get(prev, "rate_ratio");
    if (!(ratePrev > 0)) {
        ratePrev = 1.0;
    }
    var rateNext = 1.0;
    if (midiAutoDJ.bpmSync && plan.valid && plan.sync) {
        if (midiAutoDJ.bpmSyncFade) {
            rateNext = plan.nextAdj / plan.nextBpm; // Incoming starts at the outgoing tempo
        } else {
            ratePrev = ratePrev * (plan.g * plan.nextBpm) / plan.prevBpm; // Outgoing is pulled to the incoming tempo
        }
    }

    // Real time equality: (introEnd - start) / rateNext == outroSamples / ratePrev
    var startSamples = introEnd - outroSamples * rateNext / ratePrev;
    if (startSamples <= introBegin) {
        return -1.0; // Intro is not longer than the outro; Mixxx aligns this case itself
    }
    var target = startSamples / nextTotal;
    if (target >= 0.9) {
        return -1.0; // Implausible, ignore
    }
    return target;
};

midiAutoDJ.applySeek = function(next, target) {
    midiAutoDJ.seekOrigin = midiAutoDJ.get(next, "playposition");
    midiAutoDJ.seekDeck = next;
    midiAutoDJ.set(next, "playposition", target);
    midiAutoDJ.seekTarget = target;
    midiAutoDJ.idlePos = target;
    midiAutoDJ.seekPending = midiAutoDJ.snapSeekToBeat ? 1 : 0;
    midiAutoDJ.seekRetries = 0;
    midiAutoDJ.seekAge = 0;
};

// Puts a deck back to where it stood before the script's phrase seek, unless it is playing or the
// user has chosen a position. Does nothing for a deck the script has not moved.
midiAutoDJ.revertSeek = function(deck) {
    if (deck > 0 && deck === midiAutoDJ.seekDeck && midiAutoDJ.seekOrigin >= 0.0 &&
        midiAutoDJ.manualPos < 0.0 && !midiAutoDJ.isPlaying(deck)) {
        midiAutoDJ.set(deck, "playposition", midiAutoDJ.seekOrigin);
        midiAutoDJ.idlePos = midiAutoDJ.seekOrigin;
    }
    midiAutoDJ.seekDeck = 0;
    midiAutoDJ.seekOrigin = -1.0;
};

// Watches the waiting deck (once per tick, only while it is stopped):
//  1. beat snap of the phrase seek (one tick after the seek, when the beat controls have been updated),
//  2. a short settle window in which Mixxx may still move the deck back (limited retries),
//  3. afterwards every change of the position is a decision of the user. It is remembered and wins:
//     no further script seek, and it is restored if Mixxx moves the deck when the transition starts.
midiAutoDJ.watchIdleDeck = function(next) {
    if (midiAutoDJ.isPlaying(next)) {
        return;
    }
    var total = midiAutoDJ.get(next, "track_samples");
    if (!(total > 0)) {
        return;
    }
    var duration = midiAutoDJ.get(next, "duration");

    if (midiAutoDJ.seekPending) {
        midiAutoDJ.seekPending = 0;
        var beat = midiAutoDJ.get(next, "beat_closest");
        if (beat > 0 && Math.abs(beat / total - midiAutoDJ.seekTarget) * duration < 2.0) { // Sanity check
            var snapped = beat / total;
            midiAutoDJ.set(next, "playposition", snapped);
            midiAutoDJ.seekTarget = snapped;
            midiAutoDJ.idlePos = snapped;
            midiAutoDJ.log("seek snapped to beat: " + snapped.toFixed(4));
        }
        return;
    }

    if (midiAutoDJ.seekTarget >= 0.0) {
        midiAutoDJ.seekAge++;
    }

    var pos = midiAutoDJ.get(next, "playposition");
    if (midiAutoDJ.idlePos < 0.0 || Math.abs(pos - midiAutoDJ.idlePos) * duration <= 0.5) {
        return; // Unchanged
    }

    if (midiAutoDJ.seekTarget >= 0.0 && midiAutoDJ.seekAge <= 3 && midiAutoDJ.seekRetries < 3) {
        midiAutoDJ.seekRetries++; // Mixxx moved the deck right after our seek: set it again
        midiAutoDJ.set(next, "playposition", midiAutoDJ.seekTarget);
        midiAutoDJ.log("seek re-applied (" + midiAutoDJ.seekRetries + ")");
        return;
    }

    midiAutoDJ.manualPos = pos;
    midiAutoDJ.idlePos = pos;
    midiAutoDJ.seekTarget = -1.0; // The script's own seek is void from now on
    midiAutoDJ.seekPending = 0;
    midiAutoDJ.log("manual start position on deck " + next + ": " + pos.toFixed(4));
};

// Called the instant a deck starts playing. If the user chose the start position of the waiting
// deck and Mixxx has moved it while starting, put it back at once, before it becomes audible.
midiAutoDJ.onPlay = function(value, group, control) {
    control = 0; // Satisfy JSHint, but keep Mixxx function signature
    if (!value || !midiAutoDJ.sleepTimer || midiAutoDJ.fading) {
        return;
    }
    var deck = (group === midiAutoDJ.group(1)) ? 1 : 2;
    if (deck === midiAutoDJ.prevDeck || !midiAutoDJ.isPlaying(midiAutoDJ.prevDeck)) {
        return; // Not the incoming deck of a transition
    }
    midiAutoDJ.restoreStart(deck);
};

// Brings the incoming deck to the position the user has chosen (or, without a user choice, to
// the phrase seek target if Mixxx left it behind that).
midiAutoDJ.restoreStart = function(next) {
    var pos = midiAutoDJ.get(next, "playposition");
    var duration = midiAutoDJ.get(next, "duration");
    if (midiAutoDJ.manualPos >= 0.0) {
        if (Math.abs(pos - midiAutoDJ.manualPos) * duration > 0.05) {
            midiAutoDJ.set(next, "playposition", midiAutoDJ.manualPos);
            midiAutoDJ.log("user start position restored: " + pos.toFixed(4) + " -> " + midiAutoDJ.manualPos.toFixed(4));
        }
    } else if (midiAutoDJ.seekTarget >= 0.0 && (midiAutoDJ.seekTarget - pos) * duration > 1.0) {
        midiAutoDJ.set(next, "playposition", midiAutoDJ.seekTarget);
        midiAutoDJ.log("seek re-applied at transition start: " + pos.toFixed(4) + " -> " + midiAutoDJ.seekTarget.toFixed(4));
    }
};

// ---------------------------------------------------------------------------
// FADING
// ---------------------------------------------------------------------------

midiAutoDJ.startFade = function(prev, next) {
    midiAutoDJ.fading = 1;
    midiAutoDJ.fadeProgress = 0.0;
    midiAutoDJ.syncing = 0;
    midiAutoDJ.syncDone = 0;
    midiAutoDJ.plan = midiAutoDJ.planTransition(prev, next);

    // Mixxx may reposition the incoming deck when it starts it. The play connection has already
    // corrected that in most cases; this is the safety net, right at the start where it is still quiet.
    midiAutoDJ.restoreStart(next);
    midiAutoDJ.clearSeek();
    midiAutoDJ.manualPos = -1.0;
    midiAutoDJ.seekDeck = 0; // The incoming deck keeps its position, nothing to undo any more
    midiAutoDJ.seekOrigin = -1.0;
    midiAutoDJ.setStatus(2);
    midiAutoDJ.log("fade start: " + prev + " -> " + next + ", sync=" + midiAutoDJ.plan.sync);
};

// One deck has stopped: roles were already updated, prevDeck is the surviving deck.
midiAutoDJ.endFade = function() {
    var survivor = midiAutoDJ.prevDeck;
    var other = 3 - survivor;
    midiAutoDJ.fading = 0;
    midiAutoDJ.fadeProgress = 0.0;
    midiAutoDJ.syncing = 0;
    midiAutoDJ.syncDone = 0;

    // Avoid time stretching indefinitely due to an ever so slight residual offset in BPM float
    midiAutoDJ.disableSync();
    if (midiAutoDJ.bpmSyncFade) {
        var fileBpm = midiAutoDJ.get(survivor, "file_bpm");
        if (fileBpm > 0) {
            midiAutoDJ.set(survivor, "bpm", fileBpm);
        }
    }

    // Filter and bass of BOTH decks are always restored after a mix, even if the queue is empty.
    // The outgoing deck would otherwise keep its low-pass / cut bass for its next use.
    midiAutoDJ.neutralizeDeck(survivor);
    midiAutoDJ.neutralizeDeck(other);

    // Force a fresh inspection of whatever Mixxx loads into the free deck next
    midiAutoDJ.lastSig = "";
    midiAutoDJ.prepared = 0;
    midiAutoDJ.settleTicks = 0;
    midiAutoDJ.setStatus(1);
    midiAutoDJ.log("fade end, deck " + survivor + " plays alone");
};

midiAutoDJ.handleFade = function(prev, next) {
    var progress = midiAutoDJ.readProgress(next);
    if (midiAutoDJ.hardCutAtIntroEnd) {
        midiAutoDJ.applyHardCut(next);
        progress = midiAutoDJ.fadeProgress;
    }
    midiAutoDJ.applyBassCut(prev, next, progress);
    midiAutoDJ.updateSync(prev, next, progress);
    midiAutoDJ.updateKey(prev, next, progress);
    midiAutoDJ.updateQuickEffects(prev, next, progress);
};

// Crossfade progress 0.0 .. 1.0 from the crossfader position. Latched, so it never moves
// backwards within one fade (guards against other writers on the crossfader).
midiAutoDJ.readProgress = function(next) {
    var progress = (engine.getValue("[Master]", "crossfader") + 1.0) / 2.0; // 0.0 .. 1.0
    if (next === 1) {
        progress = 1.0 - progress;
    }
    if (progress > midiAutoDJ.fadeProgress) {
        midiAutoDJ.fadeProgress = progress;
    }
    return midiAutoDJ.fadeProgress;
};

// Optional: force the crossfader to the incoming deck as soon as its intro has ended.
midiAutoDJ.applyHardCut = function(next) {
    var introEnd = midiAutoDJ.get(next, "intro_end_position");
    var total = midiAutoDJ.get(next, "track_samples");
    if (introEnd > 0 && total > 0 && midiAutoDJ.get(next, "playposition") > introEnd / total) {
        engine.setValue("[Master]", "crossfader", (next === 1) ? -1.0 : 1.0);
        midiAutoDJ.fadeProgress = 1.0;
    }
};

midiAutoDJ.applyBassCut = function(prev, next, progress) {
    if (!midiAutoDJ.bassCut) {
        return;
    }
    var span = Math.max(0.01, midiAutoDJ.bassCutEnd - midiAutoDJ.bassCutStart);
    var t = midiAutoDJ.clamp((progress - midiAutoDJ.bassCutStart) / span, 0.0, 1.0);
    midiAutoDJ.set(prev, "filterLow", 1.0 - t);
    if (midiAutoDJ.bassCutIncoming) {
        midiAutoDJ.set(next, "filterLow", t);
    }
};

midiAutoDJ.updateSync = function(prev, next, progress) {
    var plan = midiAutoDJ.plan;
    if (!midiAutoDJ.bpmSync || !plan || !plan.valid || !plan.sync) {
        return;
    }

    // Note: In order to get BPM to sync, but not key, and to get beats aligned nicely,
    //       sync_mode is set explicitly: follower first, then leader (Mixxx would sanity-adjust
    //       it too late otherwise). syncing/syncDone make sure this happens only once per fade.
    if (progress > midiAutoDJ.releaseSyncAt && midiAutoDJ.syncing) {
        // Beat phases should be synchronised by now, so let's release the lock again
        midiAutoDJ.syncing = 0;
        midiAutoDJ.syncDone = 1;
        midiAutoDJ.disableSync();
        midiAutoDJ.log("sync released at progress " + progress.toFixed(2));
    } else if (progress < midiAutoDJ.releaseSyncAt && !midiAutoDJ.syncing && !midiAutoDJ.syncDone) {
        if (midiAutoDJ.bpmSyncFade) {
            midiAutoDJ.syncing = 1;
            midiAutoDJ.set(next, "sync_mode", 1.0);
            midiAutoDJ.set(prev, "sync_mode", 2.0);
            midiAutoDJ.set(next, "sync_enabled", 1.0);
            midiAutoDJ.log("sync engaged (slow ramp)");
        } else if (midiAutoDJ.get(prev, "beat_active")) { // Beat synchronise this case, sounds less harsh
            midiAutoDJ.syncing = 1;
            midiAutoDJ.set(prev, "sync_mode", 1.0);
            midiAutoDJ.set(next, "sync_mode", 2.0);
            midiAutoDJ.set(prev, "sync_enabled", 1.0);
            midiAutoDJ.log("sync engaged (abrupt)");
        }
    }

    if (midiAutoDJ.bpmSyncFade && midiAutoDJ.syncing) {
        // This is not linear; incremental adjustments start and end slowly.
        // The outgoing deck ramps towards the incoming tempo, the incoming deck follows it.
        var current = midiAutoDJ.get(prev, "bpm");
        var target = plan.g * plan.nextBpm; // Incoming tempo in the beat domain of the outgoing track
        midiAutoDJ.set(prev, "bpm", current + 0.25 * progress * (target - current));
    }
};

midiAutoDJ.updateKey = function(prev, next, progress) {
    // Delay key adjustment until past 75% of fading.
    if (midiAutoDJ.adjustKey && progress > 0.75 && midiAutoDJ.get(prev, "beat_active")) {
        midiAutoDJ.set(prev, "key", midiAutoDJ.get(next, "key")); // Mixxx handles the details
    }
};

midiAutoDJ.updateQuickEffects = function(prev, next, progress) {
    if (!midiAutoDJ.fadeQuickEffect) {
        return;
    }
    // Two decks playing with the crossfader still on the old deck is not a transition (e.g. the user
    // started the waiting deck by hand): leave the filters alone until the crossfader actually moves.
    if (progress < 0.005) {
        return;
    }
    // Non-reversed: outgoing 0.5 -> 0.5 - range/2, incoming 0.5 + range/2 -> 0.5
    // Reversed:     outgoing 0.5 -> 0.5 + range/2, incoming 0.5 - range/2 -> 0.5
    var dir = midiAutoDJ.reverseQuickEffect ? -1.0 : 1.0;
    var half = midiAutoDJ.fadeRange / 2.0;
    // A deck whose Quick Effect button the user has switched off is left alone
    if (midiAutoDJ.quickEffectOn(prev)) {
        engine.setValue(midiAutoDJ.quickEffectGroup(prev), "super1", 0.5 - dir * half * progress);
    }
    if (midiAutoDJ.quickEffectOn(next)) {
        engine.setValue(midiAutoDJ.quickEffectGroup(next), "super1", 0.5 + dir * half * (1.0 - progress));
    }
};
