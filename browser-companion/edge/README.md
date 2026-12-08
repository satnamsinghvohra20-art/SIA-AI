# SIA Companion

This browser extension connects the signed-in SIA page to the browser companion. Before a browser task, it searches for an already-open tab for the requested site and focuses/reuses it; if that site is not open, it creates a new tab. WhatsApp tasks reuse an existing WhatsApp Web tab, or open one when none exists. Other tabs are left alone.

## Supported browsers

The Chromium build works in Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, and other Chromium based browsers that support Manifest V3 extensions. Use the Firefox package variant with Firefox. Safari requires a separately signed Safari Web Extension package and is not included.

## Install in Chrome, Edge, Brave, Opera, Vivaldi, or Arc

1. Extract this folder to a permanent location on your PC.
2. Open the browser's extensions page (`chrome://extensions` in Chrome, `edge://extensions` in Edge, or the equivalent in your browser).
3. Enable Developer mode, choose Load unpacked, and select this folder.
4. Open the SIA Railway site in that browser and sign in. Reload SIA after installing.
5. Keep the SIA page open and sign in to WhatsApp Web once in the same browser profile.

## Install in Firefox

1. Extract `SIA-Firefox-Companion.zip` to a permanent folder.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on** and select the extracted folder's `manifest.json`.
4. Open SIA and WhatsApp Web in the same Firefox profile and sign in to both.

Firefox removes temporary add-ons when it restarts. A signed Firefox Add-ons release is needed for permanent installation.

The companion gets a short-lived pairing code from the authenticated SIA page. It does not store the SIA password or a long-lived pairing token. The extension communicates only with SIA's listed hosted URLs and WhatsApp Web.

## Android companion

The extension popup displays the SIA session ID and has a copy button. Paste that ID into the Android Sia Companion's Session ID field so both companions are bound to the same chat. Set the server address to wss://sia-production-b745073e.up.railway.app and enter the server's ANDROID_PAIR_TOKEN. Grant the Sia Companion accessibility permission and keep its foreground service running.

## Sending and verification

SIA sends only in response to an explicit send request. The companion checks that the recipient is found, that the message field is clear, and that the exact text appears in the outgoing conversation after Send. If it cannot verify the result, it reports an error instead of claiming success.

