# SIA Companion

This browser extension connects the signed-in SIA page to the browser companion. Before a browser task, it searches for an already-open tab for the requested site and focuses/reuses it; if that site is not open, it creates a new tab. WhatsApp tasks reuse an existing WhatsApp Web tab, or open one when none exists. Other tabs are left alone. It can also read visible page listings and interact with visible browser controls after you approve access to that specific site in the extension popup.

SIA can search WhatsApp Web for a spoken contact name. Only a match or ambiguity result goes back to SIA. In Customer follow-up, **Send WhatsApp** is the final send action. Explicit typed WhatsApp commands can also send directly. Voice requests still require review. The companion checks the visible chat title and the entire outgoing text. A phone number must match in full, even when WhatsApp adds the self-chat label “(You)”. Use the exact saved contact name if the chat title only shows a name.

## Supported browsers

The Chromium package uses a Manifest V3 service worker and is intended for Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, and other Chromium based browsers that support Manifest V3 extensions. The Firefox folder is a separate Manifest V3 package. Automated checks verify each manifest and all referenced files; an installed live-browser smoke test has not been performed in this checkout. Safari requires a separately signed Safari Web Extension package and is not included.

## Install in Chrome, Edge, Brave, Opera, Vivaldi, or Arc

1. Keep the `browser-companion/edge` folder from this repository in a permanent location on your PC.
2. Open the browser's extensions page (`chrome://extensions` in Chrome, `edge://extensions` in Edge, or the equivalent in your browser).
3. Enable Developer mode, choose Load unpacked, and select this folder.
4. Open the SIA Railway site in that browser and sign in. Reload SIA after installing.
5. Keep the SIA page open and sign in to WhatsApp Web once in the same browser profile.
6. For page-reading or browser-control tasks, open the SIA Companion popup while the target site is active and choose **Allow this site for SIA**. Access is optional and granted separately for each site. The companion sends visible page text needed for the task to your SIA hosted service; it does not collect values typed into form fields.

## Update an existing installation

Download or pull the latest repository files into the same permanent folder selected during installation, then open the browser extensions page and click **Reload** on SIA Companion. If the folder location changed, remove the old unpacked extension and load the updated `browser-companion/edge` folder. Reload the open SIA tab afterward so it reconnects using the updated companion.

## Install in Firefox

1. Keep the `browser-companion/firefox` folder from this repository in a permanent location on your PC.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on** and select `browser-companion/firefox/manifest.json`.
4. Open SIA and WhatsApp Web in the same Firefox profile and sign in to both.
5. For page-reading or browser-control tasks, open the companion popup on the target site and approve access for that site. Visible page text needed for the task is sent to SIA's hosted service; form-field values are not collected.

The Firefox package contains its own background worker and content scripts. Firefox removes temporary add-ons when it restarts; a signed Firefox Add-ons release is needed for permanent installation. Safari requires a separately signed Safari Web Extension package and is not included.

The companion gets a short-lived pairing code from the authenticated SIA page. It does not store the SIA password or a long-lived pairing token. It accesses retailer pages only after you approve the active site in the popup; it sends visible page text needed for the task to SIA's hosted service.

The **service worker (Inactive)** label alone does not confirm whether the companion is connected. Check the status in the companion popup. The SIA page checks its paired session every 10 seconds. If the extension loses the connection, the page and popup can reconnect inside the existing tab.

After updating the unpacked files, click **Reload** on the extension. Version 1.5.5 displays its loaded version in the popup and verifies that WhatsApp's page helper matches. If the page helper is stale, the companion refreshes only the existing WhatsApp tab after confirming that the message composer is empty; it leaves the tab untouched if a draft exists or its state cannot be checked. Phone numbers are normalized before routing, including international punctuation, `00` prefixes, ten-digit Indian mobiles and Indian trunk-prefixed mobiles. Numbers always use direct-number handling and never fall back to a contact-name search. The existing WhatsApp tab is reused; it only navigates when the requested number is not already the active chat. A new tab opens only if WhatsApp Web is absent. A browser may still restore a discarded tab when activated.

## Android companion

The extension popup displays the SIA session ID and has a copy button. Paste that ID into the Android Sia Companion's Session ID field so both companions are bound to the same chat. Set the server address to wss://sia-production-b745073e.up.railway.app and enter the server's ANDROID_PAIR_TOKEN. Grant the Sia Companion accessibility permission and keep its foreground service running.

## Sending and verification

SIA sends only in response to an explicit send request. The companion checks that the recipient is found, that the message field is clear, and that the exact text appears in the outgoing conversation after Send. If it cannot verify the result, it reports an error instead of claiming success.

