# Sia Assistant

This standalone Android 6+ app uses the system speech input activity and an offline command panel. It works independently of the remote Accessibility companion. It does not need a pairing token or access to contacts, call logs, SMS history or the screen.

Tap **Speak a command** or type an English command. Check the preview, edit the details, then choose the action. The installed speech provider may process audio online. AI chat opens the hosted Sia website separately in the browser.

| Example | Result after review |
| --- | --- |
| WhatsApp to Ravi saying I’m on my way | Choose Ravi in WhatsApp and check the draft before tapping Send. Sia does not resolve names. |
| Search for Kalyan train times | Open Google results in a browser. |
| Navigate to Kalyan station | Open directions in Maps. |
| Play piano lessons on YouTube | Open matching videos. |
| Set an alarm for 7:30 am | Hand off to the clock app. |
| Set a timer for 15 minutes | Request a timer from the clock app. |
| Volume 35 percent | Adjust the media stream. |
| Turn on flashlight | Request camera permission if necessary and turn on the rear light. |
| Check battery | Display charge level and charging status. |

A 10-digit Indian mobile number starting with 6–9 gets +91. For other countries enter the full international number. Verify the displayed number. WhatsApp links share the destination and draft with WhatsApp. Sia never taps Send, confirms a call or reports delivery. The phone must have a handler for the requested app or action.

On the website, use **Phone** to open the browser shortcuts. Signed-in member chat and voice input also recognize supported commands. Other messages use the normal chat service. Device settings and hardware controls are available in the APK.

## Build locally

Use Linux, JDK 17+, Android SDK platform 35, Build Tools 34 or later, and zip. Set PLATFORM to the absolute android.jar path, TOOLS to the SDK build-tools version directory, KEYSTORE to a private signing keystore, PASSFILE to a private file containing its password, and OUTPUT to a destination APK path. The key and store passwords must match. Optionally set ECJ to the Eclipse compiler JAR. Run ./build.sh. Do not commit signing materials. Use the original key for updates.

The build packages client/phone.js and client/phone.css from the repository with the local HTML. Only bundled files are served to the app WebView. External websites open outside the app. The Android bridge accepts only the actions in Assistant.java.
