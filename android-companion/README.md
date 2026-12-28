# Sia Companion (Android)

Lets Sia control this phone by voice — tap, swipe, type, open apps, read
the screen, in ANY app — via Android's Accessibility Service (the same
mechanism TalkBack uses), not per-app APIs. Runs as a background service
so it stays connected while you're not looking at it.

Companion **1.1.1 (version code 3)** sends its pairing credential in an
authorization header over a secure connection. Update the server first.
The server also accepts the previous app's URL token during the transition.
If the server rejects pairing, correct the settings and tap Save & Connect.

Version **1.1.0 (version code 2)** added editability metadata to
screen reads. SIA uses that metadata to tell a sent message from text still
left in the message composer. Rebuild and install this version before using
Android WhatsApp or Instagram send verification; older companions can still
perform taps and typing, but SIA will report their send result as unverified.

## Build it

1. Open the `android-companion/` folder in **Android Studio** with a JDK 17
   runtime and Android SDK installed. Let Gradle sync.
2. Plug in your phone (USB debugging on) or use an emulator, then choose
   **Build > Build Bundle(s) / APK(s) > Build APK(s)** to create an installable
   debug APK. To build from a terminal, run `gradlew.bat assembleDebug` on
   Windows or `./gradlew assembleDebug` on macOS/Linux.
3. Install `app/build/outputs/apk/debug/app-debug.apk` on the phone and enable
   its Accessibility Service again if Android asks.

There's no server-side build step needed for this — it's a normal Android
app project, just handed to you pre-wired for Sia instead of starting from
a blank template.

## Pair it with your Sia server

1. On the server machine, set `ANDROID_PAIR_TOKEN` in `.env` to any long
   random string, then restart `npm start`.
2. Use the secure HTTPS or WSS address of your own SIA deployment.
   A self-hosted server needs TLS with a certificate trusted by the phone.
3. Enter that base address without query parameters. Paste the pairing
   token in its own field. Match the session ID to the browser session
   for web tasks or to `VOICE_SESSION_ID` (default `voice-loop`) for the
   standalone voice service.
4. Tap **"1. Open Accessibility Settings"** → find **Sia Companion** →
   turn it on → accept the permission dialog. This step can't be done
   from inside the app itself; Android requires you to do it from
   Settings directly, on purpose.
5. Tap **"2. Save & Connect"**. You should see a persistent notification
   ("Sia Companion active") — that means the phone is now reachable.
6. Also turn off battery optimization for the app (Settings > Apps > Sia
   Companion > Battery > Unrestricted) or Android will eventually kill
   the background connection to save power.

## Try it

From the desktop chat UI's Device Control panel, or from the voice loop,
say/type something like: *"open WhatsApp on my phone and read the
screen"* — that routes to `mobile_open_app` + `mobile_read_screen`, both
executed on the paired phone.

## Security notes

- The pair token in `.env` is the only thing standing between "your
  phone" and "anyone who can reach that port." Keep it private, and put
  the server behind a real firewall/VPN before using this off your home
  network.
- Every gesture/type/tap command from the model is still gated by the
  same risky-action confirmation flow as desktop control — nothing here
  bypasses that.
- `QUERY_ALL_PACKAGES` is required to open apps by name; Google Play has
  extra review for this permission if you ever publish rather than
  side-load this app. For personal use (sideloaded via Android Studio),
  it's a non-issue.
