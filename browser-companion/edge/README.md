# SIA Edge Companion

This Edge extension connects the signed-in SIA page to the user's existing WhatsApp Web session. It uses an existing WhatsApp tab when one is open. If WhatsApp is not open, it temporarily reuses an already-open non-SIA tab and restores that tab when the task finishes. It never creates a new tab.

## Install in Edge

1. Extract this folder to a permanent location on your PC.
2. Open edge://extensions.
3. Enable Developer mode, choose Load unpacked, and select this folder.
4. Open the SIA Railway site in Edge and sign in. Reload SIA after installing.
5. Keep the SIA page open and sign in to WhatsApp Web once in the same Edge profile.

The companion gets a short-lived pairing code from the authenticated SIA page. It does not store the SIA password or a long-lived pairing token.

## Android companion

The extension popup displays the SIA session ID and has a copy button. Paste that ID into the Android Sia Companion's Session ID field so both companions are bound to the same chat. Set the server address to wss://sia-production-b745073e.up.railway.app and enter the server's ANDROID_PAIR_TOKEN. Grant the Sia Companion accessibility permission and keep its foreground service running.

## Sending and verification

SIA sends only in response to an explicit send request. The companion checks that the recipient is found, that the message field is clear, and that the exact text appears in the outgoing conversation after Send. If it cannot verify the result, it reports an error instead of claiming success.

