# SIA Companion

## YouTube playback in 1.5.13

Reload the unpacked companion after updating. On www.youtube.com, open the SIA Companion popup and choose **Allow this site for SIA**. You can revoke it from the same popup. Ask SIA to play a specific video on YouTube. SIA reuses a matching tab, checks titles and channels, and verifies that the selected video advances outside an ad. If the title doesn't match, playback is blocked, or you change the active search, check the tab before retrying. A more specific title ending in “video”, “song” or “track” can refine a recent request in the same chat.

This browser extension connects the signed-in SIA page to the browser companion. Before a browser task, it searches for an already-open tab for the requested site and focuses/reuses it; if that site is not open, it creates a new tab. WhatsApp tasks reuse an existing WhatsApp Web tab, or open one when none exists. Other tabs are left alone. It can also read visible page listings and interact with visible browser controls after you approve access to that specific site in the extension popup.

SIA can search WhatsApp Web for a spoken contact name. Only a match or ambiguity result goes back to SIA. In Customer follow-up, **Send WhatsApp** is the final send action. Explicit typed WhatsApp commands can also send directly. Voice requests still require review. For a phone number, the companion verifies the full number in the active chat title or in the saved contact's **Contact info** panel. A name alone, a partial number, the URL, and messages in the chat cannot establish a match. SIA checks the recipient again before Send and looks for the complete outgoing message and sent status afterward.

## Supported browsers

The Chromium package uses a Manifest V3 service worker and is intended for Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, and other Chromium based browsers that support Manifest V3 extensions. The Firefox folder is a separate Manifest V3 package. Automated checks verify both manifests and referenced files. Live number lookup was tested in Edge with WhatsApp Web in English. Other browsers and languages still need live verification. Safari requires a separately signed Safari Web Extension package and is not included.

## Install in Chrome, Edge, Brave, Opera, Vivaldi, or Arc

1. Keep the `browser-companion/edge` folder from this repository in a permanent location on your PC.
2. Open the browser's extensions page (`chrome://extensions` in Chrome, `edge://extensions` in Edge, or the equivalent in your browser).
3. Enable Developer mode, choose Load unpacked, and select this folder.
4. Open the SIA Railway site in that browser and sign in. Reload SIA after installing.
5. Keep the SIA page open and sign in to WhatsApp Web once in the same browser profile.
6. For page-reading or browser-control tasks, open the SIA Companion popup while the target site is active and choose **Allow this site for SIA**. Access is optional and granted separately for each site. The companion sends visible page text needed for the task to your SIA hosted service; it does not collect values typed into form fields.

## Update an existing installation

Download or pull the latest repository files into the same permanent folder selected during installation, then open the browser extensions page and click **Reload** on SIA Companion. If the folder location changed, remove the old unpacked extension and load the updated `browser-companion/edge` folder. Open the companion popup to check its version and connection. Use **Reconnect to SIA** if needed.

## Install in Firefox

1. Keep the `browser-companion/firefox` folder from this repository in a permanent location on your PC.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on** and select `browser-companion/firefox/manifest.json`.
4. Open SIA and WhatsApp Web in the same Firefox profile and sign in to both.
5. For page-reading or browser-control tasks, open the companion popup on the target site and approve access for that site. Visible page text needed for the task is sent to SIA's hosted service; form-field values are not collected.

The Firefox package contains its own background worker and content scripts. Firefox removes temporary add-ons when it restarts; a signed Firefox Add-ons release is needed for permanent installation. Safari requires a separately signed Safari Web Extension package and is not included.

The companion gets a short-lived pairing code from the authenticated SIA page. It does not store the SIA password or a long-lived pairing token. It accesses retailer pages only after you approve the active site in the popup; it sends visible page text needed for the task to SIA's hosted service.

The **service worker (Inactive)** label alone does not confirm whether the companion is connected. Check the status in the companion popup. The SIA page checks its paired session every 10 seconds. If the extension loses the connection, the page and popup can reconnect inside the existing tab.

Version 1.5.12 attaches the current helper to open tabs without requesting a page refresh. It accepts international numbers with a country code, including a `00` prefix, and ten-digit Indian mobiles with an optional trunk prefix. In chat, separate the number and message with a colon, especially if the message starts with digits.

Use a command such as `Send WhatsApp message to Sam Lee: I'll be there at 6.` or `Send WhatsApp message to +1 202 555 0123: 2 tickets confirmed.` These are examples. For contacts with the same displayed name, use the full number. SIA checks the open conversation and leaves an existing draft intact.

For a number, SIA checks the active chat first, then recent chats and **New chat** in the existing WhatsApp tab. If it cannot find a unique candidate in the directory, an explicit send may fall back to opening WhatsApp's direct-number address in that tab. This navigation can load the page again. A failed identity check or existing draft stops the request. SIA opens a new WhatsApp tab only if none exists. A browser may restore a discarded tab when activated.

### Check a recipient or a past message

Open SIA Companion while WhatsApp Web is active. Enter the saved name or full number with the country code.

- **Check chat** compares the open direct chat locally. It can open Contact info to read the number.
- **Find chat** can search WhatsApp and switch to the matching conversation in the same tab. It does not use the direct-link fallback.
- **Check receipts** checks up to 20 loaded outgoing messages in the open conversation. Enter exact text to count matching messages and their receipt marks. An empty result can mean the message is outside the loaded history. A sent mark alone does not prove delivery or reading.

These checks leave the message box untouched. The receipt check returns counts locally. If SIA reports an uncertain send, check the chat before retrying to avoid a duplicate.

## Android companion

The extension popup displays the SIA session ID and has a copy button. Paste that ID into the Android Sia Companion's Session ID field so both companions are bound to the same chat. Set the server address to wss://sia-production-b745073e.up.railway.app and enter the server's ANDROID_PAIR_TOKEN. Grant the Sia Companion accessibility permission and keep its foreground service running.

## Sending and verification

SIA sends only in response to an explicit send request. The companion checks that the recipient is found, that the message field is clear, and that the exact text appears in the outgoing conversation after Send. If it cannot verify the result, it reports an error instead of claiming success.

