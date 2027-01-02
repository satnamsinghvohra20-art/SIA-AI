# Use SIA on another Windows PC

Open the hosted SIA page on any computer to use chat. To let SIA control that
computer, install and pair the local Desktop Companion on the computer you
want to control. The hosted server cannot operate a PC by itself.

## Recover chats on a replacement PC

With this version deployed, sign in to the same SIA service with the same verified Google account and open **Previous chats**. New owner chats and saved knowledge follow that Google identity. A second verified owner has a separate history. Both owners can still use the deployment's shared PC controls. Browser connections, approvals and PC pairing remain separate from saved history.

**Before upgrading an existing deployment**, open the old workspace on the original browser. Each owner should use **Memory → Download backup** for their own history. Keep these private JSON files outside source control and shared folders. Older records are indexed by browser ID and have no verified Google owner. Upgrading without migration can leave the new chat list empty even though the old records remain stored.

### Restore an older browser export

Use a trusted operator console. Confirm the owner of the specific export before selecting a destination. If the original browser is gone and only a multi-session archive exists, restore it in isolation first. Keep unassigned sessions private until their owner is established.

1. Verify a single private export with `node scripts/importNeonMemoryBackup.js "<file>" --check-only`.
2. Prepare a separate Neon recovery database with Google sign-in already configured for the verified owner. Keep the source connection in `NEON_DATABASE_URL` or `DATABASE_URL` and set `SIA_RESTORE_DATABASE_URL` privately to the recovery connection with `sslmode=require`. The destination must have the appropriate verified account record. The memory archive alone does not include the account store.
3. Before opening the recovered workspace, run **one** of the commands below. For the second owner, the invitation must already have been verified and granted owner access.

   - Primary owner — `node scripts/importNeonMemoryBackup.js "<file>" --recover-primary`
   - Second owner — `node scripts/importNeonMemoryBackup.js "<file>" --recover-invited`

4. Check the chats and knowledge on the separate installation with the intended account. Verify the other owner cannot read them. Keep the original deployment and backups intact until the result has been reviewed.

These commands copy one reviewed browser export. They reject conflicting keys and cannot be combined with `--replace-existing`. Stop on any conflict. Preserve separate copies of any additional exports for a reviewed merge. A memory restore does not recreate Google sign-in, provider credentials or device pairings.

## Quick setup on another Windows PC

Install Node.js **22.15.0 or newer** from the [official Node.js download page](https://nodejs.org/en/download), then open PowerShell on the target PC and run:

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$setup = Join-Path $env:TEMP "install-sia-second-pc.ps1"
Invoke-WebRequest "https://raw.githubusercontent.com/satnamsinghvohra20-art/SIA-AI/main/scripts/installSecondPc.ps1" -OutFile $setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup
```

The installer downloads the current public GitHub source into `%LOCALAPPDATA%\SIA\SIA-AI`, installs production dependencies, opens hosted SIA, and opens PowerShell in the install folder. It does not copy `.env` files or provider keys to the PC. The one-time pairing command is still generated inside your signed-in SIA session.

In SIA, open **Device Control** and choose **Pair this PC** or **Pair another PC**. Select **Copy command**, then run it in the PowerShell window the installer opened. The command expires after five minutes. Check the connected PC name before running a task. Older companions may appear without a name.

SIA uses one active PC across the owner's sessions. Creating a new command keeps the current PC connected. Completing a new pairing replaces it and revokes its saved reconnect credential. To switch back, pair the original PC again. Use a separate SIA deployment for a different owner and keep your password private.

To install without opening a new browser or PowerShell window, add `-NoLaunch` after `$setup` on the last line. Use the existing SIA tab and open PowerShell in the installed folder. If dependency setup fails before installation finishes, run the installer again.

## Set up manually

1. Install Node.js **22.15.0 or newer** on the target PC. Download it from the
   [official Node.js site](https://nodejs.org/en/download).
2. Download or clone this repository on that PC. For Git, run:

   ```powershell
   git clone https://github.com/satnamsinghvohra20-art/SIA-AI.git
   cd SIA-AI
   npm install --omit=dev
   ```

   If you download a ZIP instead, extract it and open PowerShell in the folder
   that contains `package.json` and `desktop-companion`.
3. In the browser profile you use for SIA, sign in to
   [hosted SIA](https://sia-production-b745073e.up.railway.app) and open
   **Device Control → Pair this PC**.
4. Copy the one-time command shown by SIA. On the target PC, open PowerShell in
   the SIA project folder and run that command. It contains a private pairing
   token that expires after five minutes; do not post or share it.
5. Verify the connected computer in Device Control. Keep the target PC online and leave
   the companion process running while you want device actions available.

After the first successful pairing, SIA automatically adds the companion to
that Windows user's Startup folder. Future sign-ins reconnect with the saved
credential, so you do not need to pair the PC again. The companion runs as the
current Windows user and can perform only actions
registered in SIA's device-action allowlist. Actions that change data, send
messages, run commands, or affect power state still require SIA's approval.
Website and app behavior varies, so SIA must report when it cannot verify an
action instead of claiming it succeeded.

## Manage automatic reconnect

The startup shortcut is installed when pairing succeeds. The reconnect
credential stays in that user's local SIA data folder. To stop automatic
reconnect, remove `SIA Desktop Companion.lnk` from the Windows Startup folder.
To remove the local credential, stop the companion and delete `%LOCALAPPDATA%\SIA\desktop-companion.json`. Pairing a replacement PC also invalidates the previous credential on the server.

## Browser tasks in Chrome or Edge

The Desktop Companion controls supported PC actions. For website tasks, install
the browser extension separately:

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode**, choose **Load unpacked**, and select
   `browser-companion/edge` from this repository.
3. Reload the SIA tab. Sign in to the target website in the same browser
   profile, then approve that site in the SIA Companion popup when asked.

The extension requires the repository folder to stay in place. Site access is
granted separately; page text needed for a task is sent to hosted SIA. For more
details, see [`browser-companion/edge/README.md`](../browser-companion/edge/README.md).

## What to install on the second PC

- **Chat only:** a browser and access to the hosted SIA sign-in.
- **PC device control:** Node.js, this repository, and the paired Desktop
  Companion.
- **Website control:** the Desktop Companion is not enough; also install the
  browser extension and approve each site.
- **Local/offline model fallback:** optional Ollama installation and a local
  model; it is not required for hosted chat or pairing.

Do not copy `.env` or provider API keys to the target PC just to pair it. Hosted
chat uses the server's provider configuration. A companion on a computer that
is asleep, offline, or disconnected cannot receive device actions.
