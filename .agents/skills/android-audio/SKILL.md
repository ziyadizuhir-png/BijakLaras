---
name: android-audio
description: Repair or evaluate Capacitor Android audio, focus, routes, media session, playback and performance without disturbing DSP.
---
# Android audio
Inspect AudioGuardPlugin.java, src/native/audioGuard.ts, src/audio/mediaSession.ts, audioEngine.ts and appStore.tsx before touching audio.
- One focus request per session, deduplicate concurrent requests, invalidate stale callbacks; maintain true loss and unplug safety. Do not restore the silent secondary HTMLAudioElement on Android. Respect focus denial and OS media controls. Do not assume every focus loss means another app.
- Keep audio worklet and existing shared post-EQ routing. Keep web fallback independent; do not add native dependencies without measured benefit.
- Investigate current active route, SDK, device change, audio context state, source position, sample-rate mismatch and lifecycle. Use local bug log or user-provided logs; reproduce before changing.
- Test normal playback, rapid play/pause, seek/track switches, transient/permanent focus loss, stale callbacks, DAC disconnect/reconnect, Bluetooth/speaker, sweep, screen transitions, Android Share. Check actual device separately from mock bridge.
- Profile memory/CPU/latency before optimizing. Avoid keeping all large decoded songs in memory. Retain streamed reference-track storage, mirror and share compatibility.
