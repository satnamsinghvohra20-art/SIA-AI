# SIA Companion

## Reading page titles in 1.5.23

The companion can read a visible title while the page body is still arriving
when the browser confirms a successful HTTP response. Linked clicks and
typing still wait for loading to finish. Reload an unpacked extension once
after updating its files.

## Connection recovery in 1.5.22

If a pairing request or a connection check stops responding, the companion
tries to reconnect in the same SIA tab. It never repeats a task to do this.
For an unpacked installation, reload the extension once after updating its files.

## YouTube search in 1.5.21

When YouTube reformats spaces or refreshes its theme during loading, SIA rechecks the same search in the same tab until the normal page deadline. It stops if the search, filters or site change. Once the page opens, follow-up commands still require that exact tab and address.

## Opening websites in 1.5.19

On permitted sites, SIA checks for browser and HTTP errors while opening a page. A page titled “Client Challenge” has a few seconds to finish verification on its own. If verification stays pending or the page fails, SIA reports the failed step and stops before later actions. Reload the extension once to apply this update. No new permissions are needed.

## Repeated searches in 1.5.18

Reload the extension once. Repeating a YouTube search reuses its results even when YouTube rewrites spaces in the URL. A different query or filter still navigates to the new results. No new permissions are needed.

## Page checks in 1.5.17

Reload the extension once. No site permissions changed. SIA can read a visible title on a permitted page while background resources are still loading. A linked step stops if the browser reports an HTTP error page. To inspect such a page yourself, ask for its title separately.

### Verify a fresh conversation in an isolated browser

Use a local browser that supports loading unpacked extensions in headless mode. For example, in PowerShell with Edge installed in the usual location, run these lines from the repository root.

```powershell
$env:CHROME_PATH = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
npm run smoke:browser -- --companion
```

The test uses a temporary profile and a temporary local SIA server. It adapts the companion's allowed SIA address to that server and limits the test manifest to the sites under test. It opens a real Project Gutenberg page in another window, runs five steps, checks tab reuse and verifies the first chat after reload. It does not use your signed-in account or physical microphone.

Append `--matrix` to include 22 more public websites. The test checks the requested URL and the actual page title against SIA's answer. A site refusal, redirect outside the expected destination, timeout or mismatch fails that check. These optional checks need internet access.

To check generated English speech on Windows, use `npm run smoke:browser -- --companion --pc-voice --site-search`. This opens a public YouTube search in the temporary browser. It checks the query, title, tab reuse and chat restoration for Sia Live, the chat mic and Device Control. It does not play a video.

## Multi-window tasks in 1.5.16

Reload the unpacked extension once after updating. You can leave the SIA and WhatsApp tabs open. No additional permission is needed.

Try “Open Wikipedia then scroll down then read the title of the current browser page”. If Wikipedia is open in a different window, SIA brings that window forward. Keep the page active until the task ends. If the active tab or address changes, SIA stops the linked action. A standalone request such as “Read the title of the current browser page” still uses your current tab.

If the page cannot scroll farther, SIA reports that the page did not move. Some websites use a separate scrolling panel.

## Visible table reads in 1.5.15

After you reload the extension, try “Open https://www.gutenberg.org/ebooks/11 then scroll down 2 then read Credits and Reading Level from the visible table on the current browser page”. The layout depends on your window size. SIA needs to see both columns of each requested row. You can name up to ten labels from one two-column table. The companion returns the requested values only and stops on missing or ambiguous matches. “Read the title of the current browser page” reads only the tab title.

## Website access in 1.5.14

Open **SIA Companion** from the browser's Extensions menu. Under **Website access**, select **Allow all websites** and accept the browser prompt. Reopen the popup to verify **All websites enabled (HTTP and HTTPS)**. This applies to that browser profile. Internal browser pages, local files and browser-restricted websites remain outside this permission.

This lets SIA use controls and read visible content on websites where you're signed in. Page text used in a task can reach your SIA server. The extension continues to request page actions only for the active tab or a specific task and keeps its existing action checks. To switch back, select **Turn off all-site access** and check the site-specific status. The required SIA and WhatsApp integrations remain in place.

## YouTube playback in 1.5.13

Reload the unpacked companion after updating. On www.youtube.com, open the SIA Companion popup and choose **Allow this site for SIA**. You can revoke it from the same popup. Ask SIA to play a specific video on YouTube. SIA reuses a matching tab, checks titles and channels, and verifies that the selected video advances outside an ad. If the title doesn't match, playback is blocked, or you change the active search, check the tab before retrying. A more specific title ending in “video”, “song” or “track” can refine a recent request in the same chat.

This extension connects the signed-in SIA page to the browser companion. For website tasks, including WhatsApp Web, it reuses the requested site's tab or opens one if needed. Other tabs stay open.

SIA can search WhatsApp Web for a spoken contact name. Only a match or ambiguity result goes back to SIA. In Customer follow-up, **Send WhatsApp** is the final send action. Explicit typed WhatsApp commands can also send directly. Voice requests still require review. For a phone number, the companion verifies the full number in the active chat title or in the saved contact's **Contact info** panel. A name alone, a partial number, the URL, and messages in the chat cannot establish a match. SIA checks the recipient again before Send and looks for the complete outgoing message and sent status afterward.

## Supported browsers

The Chromium package uses a Manifest V3 service worker and is intended for Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, and other Chromium based browsers that support Manifest V3 extensions. The Firefox folder is a separate Manifest V3 package. Automated checks verify both manifests and referenced files. Live number lookup was tested in Edge with WhatsApp Web in English. Other browsers and languages still need live verification. Safari requires a separately signed Safari Web Extension package and is not included.

## Install in Chrome, Edge, Brave, Opera, Vivaldi, or Arc

1. Keep the `browser-companion/edge` folder from this repository in a permanent location on your PC.
2. Open the browser's extensions page (`chrome://extensions` in Chrome, `edge://extensions` in Edge, or the equivalent in your browser).
3. Enable Developer mode, choose Load unpacked, and select this folder.
4. Open the SIA Railway site in that browser and sign in. Reload SIA after installing.
5. Keep the SIA page open and sign in to WhatsApp Web once in the same browser profile.
6. For browser tasks, choose **Allow this site for SIA** on the target website or use **Allow all websites** in the popup.

## Update an existing installation

Download or pull the latest repository files into the same permanent folder selected during installation, then open the browser extensions page and click **Reload** on SIA Companion. If the folder location changed, remove the old unpacked extension and load the updated `browser-companion/edge` folder. Open the companion popup to check its version and connection. Use **Reconnect to SIA** if needed.

## Install in Firefox

1. Keep the `browser-companion/firefox` folder from this repository in a permanent location on your PC.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on** and select `browser-companion/firefox/manifest.json`.
4. Open SIA and WhatsApp Web in the same Firefox profile and sign in to both.
5. For browser tasks, choose **Allow this site for SIA** on the target website or use **Allow all websites** in the popup.

The Firefox package contains its own background worker and content scripts. Firefox removes temporary add-ons when it restarts; a signed Firefox Add-ons release is needed for permanent installation. Safari requires a separately signed Safari Web Extension package and is not included.

The companion gets a short-lived pairing code from the authenticated SIA page. It does not store the SIA password or a long-lived pairing token. Retailer pages require website access. SIA sends visible page text needed for the task to its hosted service.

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

