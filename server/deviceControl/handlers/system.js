const { execFile, spawn } = require("child_process");
const os = require("os");
const path = require("path");
const fs = require("fs/promises");
const browserBridge = require("../browserBridge");
const desktopBridge = require("../desktopBridge");
const { logStructuredEvent } = require("../../structuredLogger");
const { run: runCommand } = require("../powershellRunner");
const { isHostedRuntime } = require("../runtimeEnvironment");

/**
 * SYSTEM HANDLERS
 * ---------------
 * Controls the machine Sia's server process is running on: launch/close
 * apps, volume, power state, screenshots.
 *
 * Every function here shells out via `execFile` (never `exec`) so
 * arguments are passed as an array and never interpolated into a shell
 * string — that's what keeps this from becoming an injection vector.
 * Nothing here accepts a raw shell command; see scripts.js for the
 * (whitelisted, confirmation-gated) escape hatch for that.
 */

const PLATFORM = os.platform(); // 'win32' | 'darwin' | 'linux'

// Friendly app name -> platform-specific launch target. Extend this map
// rather than allowing arbitrary executable paths, so "open app" can't be
// used to launch something unexpected.
const APP_MAP = {
  win32: {
    browser: "msedge",
    edge: "msedge",
    "microsoft edge": "msedge",
    msedge: "msedge",
    chrome: "chrome",
    notepad: "notepad",
    calculator: "calc",
    calc: "calc",
    explorer: "explorer",
    "file explorer": "explorer",
    files: "explorer",
    word: "winword",
    excel: "excel",
    powerpoint: "powerpnt",
    outlook: "outlook",
    teams: "ms-teams",
    spotify: "spotify",
    settings: "ms-settings:",
    "control panel": "control",
    "task manager": "taskmgr",
    paint: "mspaint",
    wordpad: "write",
    "command prompt": "cmd",
    cmd: "cmd",
    powershell: "powershell",
    terminal: "wt",
    vscode: "code",
    code: "code",
    camera: "microsoft.windows.camera:",
    photos: "ms-photos:",
    mail: "outlookmail:",
    store: "ms-windows-store:",
  },
  darwin: {
    browser: "Microsoft Edge",
    edge: "Microsoft Edge",
    "microsoft edge": "Microsoft Edge",
    chrome: "Google Chrome",
    safari: "Safari",
    notes: "Notes",
    calculator: "Calculator",
    finder: "Finder",
    "file explorer": "Finder",
    word: "Microsoft Word",
    excel: "Microsoft Excel",
    spotify: "Spotify",
    settings: "System Settings",
  },
  linux: {
    browser: "microsoft-edge",
    edge: "microsoft-edge",
    "microsoft edge": "microsoft-edge",
    chrome: "google-chrome",
    notepad: "gedit",
    calculator: "gnome-calculator",
    "file explorer": "xdg-open",
    spotify: "spotify",
    terminal: "x-terminal-emulator",
  },
};

const APP_NAME_ALIASES = Object.freeze({
  calculater: "calculator",
  "whats app": "whatsapp",
  "what's app": "whatsapp",
  freefire: "free fire",
  "free fire max": "free fire",
  "free fire max x naruto": "free fire",
});
const WINDOWS_START_APP_ALIASES = Object.freeze({ "free fire": "^Free\\s+Fire(?:\\s|$)" });
const WINDOWS_APP_PROCESS_ALIASES = Object.freeze({
  browser: ["msedge"], edge: ["msedge"], "microsoft edge": ["msedge"], msedge: ["msedge"],
  chrome: ["chrome"], explorer: ["explorer"], "file explorer": ["explorer"], files: ["explorer"],
  word: ["WINWORD"], excel: ["EXCEL"], powerpoint: ["POWERPNT"], outlook: ["OUTLOOK", "olk"],
  teams: ["ms-teams", "Teams"], spotify: ["Spotify"], "control panel": ["control"],
  "task manager": ["Taskmgr"], paint: ["mspaint"], wordpad: ["write"],
  "command prompt": ["cmd"], cmd: ["cmd"], powershell: ["powershell"], terminal: ["WindowsTerminal", "wt"],
  camera: ["WindowsCamera"], photos: ["Photos"], mail: ["HxOutlook", "olk"], store: ["WinStore.App"],
});
const WINDOWS_APP_WINDOW_TITLES = Object.freeze({
  browser: ["Microsoft Edge", "Edge"], edge: ["Microsoft Edge", "Edge"], "microsoft edge": ["Microsoft Edge", "Edge"], msedge: ["Microsoft Edge", "Edge"],
  chrome: ["Google Chrome", "Chrome"], notepad: ["Notepad"],
  explorer: ["File Explorer", "Explorer"], "file explorer": ["File Explorer", "Explorer"], files: ["File Explorer", "Explorer"],
  word: ["Microsoft Word", "Word"], excel: ["Microsoft Excel", "Excel"], powerpoint: ["PowerPoint"], outlook: ["Outlook"],
  teams: ["Microsoft Teams", "Teams"], spotify: ["Spotify"], settings: ["Settings"],
  "control panel": ["Control Panel"], "task manager": ["Task Manager"], paint: ["Paint"], wordpad: ["WordPad"],
  "command prompt": ["Command Prompt"], cmd: ["Command Prompt", "cmd"], powershell: ["PowerShell"],
  terminal: ["Windows Terminal", "Terminal", "PowerShell", "Command Prompt"],
  camera: ["Camera"], photos: ["Photos"], mail: ["Mail", "Outlook"], store: ["Microsoft Store", "Store"],
});
const WINDOWS_CALCULATOR_APP_ID = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
const calculatorWindowPollIntervalMs = 300;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeAppName(appName) {
  const key = String(appName || "").trim().toLowerCase();
  return Object.hasOwn(APP_NAME_ALIASES, key) ? APP_NAME_ALIASES[key] : key;
}

function isSafeWindowsStartAppName(value) {
  const name = String(value || "").trim();
  if (!name || name.length > 80 || /[\\/:]/.test(name) || /\.(?:com|net|org|io|in|co|ai)$/i.test(name)) return false;
  // These phrases describe a requested object or personal resource, not an
  // installed app label. Leave them to the planner or file/browser tools.
  if (/^(?:a|an)\s+/i.test(name) || /\bprivate\s+link\b/i.test(name)) return false;
  if (/^(?:my|your)\s+(?:calendar|mail|email|messages|files|photos|pictures|browser|music|documents|downloads|computer|pc|phone|settings)\b/i.test(name)) return false;
  if (/\b(?:then|after|before|while|because)\b|\band\s+(?:then|open|launch|send|type|search|find|play|click|buy|order)\b|\bto\s+(?:type|search|find|play|click|buy|order)\b/i.test(name)) return false;
  if (/\.(?:exe|com|bat|cmd|ps1|msi|dll)$/i.test(name)) return false;
  return /^[\p{L}\p{N}][\p{L}\p{N}\s&'()._+-]*$/u.test(name);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function inspectCalculatorWindow({ runImpl = run, activate = false } = {}) {
  const activateWindow = activate ? `
$source = @'
using System;
using System.Runtime.InteropServices;
public class SiaWindowApi {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
'@
Add-Type -TypeDefinition $source | Out-Null
$restored = [SiaWindowApi]::ShowWindowAsync($window.MainWindowHandle, 9)
$activated = [SiaWindowApi]::SetForegroundWindow($window.MainWindowHandle)
` : "$activated = $false";
  const script = `
$ErrorActionPreference = 'Stop'
$window = Get-Process -Name ApplicationFrameHost -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -match 'Calculator' } |
  Select-Object -First 1
if ($null -eq $window) {
  'SIA_CALCULATOR_WINDOW_NOT_FOUND'
} else {
  ${activateWindow}
  [pscustomobject]@{
    processId = $window.Id
    title = $window.MainWindowTitle
    visible = $true
    activated = $activated
  } | ConvertTo-Json -Compress
}
`;
  const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: activate ? 10_000 : 5_000 });
  const jsonLine = String(output || "").split(/\r?\n/).find((line) => line.trim().startsWith("{"));
  if (!jsonLine) return null;
  try {
    const result = JSON.parse(jsonLine);
    if (!result?.visible || !Number.isInteger(Number(result.processId)) || !String(result.title || "").trim()) return null;
    return { processId: Number(result.processId), title: String(result.title).trim(), activated: result.activated === true };
  } catch {
    return null;
  }
}

const WEB_SERVICES = {
  whatsapp: "https://web.whatsapp.com",
  "whatsapp web": "https://web.whatsapp.com",
  instagram: "https://www.instagram.com",
  youtube: "https://www.youtube.com",
  yt: "https://www.youtube.com",
  spotify: "https://open.spotify.com",
  "spotify web": "https://open.spotify.com",
  twitter: "https://x.com",
  x: "https://x.com",
  gmail: "https://mail.google.com",
  calendar: "https://calendar.google.com",
  "google calendar": "https://calendar.google.com",
  gcal: "https://calendar.google.com",
  "outlook calendar": "https://outlook.office.com/calendar/",
  mail: "https://mail.google.com",
  email: "https://mail.google.com",
  reddit: "https://www.reddit.com",
  chatgpt: "https://chatgpt.com",
  claude: "https://claude.ai",
  github: "https://github.com",
  netflix: "https://www.netflix.com",
  amazon: "https://www.amazon.com",
  flipkart: "https://www.flipkart.com",
  linkedin: "https://www.linkedin.com",
  facebook: "https://www.facebook.com",
  tiktok: "https://www.tiktok.com",
  discord: "https://discord.com/app",
  telegram: "https://web.telegram.org",
  notion: "https://www.notion.so",
  google: "https://www.google.com",
  bing: "https://www.bing.com",
  maps: "https://www.google.com/maps",
  "google maps": "https://www.google.com/maps",
  wikipedia: "https://www.wikipedia.org",
  cricbuzz: "https://www.cricbuzz.com",
  stackoverflow: "https://stackoverflow.com",
  twitch: "https://www.twitch.tv",
  pinterest: "https://www.pinterest.com",
  canva: "https://www.canva.com",
  figma: "https://www.figma.com",
  imdb: "https://www.imdb.com",
  news: "https://news.google.com",
  "google news": "https://news.google.com",
  "google translate": "https://translate.google.com",
  "google scholar": "https://scholar.google.com",
  "stack overflow": "https://stackoverflow.com",
  pypi: "https://pypi.org",
  npm: "https://www.npmjs.com",
  mdn: "https://developer.mozilla.org",
  duckduckgo: "https://duckduckgo.com",
  "open library": "https://openlibrary.org",
  openstreetmap: "https://www.openstreetmap.org",
  "wikimedia commons": "https://commons.wikimedia.org",
  "python docs": "https://docs.python.org",
  "internet archive": "https://archive.org",
  unsplash: "https://unsplash.com",
  wiktionary: "https://en.wiktionary.org",
  weather: "https://www.google.com/search?q=weather+today",
};

const QUERY_SERVICES = ["youtube", "spotify", "google", "bing", "reddit", "twitter", "amazon", "github", "maps", "wikipedia"];
const launchNames = new Set([
  ...Object.values(APP_MAP).flatMap(Object.keys),
  ...Object.keys(WINDOWS_START_APP_ALIASES),
  ...Object.keys(WEB_SERVICES),
]);

// Only normalize an app target. Search text, filenames and text to type
// must not lose words just because they end with a device description.
function normalizeLaunchTarget(value) {
  const original = normalizeAppName(value);
  if (!original || /[\\/:]/.test(original)) return original;
  const target = original.replace(/\s+on\s+(?:(?:my|the|this)\s+)?(?:windows(?:\s+(?:10|11))?\s+)?(?:pc|computer|laptop|desktop)$/i, "");
  const bare = target.replace(/^the\s+/, "").replace(/\s+/g, " ");
  const candidates = [bare, bare.replace(/\s+(?:app|application)$/, "")];
  for (const candidate of candidates) {
    const name = normalizeAppName(candidate);
    if (name === "calc" || name === "windows calculator") return "calculator";
    if (launchNames.has(name)) return name;
  }
  // A service followed by arbitrary words can contain a search query.
  if (QUERY_SERVICES.some(service => original.startsWith(service + " "))) return original;
  return target !== original && isSafeWindowsStartAppName(target) ? target : original;
}

function resolveApp(appName, { isDesktopCompanion = false, platform = PLATFORM } = {}) {
  const table = APP_MAP[platform] || {};
  const key = normalizeAppName(appName);
  if (Object.hasOwn(table, key)) return table[key];
  if ((platform === "win32" || isHostedRuntime()) && Object.hasOwn(WINDOWS_START_APP_ALIASES, key)) return key;
  const localWindowsDesktop = isDesktopCompanion || (platform === "win32" && !isHostedRuntime());
  if (localWindowsDesktop && !Object.hasOwn(WEB_SERVICES, key) && isSafeWindowsStartAppName(key)) return key;
  // A hosted Linux service can be paired with a Windows PC or Mac.
  // Only the companion may resolve the name to a local executable.
  if (isHostedRuntime() && !Object.hasOwn(WEB_SERVICES, key) &&
      Object.values(APP_MAP).some((apps) => Object.hasOwn(apps, key))) return key;
  return null;
}

const SERVICE_TITLE_MAP = {
  whatsapp: ["WhatsApp", "WhatsApp Web"],
  "whatsapp web": ["WhatsApp", "WhatsApp Web"],
  youtube: ["YouTube", "YouTube Music"],
  yt: ["YouTube"],
  spotify: ["Spotify", "Spotify Free", "Spotify Premium"],
  "spotify web": ["Spotify"],
  flipkart: ["Flipkart"],
  amazon: ["Amazon"],
  instagram: ["Instagram"],
  insta: ["Instagram"],
  gmail: ["Gmail", "Inbox"],
  calendar: ["Google Calendar", "Calendar"],
  "google calendar": ["Google Calendar"],
  gcal: ["Google Calendar"],
  "outlook calendar": ["Calendar - Outlook", "Outlook Calendar"],
  mail: ["Gmail", "Mail", "Outlook"],
  email: ["Gmail", "Mail", "Outlook"],
  outlook: ["Outlook", "Mail"],
  chatgpt: ["ChatGPT"],
  claude: ["Claude"],
  twitter: ["Twitter", " / X", "X"],
  x: [" / X", "Twitter", "X"],
  reddit: ["Reddit"],
  github: ["GitHub"],
  netflix: ["Netflix"],
  linkedin: ["LinkedIn"],
  discord: ["Discord"],
  telegram: ["Telegram"],
  facebook: ["Facebook"],
  canva: ["Canva"],
  figma: ["Figma"],
  edge: ["Microsoft Edge", "Edge"],
  chrome: ["Google Chrome", "Chrome"],
  code: ["Visual Studio Code", "Code"],
  vscode: ["Visual Studio Code", "Code"],
  notepad: ["Notepad"],
  calc: ["Calculator"],
  calculator: ["Calculator"],
  explorer: ["File Explorer", "Explorer"],
};

function normalizeUrl(targetUrl) {
  let u = String(targetUrl || "").trim();
  if (!u) return "https://www.google.com";
  if (/[\u0000-\u0020\u007f]/.test(u)) throw new Error("URL must not contain whitespace or control characters.");
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(u) && !/^https?:\/\//i.test(u)) {
    throw new Error("Only http and https URLs can be opened.");
  }
  if (/^(?:javascript|data|file|vbscript|mailto):/i.test(u)) {
    throw new Error("Only http and https URLs can be opened.");
  }
  if (!/^https?:\/\//i.test(u)) {
    u = `https://${u}`;
  }
  let parsed;
  try { parsed = new URL(u); }
  catch { throw new Error("URL is invalid."); }
  if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error("Only public http and https URLs without embedded credentials can be opened.");
  }
  return parsed.href;
}

function quotePowerShellLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function launchDetached(cmd, args = []) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (started) => {
      if (settled) return;
      settled = true;
      resolve(started);
    };
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      });
      child.once("spawn", () => {
        child.unref();
        finish(true);
      });
      child.once("error", () => finish(false));
    } catch (_) {
      finish(false);
    }
  });
}

function run(cmd, args = [], opts = {}) {
  return runCommand(cmd, args, opts);
}

function runRaw(cmd, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 3000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.toString() || err.message));
      resolve(stdout?.toString() || "");
    });
  });
}

async function openUrl({ url, browser = "default", reuseOnly = false }, { sessionId = null, ownerId = null, platform = PLATFORM, runImpl = run, launchImpl = launchDetached, focusImpl = focusExistingWindow, isDesktopCompanion = false } = {}) {
  const fullUrl = normalizeUrl(url);
  const b = String(browser || "default").toLowerCase();
  const hostedServer = isHostedRuntime() && !isDesktopCompanion;

  // Railway cannot control the browser running on the user's device directly.
  // Route URL work through the connected companion, which reuses a matching
  // open site tab and creates a tab only when that site is not already open.
  if (!isDesktopCompanion && sessionId && browserBridge.isConnected(sessionId)) {
    return browserBridge.sendCommand(sessionId, "SIA_OPEN_URL", { url: fullUrl, reuseOnly });
  }
  const whatsappHome = fullUrl === "https://web.whatsapp.com/";
  if (hostedServer) {
    if (whatsappHome && sessionId && desktopBridge.isConnected(sessionId, ownerId)) {
      return desktopBridge.sendCommand(sessionId, "open_url", { url: fullUrl, reuseOnly: true }, ownerId);
    }
    throw new Error("SIA's browser companion is not connected to this chat. Open SIA in a browser with the SIA Companion enabled.");
  }

  // If opening WhatsApp base URL and WhatsApp is already open, just focus the existing window
  if (whatsappHome) {
    const alreadyFocused = await focusImpl("whatsapp", { platform, runImpl });
    if (alreadyFocused) {
      return { openedUrl: fullUrl, browser: "Existing Browser Window", reused: true };
    }
  }

  if (platform === "win32") {
    const script = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${quotePowerShellLiteral(fullUrl)} -ErrorAction Stop; Write-Output 'URL_LAUNCH_REQUESTED'`;
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000 });
    if (!String(output || "").includes("URL_LAUNCH_REQUESTED")) throw new Error("Windows did not confirm the URL launch request.");
  } else if (platform === "darwin") {
    let started;
    if (b.includes("chrome")) {
      started = await launchImpl("open", ["-a", "Google Chrome", fullUrl]);
    } else if (b.includes("safari")) {
      started = await launchImpl("open", ["-a", "Safari", fullUrl]);
    } else {
      started = await launchImpl("open", [fullUrl]);
    }
    if (!started) throw new Error("The macOS browser launcher could not start.");
  } else if (!await launchImpl("xdg-open", [fullUrl])) {
    throw new Error("The Linux browser launcher could not start.");
  }
  return { openedUrl: fullUrl, browser: "Browser", launchRequested: true };
}

async function searchWeb({ query, engine = "google" }, { sessionId = null, ownerId = null, platform = PLATFORM, runImpl = run, launchImpl = launchDetached, focusImpl = focusExistingWindow, isDesktopCompanion = false } = {}) {
  const q = String(query || "").trim();
  if (!q) throw new Error("Search query is required");
  const eng = String(engine || "google").toLowerCase();
  const searchUrl = eng.includes("bing")
    ? `https://www.bing.com/search?q=${encodeURIComponent(q)}`
    : `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  return openUrl({ url: searchUrl, browser: "edge" }, { sessionId, ownerId, platform, runImpl, launchImpl, focusImpl, isDesktopCompanion });
}

// Resolve explicit web searches before the app launcher. An unrecognised
// platform must not start a native program or receive a query meant for a
// different site merely because its name contains a known brand.
const searchAliases = new Map([
  ["wiki", "wikipedia"], ["duck duck go", "duckduckgo"], ["openlibrary", "open library"],
  ["open street map", "openstreetmap"], ["python documentation", "python docs"],
  ["en.wikipedia.org", "wikipedia"], ["maps.google.com", "google maps"],
  ["translate", "google translate"], ["scholar", "google scholar"],
  ["web", "google"], ["the web", "google"],
]);
for (const [name, home] of Object.entries(WEB_SERVICES)) {
  const host = new URL(home).hostname.replace(/^www\./, "");
  if (!searchAliases.has(host)) searchAliases.set(host, name);
}

function webSearchUrl(platform, query) {
  const key = String(platform).trim().toLowerCase().replace(/^www\./, "").replace(/\s+/g, " ");
  const name = searchAliases.get(key) || key;
  if (!Object.hasOwn(WEB_SERVICES, name) &&
      !["ebay", "soundcloud", "perplexity", "prime video", "amazon video", "yahoo finance", "coinmarketcap", "cricket"].includes(name)) return null;
  if (!query || /^(?:whatsapp|whatsapp web|telegram|discord|calendar|gcal|google calendar|outlook calendar)$/.test(name)) return null;
  return buildDeepServiceUrl(name, query);
}

// When a source and target are supplied, do not ask the website to guess
// the language of a short word. Preserve automatic detection otherwise.
const translationLanguages = new Map(Object.entries({
  english: "en", hindi: "hi", punjabi: "pa", marathi: "mr", gujarati: "gu",
  bengali: "bn", urdu: "ur", tamil: "ta", telugu: "te", kannada: "kn",
  malayalam: "ml", french: "fr", spanish: "es", german: "de", japanese: "ja",
  portuguese: "pt", italian: "it", arabic: "ar", korean: "ko", dutch: "nl",
  russian: "ru", turkish: "tr", chinese: "zh-CN",
}));

function buildDeepServiceUrl(serviceName, query) {
  const s = String(serviceName || "").toLowerCase().trim();
  const rawQ = String(query || "").trim();
  const q = encodeURIComponent(rawQ);

  // Use the site's own query format. A single Python package name has a
  // canonical project page, so avoid the interactive package search for it.
  if (s === "pypi" && /^[a-z0-9](?:[\w.-]*[a-z0-9])?$/i.test(rawQ)) {
    return "https://pypi.org/project/" + q + "/";
  }
  const searches = {
    pypi: "/search/?q=", mdn: "/en-US/search?q=", "python docs": "/3/search.html?q=",
    "open library": "/search?q=", openstreetmap: "/search?query=",
    "wikimedia commons": "/wiki/Special:MediaSearch?type=image&search=",
    "internet archive": "/search?query=", wiktionary: "/wiki/Special:Search?search=",
    unsplash: "/s/photos/",
  };
  if (Object.hasOwn(searches, s)) {
    return WEB_SERVICES[s] + (q ? searches[s] + q : "");
  }

  // Video & Music Streaming
  if (s.includes("youtube") || s === "yt") {
    return q ? `https://www.youtube.com/results?search_query=${q}` : "https://www.youtube.com";
  }
  if (s.includes("spotify")) {
    return q ? `https://open.spotify.com/search/${q}` : "https://open.spotify.com";
  }
  if (s.includes("netflix")) {
    return q ? `https://www.netflix.com/search?q=${q}` : "https://www.netflix.com";
  }
  if (s.includes("twitch")) {
    return q ? `https://www.twitch.tv/search?term=${q}` : "https://www.twitch.tv";
  }
  if (s.includes("prime") || s.includes("amazon video")) {
    return q ? `https://www.amazon.com/gp/video/search?phrase=${q}` : "https://www.primevideo.com";
  }
  if (s.includes("soundcloud")) {
    return q ? `https://soundcloud.com/search?q=${q}` : "https://soundcloud.com";
  }

  // Communication & Email
  if (s.includes("whatsapp")) {
    return q ? `https://web.whatsapp.com/send?text=${q}` : "https://web.whatsapp.com";
  }
  if (s.includes("gmail") || s === "email" || s === "mail") {
    if (rawQ.toLowerCase().startsWith("compose") || rawQ.toLowerCase().startsWith("write")) {
      return "https://mail.google.com/mail/u/0/#inbox?compose=new";
    }
    return q ? `https://mail.google.com/mail/u/0/#search/${q}` : "https://mail.google.com";
  }
  if (s.includes("outlook")) {
    return q ? `https://outlook.live.com/mail/0/id/${q}` : "https://outlook.live.com";
  }
  if (s.includes("telegram")) {
    return "https://web.telegram.org";
  }
  if (s.includes("discord")) {
    return "https://discord.com/app";
  }

  // Social & Content
  if (s.includes("twitter") || s === "x") {
    return q ? `https://x.com/search?q=${q}` : "https://x.com";
  }
  if (s.includes("reddit")) {
    return q ? `https://www.reddit.com/search/?q=${q}` : "https://www.reddit.com";
  }
  if (s.includes("instagram") || s === "insta") {
    if (rawQ && !rawQ.includes(" ")) {
      return `https://www.instagram.com/${encodeURIComponent(rawQ)}/`;
    }
    return q ? `https://www.instagram.com/explore/tags/${q}/` : "https://www.instagram.com";
  }
  if (s.includes("linkedin")) {
    return q ? `https://www.linkedin.com/search/results/all/?keywords=${q}` : "https://www.linkedin.com";
  }
  if (s.includes("facebook") || s === "fb") {
    return q ? `https://www.facebook.com/search/top/?q=${q}` : "https://www.facebook.com";
  }
  if (s.includes("tiktok")) {
    return q ? `https://www.tiktok.com/search?q=${q}` : "https://www.tiktok.com";
  }
  if (s.includes("pinterest")) {
    return q ? `https://www.pinterest.com/search/pins/?q=${q}` : "https://www.pinterest.com";
  }

  // Shopping & E-Commerce
  if (s.includes("amazon")) {
    return q ? `https://www.amazon.com/s?k=${q}` : "https://www.amazon.com";
  }
  if (s.includes("flipkart")) {
    return q ? `https://www.flipkart.com/search?q=${q}` : "https://www.flipkart.com";
  }
  if (s.includes("ebay")) {
    return q ? `https://www.ebay.com/sch/i.html?_nkw=${q}` : "https://www.ebay.com";
  }

  // Developer & Tech
  if (s.includes("github")) {
    return q ? `https://github.com/search?q=${q}` : "https://github.com";
  }
  if (s.includes("stackoverflow") || s.includes("stack overflow")) {
    return q ? `https://stackoverflow.com/search?q=${q}` : "https://stackoverflow.com";
  }
  if (s.includes("npm")) {
    return q ? `https://www.npmjs.com/search?q=${q}` : "https://www.npmjs.com";
  }

  // Maps & Location
  if (s.includes("map") || s.includes("location") || s.includes("directions")) {
    return q ? `https://www.google.com/maps/search/${q}` : "https://maps.google.com";
  }

  // Knowledge, News & Research
  if (s.includes("wikipedia") || s === "wiki") {
    return q ? `https://en.wikipedia.org/wiki/Special:Search?search=${q}` : "https://en.wikipedia.org";
  }
  if (s.includes("news") || s.includes("google news")) {
    return q ? `https://news.google.com/search?q=${q}` : "https://news.google.com";
  }
  if (s.includes("translate") || s.includes("google translate")) {
    if (!rawQ) return "https://translate.google.com";
    const pair = rawQ.match(/^(.+)\s+from\s+([a-z]+)\s+(?:in)?to\s+([a-z]+)$/i);
    const source = pair ? translationLanguages.get(pair[2].toLowerCase()) : "auto";
    const target = pair ? translationLanguages.get(pair[3].toLowerCase()) : "en";
    if (!source || !target) throw new Error("I couldn't match those language names. Check them in Google Translate.");
    const phrase = pair ? pair[1].replace(/^"(.+)"$/, "$1") : rawQ;
    return "https://translate.google.com/?sl=" + source + "&tl=" + target + "&text=" + encodeURIComponent(phrase) + "&op=translate";
  }
  if (s.includes("scholar") || s.includes("google scholar")) {
    return q ? `https://scholar.google.com/scholar?q=${q}` : "https://scholar.google.com";
  }
  if (s.includes("imdb")) {
    return q ? `https://www.imdb.com/find/?q=${q}` : "https://www.imdb.com";
  }
  if (s.includes("cricbuzz") || s.includes("cricket")) {
    return q ? `https://www.cricbuzz.com/search?q=${q}` : "https://www.cricbuzz.com";
  }
  if (s.includes("finance") || s.includes("yahoo finance") || s.includes("stock")) {
    return q ? `https://finance.yahoo.com/quote/${q}` : "https://finance.yahoo.com";
  }
  if (s.includes("crypto") || s.includes("coinmarketcap")) {
    return q ? `https://coinmarketcap.com/currencies/${q}` : "https://coinmarketcap.com";
  }
  if (s.includes("weather")) {
    return q ? `https://www.google.com/search?q=weather+${q}` : "https://www.google.com/search?q=weather+today";
  }
  if (s.includes("perplexity")) {
    return q ? `https://www.perplexity.ai/search?q=${q}` : "https://www.perplexity.ai";
  }

  // Search Engines
  if (s.includes("google")) {
    return q ? `https://www.google.com/search?q=${q}` : "https://www.google.com";
  }
  if (s.includes("bing")) {
    return q ? `https://www.bing.com/search?q=${q}` : "https://www.bing.com";
  }
  if (s.includes("duckduckgo")) {
    return q ? `https://duckduckgo.com/?q=${q}` : "https://duckduckgo.com";
  }

  // Fallback: If it's a recognized domain name (e.g. "imdb.com", "medium.com", "quora.com")
  if (s.includes(".com") || s.includes(".org") || s.includes(".net") || s.includes(".io") || s.includes(".ai")) {
    const domain = s.startsWith("http") ? s : `https://${s}`;
    return q ? `${domain}/search?q=${q}` : domain;
  }

  return null;
}

// Windows browser titles may start with "(112) WhatsApp". Inspect visible
// app windows and accessible browser tabs, without reading chat contents.
const whatsappWindowScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public static class SiaWhatsAppWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}'
$namePattern = '^(?:\(\d+\)\s*)?WhatsApp(?: Web)?(?:$|\s+-|\s+and\s+\d+|\s+[\u2013\u2014])'
$windows = @(Get-Process | Where-Object {
  $_.ProcessName -match '^(WhatsApp|msedge|chrome|brave|firefox|opera|vivaldi)$' -and $_.MainWindowHandle -ne [IntPtr]::Zero
})
$window = $windows | Where-Object { $_.MainWindowTitle -match $namePattern } | Select-Object -First 1
if (!$window -and $windows.Count) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $tabCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::TabItem)
  foreach ($w in ($windows | Sort-Object { $_.ProcessName -ne 'msedge' })) {
    $wasMinimized = [SiaWhatsAppWindow]::IsIconic($w.MainWindowHandle)
    if ($wasMinimized) {
      [void][SiaWhatsAppWindow]::ShowWindowAsync($w.MainWindowHandle, 4)
      Start-Sleep -Milliseconds 350
    }
    try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($w.MainWindowHandle)
    if (!$root) { continue }
    $tabs = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCondition)
    foreach ($tab in $tabs) {
      if ($tab.Current.Name -match '^(?:\(\d+\)\s*)?WhatsApp(?: Web)?(?:$|[\s,])') {
        $selection = $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
        $selection.Select()
        $window = $w
        break
      }
    }
    } finally {
      if ($wasMinimized -and !$window) { [void][SiaWhatsAppWindow]::ShowWindowAsync($w.MainWindowHandle, 7) }
    }
    if ($window) { break }
  }
}
if (!$window) { Write-Output 'NOT_FOUND'; exit 0 }
$h = $window.MainWindowHandle
if ([SiaWhatsAppWindow]::IsIconic($h)) { [void][SiaWhatsAppWindow]::ShowWindowAsync($h, 9) }
[void][SiaWhatsAppWindow]::SetForegroundWindow($h)
for ($i = 0; $i -lt 12; $i++) {
  $window.Refresh()
  if ([SiaWhatsAppWindow]::GetForegroundWindow() -eq $h -and $window.MainWindowTitle -match $namePattern) {
    Write-Output 'FOCUSED'
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
Write-Output 'UNCONFIRMED'
`;

async function focusExistingWindow(query, { timeoutMs = 2_000, runImpl = run, platform = PLATFORM } = {}) {
  if (!query) return false;
  const raw = String(query).trim().toLowerCase();
  if (!raw) return false;

  const candidateTitles = SERVICE_TITLE_MAP[raw] || [query];
  if (platform === "win32") {
    if (raw === "whatsapp" || raw === "whatsapp web") {
      const result = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", whatsappWindowScript], { timeout: 35_000 });
      if (result.trim() === "FOCUSED") return true;
      if (result.trim() === "NOT_FOUND") return false;
      throw new Error("WhatsApp may already be open. I couldn't bring it to the front, so I didn't open another tab.");
    }
    const titlesJson = JSON.stringify(candidateTitles);
    const boundedTimeoutMs = Math.max(250, Math.min(45_000, Number(timeoutMs) || 2_000));
    const script = `
$wsh = New-Object -ComObject WScript.Shell;
$titles = ConvertFrom-Json '${titlesJson.replace(/'/g, "''")}';
$deadline = [DateTime]::UtcNow.AddMilliseconds(${boundedTimeoutMs});
do {
foreach ($t in $titles) {
  if ($wsh.AppActivate($t)) {
    Write-Output "FOCUSED";
    exit 0;
  }
}
Start-Sleep -Milliseconds 250;
} while ([DateTime]::UtcNow -lt $deadline);
Write-Output "NOT_FOUND";
`;
    const out = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script.replace(/\r?\n/g, " ")], { timeout: boundedTimeoutMs + 5_000 }).catch(() => "");
    return out.includes("FOCUSED");
  } else if (platform === "darwin") {
    for (const t of candidateTitles) {
      const script = `tell application "${t}" to activate`;
      const res = await runImpl("osascript", ["-e", script]).catch(() => null);
      if (res !== null) return true;
    }
    return false;
  }
  return false;
}

async function openApp({ app, query }, {
  sessionId = null,
  ownerId = null,
  platform = PLATFORM,
  launchImpl = launchDetached,
  focusImpl = focusExistingWindow,
  runImpl = run,
  waitImpl = wait,
  calculatorWindowTimeoutMs = 15_000,
  windowsAppWindowTimeoutMs = 15_000,
  isDesktopCompanion = false,
} = {}) {
  const localDesktop = isDesktopCompanion || !isHostedRuntime();
  let name = normalizeLaunchTarget(app);
  let explicitQuery = query ? String(query).trim() : "";

  // Auto-detect embedded queries like "youtube AC/DC", "spotify daft punk", "google weather"
  if (!explicitQuery && !Object.hasOwn(WEB_SERVICES, name)) {
    for (const prefix of QUERY_SERVICES) {
      if (name.startsWith(`${prefix} `) || name.startsWith(`${prefix}:`)) {
        explicitQuery = name.slice(prefix.length + 1).replace(/^(search|play|find|for)\s+/i, "").trim();
        name = prefix;
        break;
      }
    }
  }

  if (platform === "win32" && localDesktop && Object.hasOwn(WINDOWS_START_APP_ALIASES, name)) {
    const appNamePattern = WINDOWS_START_APP_ALIASES[name].replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
$app = Get-StartApps | Where-Object { $_.Name -match '${appNamePattern}' } | Select-Object -First 1
if ($null -eq $app) {
  $result = [pscustomobject]@{ code = 'APP_NOT_FOUND' }
} else {
  $appId = [string]$app.AppID
  if ($appId -match '^[A-Za-z][A-Za-z0-9+.-]*://') {
    Start-Process -FilePath $appId -ErrorAction Stop | Out-Null
  } else {
    Start-Process -FilePath 'explorer.exe' -ArgumentList @('shell:AppsFolder\\' + $appId) -ErrorAction Stop | Out-Null
  }
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  $window = $null
  do {
    $window = Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -match 'Free\\s+Fire' } | Select-Object -First 1
    if ($window) { break }
    Start-Sleep -Milliseconds 500
  } while ([DateTime]::UtcNow -lt $deadline)
  if ($window) {
    $result = [pscustomobject]@{ code = 'WINDOW_VISIBLE'; opened = $app.Name; windowTitle = $window.MainWindowTitle; verifiedWindow = $true }
  } else {
    $result = [pscustomobject]@{ code = 'LAUNCH_UNVERIFIED'; opened = $app.Name; verifiedWindow = $false }
  }
}
$result | ConvertTo-Json -Compress
`;
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 45_000 });
    const jsonLine = String(output || "").split(/\r?\n/).find((line) => line.trim().startsWith("{"));
    let launch;
    try { launch = JSON.parse(jsonLine || ""); }
    catch { throw new Error("Windows returned an unreadable Free Fire launch result."); }
    if (launch.code === "APP_NOT_FOUND") {
      throw new Error("Free Fire is not registered in this PC's Windows Start apps. Install it through Google Play Games, then retry.");
    }
    if (launch.code !== "WINDOW_VISIBLE" || launch.verifiedWindow !== true || !launch.windowTitle) {
      throw new Error("Windows accepted the Free Fire launch request, but SIA could not verify a visible Free Fire window. Check the PC before retrying.");
    }
    return { opened: launch.opened, mode: "windows_start_app", verifiedWindow: true, windowTitle: launch.windowTitle };
  }

  // Windows' `calc` alias can return a process ID while the packaged app
  // window never appears. Activate the installed AUMID and require visible
  // window confirmation before reporting Calculator as opened.
  if (platform === "win32" && name === "calculator" && localDesktop) {
    // Packaged Calculator is hosted in ApplicationFrameHost. WScript.AppActivate
    // can return false for it even when its top-level window is visible, so
    // inspect that window directly and restore/focus it before launching again.
    const existingWindow = await inspectCalculatorWindow({ runImpl, activate: true }).catch(() => null);
    if (existingWindow) {
      return {
        opened: "Calculator",
        mode: existingWindow.activated ? "existing_window_focused" : "existing_window_visible",
        alreadyOpen: true,
        verifiedWindow: true,
        windowTitle: existingWindow.title,
      };
    }

    const appTarget = `shell:AppsFolder\\${WINDOWS_CALCULATOR_APP_ID}`;
    if (!await launchImpl("explorer.exe", [appTarget])) {
      throw new Error("Windows could not start the Calculator app activation.");
    }
    // Packaged Calculator can take a moment to publish its ApplicationFrameHost
    // window. Poll the actual visible top-level window instead of parsing the
    // localized and occasionally incomplete tasklist CSV output.
    const deadline = Date.now() + Math.max(0, calculatorWindowTimeoutMs);
    let calculatorWindow = null;
    let lastCheckError = "";
    do {
      try {
        calculatorWindow = await inspectCalculatorWindow({ runImpl });
        lastCheckError = "";
      } catch (error) {
        lastCheckError = error?.message || String(error);
      }
      if (calculatorWindow || Date.now() >= deadline) break;
      await waitImpl(Math.min(calculatorWindowPollIntervalMs, deadline - Date.now()));
    } while (Date.now() <= deadline);

    if (!calculatorWindow) {
      const detail = lastCheckError ? ` Last window check failed: ${lastCheckError}` : "";
      throw new Error(`Windows accepted the Calculator launch request, but SIA could not verify a visible Calculator window.${detail}`);
    }
    return { opened: "Calculator", mode: "packaged_app", verifiedWindow: true, windowTitle: calculatorWindow.title };
  }

  // Opening WhatsApp is navigation only. Sending text is a separate,
  // approval-gated operation and must never be triggered by open_app.
  if (name === "whatsapp" || name === "whatsapp web") {
    if (explicitQuery) throw new Error("Use the WhatsApp message command with a recipient and review the message before sending.");
    const url = "https://web.whatsapp.com/";
    const opened = await openUrl({ url, reuseOnly: true }, { sessionId, ownerId, platform, runImpl, launchImpl, focusImpl, isDesktopCompanion });
    return { ...opened, opened: "WhatsApp", url, reused: Boolean(opened?.reused || opened?.reusedTab) };
  }

  // 2. Check if the app or web service is already open before spawning a new instance
  // A hosted server cannot inspect the owner's desktop. The browser/desktop
  // companions handle reuse on the owner's machine instead.
  if (!explicitQuery && localDesktop) {
    const alreadyFocused = await focusImpl(name, { platform, runImpl });
    if (alreadyFocused) {
      return { opened: app, mode: "existing_window_focused", alreadyOpen: true, verifiedWindow: true };
    }
  }

  // 3. Check if it's a direct URL or domain name
  if (name.startsWith("http://") || name.startsWith("https://") || name.includes(".com") || name.includes(".org") || name.includes(".net") || name.includes(".io") || name.includes(".in") || name.includes(".co") || name.includes(".ai")) {
    const directUrl = name.startsWith("http") ? name : `https://${name}`;
    return openUrl({ url: directUrl }, { sessionId, ownerId, platform, runImpl, launchImpl, focusImpl, isDesktopCompanion });
  }

  // 4. Check if it's a known web service or deep service URL
  const deepUrl = buildDeepServiceUrl(name, explicitQuery);
  const webUrl = WEB_SERVICES[name];

  if (deepUrl || webUrl) {
    const targetUrl = deepUrl || webUrl;
    const result = await openUrl({ url: targetUrl, reuseOnly: !explicitQuery }, { sessionId, ownerId, platform, runImpl, launchImpl, focusImpl, isDesktopCompanion });
    return { opened: app, mode: "website_opened", url: targetUrl,
      ...(result?.navigationId ? { navigationId: result.navigationId } : {}),
      verified: result?.verified === true || result?.reused === true || result?.reusedTab === true };
  }

  // Resolve safe, user-facing Windows app names through installed Start apps.
  // This extends native app coverage without accepting executable paths or
  // shell text, and reports success only after a visible window is confirmed.
  const windowsApps = APP_MAP["win32"] || {};
  const useWindowsStartApp = platform === "win32" && localDesktop &&
    !Object.hasOwn(windowsApps, name) && !Object.hasOwn(WEB_SERVICES, name) &&
    isSafeWindowsStartAppName(name);
  if (useWindowsStartApp) {
    const appNamePattern = WINDOWS_START_APP_ALIASES[name] || `^${escapeRegExp(name)}$`;
    const escapedPattern = appNamePattern.replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
$startApps = @(Get-StartApps | Where-Object { $_.Name -match '${escapedPattern}' })
if ($startApps.Count -eq 0) {
  $result = [pscustomobject]@{ code = 'APP_NOT_FOUND' }
} elseif ($startApps.Count -gt 1) {
  $result = [pscustomobject]@{ code = 'APP_AMBIGUOUS'; matches = @($startApps | Select-Object -ExpandProperty Name -First 5) }
} else {
  $app = $startApps[0]
  $appId = [string]$app.AppID
  if ($appId -match '^[A-Za-z][A-Za-z0-9+.-]*://') {
    Start-Process -FilePath $appId -ErrorAction Stop | Out-Null
  } else {
    Start-Process -FilePath 'explorer.exe' -ArgumentList @('shell:AppsFolder\' + $appId) -ErrorAction Stop | Out-Null
  }
  $titlePattern = [regex]::Escape([string]$app.Name)
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  $window = $null
  do {
    $window = Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -match $titlePattern } | Select-Object -First 1
    if ($window) { break }
    Start-Sleep -Milliseconds 500
  } while ([DateTime]::UtcNow -lt $deadline)
  if ($window) {
    $result = [pscustomobject]@{ code = 'WINDOW_VISIBLE'; opened = $app.Name; windowTitle = $window.MainWindowTitle; verifiedWindow = $true }
  } else {
    $result = [pscustomobject]@{ code = 'LAUNCH_UNVERIFIED'; opened = $app.Name; verifiedWindow = $false }
  }
}
$result | ConvertTo-Json -Compress
`;
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 45_000 });
    const jsonLine = String(output || "").split(/\r?\n/).find((line) => line.trim().startsWith("{"));
    let launch;
    try { launch = JSON.parse(jsonLine || ""); }
    catch { throw new Error(`Windows returned an unreadable launch result for ${app}.`); }
    if (launch.code === "APP_NOT_FOUND") throw new Error(`I couldn't find an installed Windows app named “${app}”.`);
    if (launch.code === "APP_AMBIGUOUS") throw new Error(`More than one installed Windows app matches “${app}”: ${(launch.matches || []).join(", ")}. Use the full app name.`);
    if (launch.code !== "WINDOW_VISIBLE" || launch.verifiedWindow !== true || !launch.windowTitle) {
      throw new Error(`Windows accepted the launch request for “${app}”, but SIA could not verify its visible window. Check the PC before retrying.`);
    }
    return { opened: launch.opened, mode: "windows_start_app", verifiedWindow: true, windowTitle: launch.windowTitle };
  }

  // 5. Check for native Desktop application (e.g. calc, notepad, cmd, explorer)
  const desktopTarget = resolveApp(name, { isDesktopCompanion, platform });
  if (!localDesktop) {
    const companionTarget = desktopTarget || (isSafeWindowsStartAppName(name) && !Object.hasOwn(WEB_SERVICES, name) ? name : null);
    if (companionTarget && sessionId && desktopBridge.isConnected(sessionId, ownerId)) {
      const params = { app: name, query: explicitQuery || undefined };
      return ownerId
        ? desktopBridge.sendCommand(sessionId, "open_app", params, ownerId)
        : desktopBridge.sendCommand(sessionId, "open_app", params);
    }
    throw new Error(`"${app}" is a native desktop app or an unsupported service. SIA's hosted server cannot launch apps on your computer; connect a local SIA desktop companion or run SIA locally.`);
  }

  if (desktopTarget) {
    try {
      if (platform === "darwin") {
        if (!await launchDetached("open", ["-a", desktopTarget])) throw new Error("The macOS app launcher could not start.");
      } else if (platform === "win32") {
        const escapedTarget = desktopTarget.replace(/'/g, "''");
        const processName = path.basename(desktopTarget).replace(/\.exe$/i, "").replace(/'/g, "''");
        const processNames = [processName, ...(WINDOWS_APP_PROCESS_ALIASES[name] || [])]
          .filter(Boolean)
          .map((value) => `'${String(value).replace(/'/g, "''")}'`)
          .join(", ");
        const titlePattern = (WINDOWS_APP_WINDOW_TITLES[name] || [name])
          .map(escapeRegExp)
          .join("|")
          .replace(/'/g, "''");
        const script = `
$ErrorActionPreference = 'Stop'
$processNames = @(${processNames})
$titlePattern = '${titlePattern}'
$started = Start-Process -FilePath '${escapedTarget}' -PassThru -ErrorAction Stop
if ($null -eq $started) { throw 'Windows did not start the requested application.' }
$deadline = [DateTime]::UtcNow.AddMilliseconds(${Math.max(0, windowsAppWindowTimeoutMs)})
$window = $null
do {
  $window = Get-Process | Where-Object {
    $_.MainWindowHandle -ne [IntPtr]::Zero -and
    -not [string]::IsNullOrWhiteSpace($_.MainWindowTitle) -and
    (($_.Id -eq $started.Id) -or ($processNames -contains $_.ProcessName) -or ([string]$_.MainWindowTitle -match $titlePattern))
  } | Select-Object -First 1
  if ($window) { break }
  Start-Sleep -Milliseconds 300
} while ([DateTime]::UtcNow -lt $deadline)
if ($window) {
  $result = [pscustomobject]@{ code = 'WINDOW_VISIBLE'; opened = '${String(app).replace(/'/g, "''")}'; processId = $window.Id; windowTitle = $window.MainWindowTitle; verifiedWindow = $true }
} else {
  $result = [pscustomobject]@{ code = 'LAUNCH_UNVERIFIED'; processId = $started.Id; verifiedWindow = $false }
}
$result | ConvertTo-Json -Compress
`;
        const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
          timeout: Math.max(10_000, windowsAppWindowTimeoutMs + 10_000),
        });
        const jsonLine = String(output || "").split(/\r?\n/).find((line) => line.trim().startsWith("{"));
        let launch;
        try { launch = JSON.parse(jsonLine || ""); }
        catch { throw new Error(`Windows returned an unreadable launch result for ${app}.`); }
        if (launch.code !== "WINDOW_VISIBLE" || launch.verifiedWindow !== true || !launch.windowTitle) {
          throw new Error(`Windows accepted the launch request for “${app}”, but SIA could not verify its visible window. Check the PC before retrying.`);
        }
        return {
          opened: app,
          mode: "desktop_app",
          processId: launch.processId,
          windowTitle: launch.windowTitle,
          verifiedWindow: true,
        };
      } else {
        if (!await launchDetached(desktopTarget, [])) throw new Error("The application process could not be started.");
      }
      return { opened: app, mode: "desktop_app" };
    } catch (err) {
      logStructuredEvent("device.open_app", { action: "native_launch", status: "failed", code: err?.code || "APP_LAUNCH_FAILED" });
      throw new Error(`SIA could not start ${app}: ${err.message}`);
    }
  }

  // 6. Last attempt: try generic start in Windows or search on Google
  if (platform === "win32") {
    try {
      const escapedName = name.replace(/'/g, "''");
      await run("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference='Stop'; $p=Start-Process -FilePath '${escapedName}' -PassThru -ErrorAction Stop; if ($null -eq $p) { throw 'Windows did not start the requested application.' }; [Console]::Out.Write($p.Id)`,
      ], { timeout: 10_000 });
      return { opened: app, mode: "system_start" };
    } catch (err) {
      throw new Error(`SIA could not start ${app}: ${err.message}`);
    }
  }

  const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(explicitQuery || app)}`;
  await openUrl({ url: searchUrl }, { sessionId, ownerId, platform, runImpl, launchImpl, focusImpl, isDesktopCompanion });
  return { opened: app, mode: "web_search_fallback", url: searchUrl };
}

async function closeApp({ app }, { runImpl = run, platform = PLATFORM } = {}) {
  if (!String(app || "").trim()) throw new Error("An application name is required.");
  const target = resolveApp(app) || app;
  if (platform === "win32") {
    const processName = path.basename(target).replace(/\.exe$/i, "").replace(/'/g, "''");
    const appName = normalizeAppName(app).replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
$processName = '${processName}'
$appName = '${appName}'
$processes = @(Get-Process | Where-Object {
  $_.MainWindowHandle -ne [IntPtr]::Zero -and (
    $_.ProcessName -ieq $processName -or
    ([string]$_.MainWindowTitle).IndexOf($appName, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
    ($appName -ieq 'calculator' -and $_.ProcessName -match 'CalculatorApp')
  )
})
if ($processes.Count -eq 0) { throw "No visible window for '$appName' was found." }
foreach ($process in $processes) {
  if (-not $process.CloseMainWindow()) { throw "'$appName' did not accept a normal close request." }
}
$deadline = [DateTime]::UtcNow.AddSeconds(3)
do {
  Start-Sleep -Milliseconds 150
  $remaining = @($processes | Where-Object { Get-Process -Id $_.Id -ErrorAction SilentlyContinue })
} while ($remaining.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
if ($remaining.Count -gt 0) { throw "'$appName' is still open; it may have unsaved changes or a confirmation prompt." }
'OK'
`;
    try {
      await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 10_000 });
    } catch (error) {
      throw new Error(`SIA could not close ${app}: ${error.message}`);
    }
    return { closed: app, verified: true, mode: "graceful" };
  } else if (platform === "darwin" || platform === "linux") {
    try {
      await runImpl("pkill", ["-i", "-x", target], { timeout: 10_000 });
    } catch (error) {
      throw new Error(`SIA could not close ${app}: ${error.message}`);
    }
    return { closeRequested: true, app, verified: false, mode: "graceful" };
  } else {
    throw new Error(`Closing applications is not supported on ${platform}.`);
  }
}

async function setVolume({ level, mute }, { runImpl = run, platform = PLATFORM } = {}) {
  if (mute === true || mute === false) {
    if (level !== undefined) throw new Error("Provide either a mute state or a volume level, not both.");
    if (platform === "win32") {
      const { buildWindowsAudioScript } = require("./windowsAudio");
      const script = buildWindowsAudioScript({ mute });
      const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 45_000 });
      const observedMute = String(output || "").trim().toLowerCase();
      if (observedMute !== String(mute)) {
        throw new Error(`Windows did not confirm the requested ${mute ? "muted" : "unmuted"} state.`);
      }
      return { muted: observedMute === "true", verified: true };
    } else if (platform === "darwin") {
      await runImpl("osascript", ["-e", `set volume ${mute ? "with" : "without"} output muted`]);
    } else if (platform === "linux") {
      await runImpl("amixer", ["-D", "pulse", "sset", "Master", mute ? "mute" : "unmute"]);
    } else {
      throw new Error(`Volume controls are not supported on ${platform}.`);
    }
    return { muted: mute, verified: false };
  }

  if (level === undefined) throw new Error("Provide a volume level from 0 to 100 or a mute state.");
  const requested = level;
  if (typeof requested !== "number" || !Number.isFinite(requested)) throw new Error("level must be a finite number from 0 to 100");
  const pct = Math.max(0, Math.min(100, requested));

  if (platform === "darwin") {
    await runImpl("osascript", ["-e", `set volume output volume ${pct}`]);
  } else if (platform === "linux") {
    await runImpl("amixer", ["-D", "pulse", "sset", "Master", `${pct}%`]);
  } else if (platform === "win32") {
    const { buildWindowsAudioScript } = require("./windowsAudio");
    const script = buildWindowsAudioScript({ level: pct });
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 45_000 });
    const scalar = Number.parseFloat(String(output || "").trim());
    if (!Number.isFinite(scalar) || scalar < 0 || scalar > 1) {
      throw new Error("Windows did not return a valid output-volume readback.");
    }
    const actual = Math.round(scalar * 100);
    return { volume: actual, requestedVolume: pct, approximate: actual !== pct, verified: true };
  } else {
    throw new Error(`Volume controls are not supported on ${platform}.`);
  }
  return { volume: pct, approximate: false, verified: false };
}

function parseAmixerVolume(output) {
  const values = [...String(output || "").matchAll(/\[(\d{1,3})%\]/g)].map((match) => Number(match[1]));
  if (!values.length || values.some((value) => value < 0 || value > 100)) return null;
  return { volume: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length), approximate: new Set(values).size > 1 };
}

async function adjustVolume({ delta }, { runImpl = run, platform = PLATFORM } = {}) {
  if (typeof delta !== "number" || !Number.isFinite(delta) || delta < -100 || delta > 100) {
    throw new Error("delta must be a finite number from -100 to 100.");
  }
  if (delta === 0) return { volume: null, adjustedBy: 0, verified: false };

  if (platform === "win32") {
    const { buildWindowsAudioScript } = require("./windowsAudio");
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", buildWindowsAudioScript({ delta })], { timeout: 45_000 });
    const scalar = Number.parseFloat(String(output || "").trim());
    if (!Number.isFinite(scalar) || scalar < 0 || scalar > 1) return { volume: null, adjustedBy: null, requestedDelta: delta, verified: false };
    const volume = Math.round(scalar * 100);
    return { volume, adjustedBy: null, verified: true };
  }

  if (platform === "darwin") {
    const script = [
      "set currentVolume to output volume of (get volume settings)",
      `set targetVolume to currentVolume + ${delta}`,
      "if targetVolume > 100 then set targetVolume to 100",
      "if targetVolume < 0 then set targetVolume to 0",
      "set volume output volume targetVolume",
      "get volume settings",
    ].join("\n");
    const output = await runImpl("osascript", ["-e", script], { timeout: 15_000 });
    const match = String(output || "").match(/output volume:\s*(\d{1,3})/i);
    if (!match) return { volume: null, adjustedBy: null, requestedDelta: delta, verified: false };
    const volume = Number(match[1]);
    if (volume < 0 || volume > 100) return { volume: null, adjustedBy: null, requestedDelta: delta, verified: false };
    return { volume, adjustedBy: null, verified: true };
  }

  if (platform === "linux") {
    const beforeOutput = await runImpl("amixer", ["-D", "pulse", "sget", "Master"], { timeout: 15_000 });
    const before = parseAmixerVolume(beforeOutput);
    if (!before) throw new Error("SIA could not read the current Linux volume level.");
    const change = `${Math.abs(delta)}%${delta > 0 ? "+" : "-"}`;
    const afterOutput = await runImpl("amixer", ["-D", "pulse", "sset", "Master", change], { timeout: 15_000 });
    let after = parseAmixerVolume(afterOutput);
    if (!after) {
      const verifyOutput = await runImpl("amixer", ["-D", "pulse", "sget", "Master"], { timeout: 15_000 });
      after = parseAmixerVolume(verifyOutput);
    }
    if (!after) return { volume: null, adjustedBy: null, requestedDelta: delta, verified: false };
    return { volume: after.volume, adjustedBy: after.volume - before.volume, verified: true, approximate: before.approximate || after.approximate };
  }

  throw new Error(`Volume controls are not supported on ${platform}.`);
}

async function systemPower({ action }, { runImpl = run, platform = PLATFORM } = {}) {
  const a = String(action || "").toLowerCase();
  if (!["shutdown", "restart", "sleep"].includes(a)) {
    throw new Error("action must be one of: shutdown, restart, sleep");
  }

  if (platform === "win32") {
    const map = { shutdown: ["/s", "/t", "5"], restart: ["/r", "/t", "5"], sleep: null };
    if (a === "sleep") {
      await runImpl("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]);
    } else {
      await runImpl("shutdown", map[a]);
    }
  } else if (platform === "darwin") {
    const map = {
      shutdown: ["-e", 'tell app "System Events" to shut down'],
      restart: ["-e", 'tell app "System Events" to restart'],
      sleep: ["-e", 'tell app "System Events" to sleep'],
    };
    await runImpl("osascript", map[a]);
  } else if (platform === "linux") {
    const map = { shutdown: ["poweroff"], restart: ["reboot"], sleep: ["systemctl", "suspend"] };
    const [bin, ...rest] = map[a];
    await runImpl(bin, rest);
  } else {
    throw new Error(`System power controls are not supported on ${platform}.`);
  }
  return { power: a };
}

async function takeScreenshot(_params = {}, { platform = PLATFORM, runImpl = run, screenshotDir = path.join(__dirname, "..", "..", "..", "data", "device", "screenshots") } = {}) {
  const outDir = screenshotDir;
  await fs.mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `screenshot-${Date.now()}.png`);

  if (platform === "darwin") {
    await runImpl("screencapture", ["-x", file]);
  } else if (platform === "win32") {
    // Built-in .NET screen capture via PowerShell — no extra tool needed.
    const psPath = file.replace(/\\/g, "/");
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bmp = $null
$graphics = $null
try {
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'No active display was found.' }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bmp)
  $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size)
  $bmp.Save(${quotePowerShellLiteral(psPath)}, [System.Drawing.Imaging.ImageFormat]::Png)
} catch {
  Write-Error $_
  exit 1
} finally {
  if ($graphics) { $graphics.Dispose() }
  if ($bmp) { $bmp.Dispose() }
}`;
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 60_000 });
  } else if (platform === "linux") {
    try {
      await runImpl("import", ["-window", "root", file], { timeout: 20_000 });
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new Error("Linux screen capture needs ImageMagick's 'import' command and an active graphical display. Install ImageMagick or connect SIA Desktop Companion on a supported desktop.");
      }
      throw error;
    }
  } else {
    throw new Error(`Screen capture is not supported on ${platform}.`);
  }
  const screenshot = await fs.stat(file).catch(() => null);
  if (!screenshot || screenshot.size < 8) throw new Error("The screen capture command finished without saving a valid screenshot.");
  return { screenshot: file };
}

function formatUptime(seconds) {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const remainingSeconds = totalSeconds % 60;
  return [
    days ? `${days}d` : "",
    days || hours ? `${hours}h` : "",
    days || hours || minutes ? `${minutes}m` : "",
    `${remainingSeconds}s`,
  ].filter(Boolean).join(" ");
}

async function getSystemInfo() {
  const uptimeSeconds = Math.round(os.uptime());
  const platformNames = { win32: "Windows", darwin: "macOS", linux: "Linux" };
  return {
    platform: platformNames[PLATFORM] || PLATFORM,
    architecture: os.arch(),
    hostname: os.hostname(),
    uptimeSeconds,
    uptimeFormatted: formatUptime(uptimeSeconds),
    freeMemMB: Math.round(os.freemem() / 1024 / 1024),
    totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
    cpuCount: os.cpus().length,
  };
}

/**
 * Advanced Device Capabilities
 */

async function mediaControl({ action = "play_pause" } = {}, { runImpl = run, platform = PLATFORM } = {}) {
  const act = String(action || "play_pause").toLowerCase().trim();
  if (!["play_pause", "next", "previous", "prev", "stop"].includes(act)) {
    throw new Error("action must be one of: play_pause, next, previous, stop");
  }
  if (platform === "win32") {
    const { buildWindowsMediaScript } = require("./windowsMedia");
    const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", buildWindowsMediaScript(act)], { timeout: 15_000 });
    let result;
    try { result = JSON.parse(String(output || "").trim()); }
    catch { throw new Error("Windows returned an unreadable media-control result."); }
    if (result.code === "NO_MEDIA_SESSION") {
      throw new Error("No active Windows media player was found. Open or start music or video in a player, then try again.");
    }
    if (result.code === "MEDIA_ACTION_UNVERIFIED") {
      throw new Error("Windows accepted the media request, but SIA could not confirm that playback changed. Check the player before retrying to avoid repeating the action.");
    }
    if (result.code === "MEDIA_ACTION_REJECTED") {
      throw new Error("The current Windows media player rejected the request.");
    }
    if (result.code === "MEDIA_CONTROL_UNAVAILABLE") {
      throw new Error("SIA could not verify the Windows media request. Check playback before retrying to avoid repeating the action.");
    }
    if (!result.ok) {
      throw new Error("SIA could not verify that playback changed. Check the player before retrying.");
    }
    return {
      success: true,
      accepted: true,
      verified: true,
      action: act,
      player: result.appId || null,
      playbackStatus: result.after || null,
    };
  } else if (platform === "darwin") {
    if (act === "stop") throw new Error("Stop playback is not supported by the macOS media controller.");
    const cmd = act === "next" ? "next track" : (act === "previous" || act === "prev" ? "previous track" : "playpause");
    await runImpl("osascript", ["-e", `tell application "Spotify" to ${cmd}`], { timeout: 10_000 });
    return { success: true, action: act };
  } else if (platform === "linux") {
    const cmd = act === "next" ? "next" : (act === "previous" || act === "prev" ? "previous" : act === "stop" ? "stop" : "play-pause");
    await runImpl("playerctl", [cmd], { timeout: 10_000 });
    return { success: true, action: act };
  }
  throw new Error(`Media controls are not supported on ${platform}.`);
}

async function windowControl({ action = "minimize", title = null } = {}, { runImpl = run, platform = PLATFORM } = {}) {
  const act = String(action || "minimize").toLowerCase().trim();
  if (!["show_desktop", "minimize_all", "minimize", "maximize", "restore", "close"].includes(act)) {
    throw new Error("action must be one of: show_desktop, minimize_all, minimize, maximize, restore, close");
  }
  if (platform === "win32") {
    if (act === "show_desktop" || act === "minimize_all") {
      const script = "$ErrorActionPreference='Stop'; (New-Object -ComObject Shell.Application).MinimizeAll(); 'OK'";
      await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000 });
      return { success: true, action: "show_desktop" };
    }

    const t = title ? String(title).trim() : "";
    const titleLiteral = t.replace(/'/g, "''");
    let cmdShow = 6; // SW_MINIMIZE
    if (act === "maximize") cmdShow = 3;
    else if (act === "restore") cmdShow = 9;

    const selectTargetScript = t
      ? `
$title = '${titleLiteral}'
$hwnd = [WinUtil]::FindTopLevelWindow($title)
if ($hwnd -eq [IntPtr]::Zero) {
  # Some packaged Windows apps (including Calculator) expose their window
  # title through the owning process even when EnumWindows/GetWindowText
  # doesn't return it. Use that same visible title as a fallback target.
  $processWindow = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne [IntPtr]::Zero -and
    -not [string]::IsNullOrWhiteSpace($_.MainWindowTitle) -and
    $_.MainWindowTitle.IndexOf($title, [StringComparison]::OrdinalIgnoreCase) -ge 0
  } | Select-Object -First 1
  if ($processWindow) { $hwnd = $processWindow.MainWindowHandle }
}
if ($hwnd -eq [IntPtr]::Zero) { throw "No open window matched '$title'." }
`
      : `
$hwnd = [WinUtil]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { throw 'No active window was found.' }
`;
    const actionScript = act === "close"
      ? `
$targetProcessId = [WinUtil]::GetWindowProcessId($hwnd)
if ($targetProcessId -eq 0) { throw 'No process owns the target window.' }
if (-not [WinUtil]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'The target window did not accept a close request.' }
$deadline = [DateTime]::UtcNow.AddSeconds(3)
do {
  Start-Sleep -Milliseconds 150
  $windowStillOpen = [WinUtil]::IsWindow($hwnd)
} while ($windowStillOpen -and [DateTime]::UtcNow -lt $deadline)
if ($windowStillOpen) { throw 'The target window is still open; it may have unsaved changes or a confirmation prompt.' }
`
      : `
if (-not [WinUtil]::IsWindow($hwnd)) { throw 'The target window is no longer available.' }
# ShowWindowAsync returns the window's *previous visibility*, not whether the
# request was accepted. A zero return is valid for a hidden/minimized window;
# verify the resulting state below instead of treating that return as failure.
[WinUtil]::ShowWindowAsync($hwnd, ${cmdShow}) | Out-Null
${act === "minimize"
  ? "$deadline = [DateTime]::UtcNow.AddSeconds(3); do { Start-Sleep -Milliseconds 50; $minimized = [WinUtil]::IsIconic($hwnd) } while (-not $minimized -and [DateTime]::UtcNow -lt $deadline); if (-not $minimized) { throw 'Windows did not minimize the target window.' }"
  : act === "maximize"
    ? "$deadline = [DateTime]::UtcNow.AddSeconds(3); do { Start-Sleep -Milliseconds 50; $maximized = [WinUtil]::IsZoomed($hwnd) -and [WinUtil]::IsWindowVisible($hwnd) } while (-not $maximized -and [DateTime]::UtcNow -lt $deadline); if (-not $maximized) { throw 'Windows did not maximize the visible target window.' }"
    : "$deadline = [DateTime]::UtcNow.AddSeconds(3); do { Start-Sleep -Milliseconds 50; $restored = (-not [WinUtil]::IsIconic($hwnd)) -and [WinUtil]::IsWindowVisible($hwnd) } while (-not $restored -and [DateTime]::UtcNow -lt $deadline); if (-not $restored) { throw 'Windows did not restore the target window to a visible state.' }"}
`;
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class WinUtil {
  public delegate bool EnumWindowsCallback(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam);
  static string NormalizeName(string value) {
    var normalized = new StringBuilder();
    foreach (char c in value) if (Char.IsLetterOrDigit(c)) normalized.Append(Char.ToLowerInvariant(c));
    return normalized.ToString();
  }
  public static uint GetWindowProcessId(IntPtr hWnd) {
    uint processId;
    GetWindowThreadProcessId(hWnd, out processId);
    return processId;
  }
  public static IntPtr FindTopLevelWindow(string title) {
    IntPtr match = IntPtr.Zero;
    string requested = NormalizeName(title);
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (!IsWindow(hWnd)) return true;
      int length = GetWindowTextLength(hWnd);
      var text = new StringBuilder(Math.Max(length + 1, 2));
      GetWindowText(hWnd, text, text.Capacity);
      uint processId;
      GetWindowThreadProcessId(hWnd, out processId);
      string processName = "";
      try { processName = Process.GetProcessById((int)processId).ProcessName; } catch { }
      if (NormalizeName(text.ToString()).Contains(requested) || NormalizeName(processName).Contains(requested)) {
        match = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return match;
  }
}';
${selectTargetScript}
${actionScript}
'OK'
`;
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000 });
    return { success: true, action: act, target: title || "active_window", verified: true };
  } else if (platform === "darwin") {
    if (act === "show_desktop" || act === "minimize_all") {
      await runImpl("osascript", ["-e", `tell application "System Events" to set visible of every process whose visible is true to false`], { timeout: 10_000 });
      return { success: true, action: "show_desktop" };
    }
    return { success: false, error: `The ${act} window action is not supported on macOS.` };
  }
  return { success: false, error: `Window controls are not supported on ${platform}.` };
}

function writeClipboard(command, value, spawnImpl = spawn) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(command, [], { windowsHide: true });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`${command} exited with code ${code}.`));
      });
      child.stdin.end(Buffer.from(String(value ?? ""), "utf8"));
    } catch (error) {
      reject(error);
    }
  });
}

async function clipboardControl({ action = "get", text = "" } = {}, { runImpl = run, runRawImpl = runRaw, spawnImpl = spawn, platform = PLATFORM } = {}) {
  const act = String(action || "get").toLowerCase().trim();
  if (!["get", "read", "set", "copy", "clear"].includes(act)) {
    throw new Error("action must be one of: get, set, clear");
  }
  if (platform === "win32") {
    if (act === "get" || act === "read") {
      const script = "$clip = [string](Get-Clipboard -Raw); [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($clip)))";
      const encoded = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 6000 });
      return { success: true, action: "get", text: Buffer.from(String(encoded || ""), "base64").toString("utf8") };
    } else if (act === "set" || act === "copy") {
      await writeClipboard("clip.exe", text, spawnImpl);
      return { success: true, action: "set", text };
    } else if (act === "clear") {
      await writeClipboard("clip.exe", "", spawnImpl);
      return { success: true, action: "clear" };
    }
  } else if (platform === "darwin") {
    if (act === "get" || act === "read") {
      const out = await runRawImpl("pbpaste", [], { timeout: 6000 });
      return { success: true, action: "get", text: out };
    } else if (act === "clear") {
      await writeClipboard("pbcopy", "", spawnImpl);
      return { success: true, action: "clear" };
    } else {
      await writeClipboard("pbcopy", text, spawnImpl);
      return { success: true, action: "set", text };
    }
  }
  return { success: false, error: `Clipboard controls are not supported on ${platform}.` };
}

async function setBrightness({ percent = 50 } = {}, { runImpl = run, platform = PLATFORM } = {}) {
  const requested = Number(percent);
  if (!Number.isFinite(requested)) throw new Error("percent must be a number from 0 to 100");
  const pct = Math.max(0, Math.min(100, Math.round(requested)));
  if (platform === "win32") {
    const script = `
$ErrorActionPreference = 'Stop'
$report = $null
try {
  $monitor = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Where-Object { $_.Active } | Select-Object -First 1
  if (-not $monitor) {
    $report = @{ success = $false; code = 'NO_COMPATIBLE_DISPLAY' }
  } else {
    $methods = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods |
      Where-Object { $_.Active -and $_.InstanceName -eq $monitor.InstanceName } | Select-Object -First 1
    if (-not $methods) {
      $report = @{ success = $false; code = 'NO_BRIGHTNESS_METHOD' }
    } else {
      $supportedLevels = @($monitor.Level | ForEach-Object { [int]$_ })
      if ($supportedLevels.Count -gt 0) {
        $target = $supportedLevels | Sort-Object { [Math]::Abs($_ - ${pct}) } | Select-Object -First 1
      } else {
        $target = ${pct}
      }
      $setResult = Invoke-CimMethod -InputObject $methods -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = [byte]$target }
      $returnValue = if ($setResult -and $null -ne $setResult.ReturnValue) { [int]$setResult.ReturnValue } else { $null }
      if ($null -ne $returnValue -and $returnValue -ne 0) {
        $report = @{ success = $false; code = 'WMI_REJECTED'; returnValue = $returnValue }
      } else {
        $deadline = [DateTime]::UtcNow.AddSeconds(4)
        $current = $null
        $verified = $false
        do {
          $current = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness |
            Where-Object { $_.Active -and $_.InstanceName -eq $monitor.InstanceName } | Select-Object -First 1
          if ($current -and [int]$current.CurrentBrightness -eq [int]$target) { $verified = $true; break }
          Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        $report = @{
          success = $verified
          code = if ($verified) { 'BRIGHTNESS_VERIFIED' } else { 'BRIGHTNESS_UNVERIFIED' }
          brightness = if ($current) { [int]$current.CurrentBrightness } else { $null }
          requestedBrightness = ${pct}
          targetBrightness = [int]$target
        }
      }
    }
  }
} catch {
  $report = @{ success = $false; code = 'BRIGHTNESS_CONTROL_FAILED' }
}
$report | ConvertTo-Json -Compress
`;
    let output;
    try {
      output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000 });
    } catch {
      return { success: false, brightness: null, requestedBrightness: pct, verified: false, error: "Windows could not confirm the display brightness change." };
    }
    let result;
    try { result = JSON.parse(String(output || "").trim()); }
    catch { return { success: false, brightness: null, requestedBrightness: pct, verified: false, error: "Windows returned an unreadable brightness result." }; }
    if (result.code === "NO_COMPATIBLE_DISPLAY" || result.code === "NO_BRIGHTNESS_METHOD") {
      return { success: false, brightness: null, requestedBrightness: pct, verified: false, error: "This display does not expose a Windows brightness control." };
    }
    if (result.code === "WMI_REJECTED") {
      const returnValue = result.returnValue !== null && result.returnValue !== undefined && Number.isFinite(Number(result.returnValue))
        ? Number(result.returnValue)
        : null;
      return {
        success: false,
        brightness: Number.isFinite(result.brightness) ? result.brightness : null,
        requestedBrightness: pct,
        verified: false,
        returnValue,
        error: `Windows rejected the brightness request${returnValue === null ? "" : ` (WMI code ${returnValue})`}.`,
      };
    }
    if (result.code === "BRIGHTNESS_UNVERIFIED") {
      return { success: false, brightness: Number.isFinite(result.brightness) ? result.brightness : null, requestedBrightness: pct, verified: false, error: "Windows accepted the brightness request, but the display did not report the requested level. Check the display before retrying." };
    }
    if (result.code !== "BRIGHTNESS_VERIFIED" || result.success !== true || !Number.isFinite(result.brightness)) {
      return { success: false, brightness: Number.isFinite(result.brightness) ? result.brightness : null, requestedBrightness: pct, verified: false, error: "Windows could not verify the display brightness change." };
    }
    return { success: true, brightness: result.brightness, requestedBrightness: pct, verified: true };
  }
  return { success: false, error: `Brightness control is not supported on ${platform}; a compatible Windows WMI display is required.` };
}

async function lockWorkstation(_params = {}, { runImpl = run, platform = PLATFORM } = {}) {
  if (platform === "win32") {
    const script = `Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class Lock { [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)] public static extern bool LockWorkStation(); }'; if ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { throw 'The SIA Desktop Companion is running outside the signed-in Windows desktop. Start it as the logged-in user to lock this PC.' }; if (-not [Lock]::LockWorkStation()) { $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error(); throw "Windows refused the lock request (error $code)." }; 'OK'`;
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script.replace(/\r?\n/g, " ")], { timeout: 30_000 });
    return { success: true, requestAccepted: true, verified: false };
  } else if (platform === "linux") {
    await runImpl("loginctl", ["lock-session"], { timeout: 30_000 });
    return { success: true, requestAccepted: true, verified: false };
  }
  throw new Error(`Lock workstation is not supported on ${platform}.`);
}

async function listRunningApps(_params = {}, { runImpl = run, platform = PLATFORM } = {}) {
  if (platform === "win32") {
    const { WINDOWS_INVENTORY_SCRIPT: script } = require("./windowInventory");
    let out;
    try {
      // PowerShell startup can be slow on some Windows machines. Keep this
      // below the desktop bridge's command timeout, but don't turn a timeout
      // into a successful empty list.
      out = await runImpl(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: 45_000 },
      );
    } catch {
      throw new Error("Could not read open application windows; the Windows process query timed out or failed.");
    }
    let apps;
    try {
      const parsed = JSON.parse(out);
      apps = Array.isArray(parsed) ? parsed : [parsed];
      if (!apps.every(a => a && Number.isInteger(a.Id) && typeof a.MainWindowTitle === "string" && a.MainWindowTitle.trim() && typeof a.ProcessName === "string")) {
        throw new Error("Invalid window record");
      }
    } catch {
      throw new Error("The Windows process query returned unreadable data.");
    }
    return {
      success: true,
      count: apps.length,
      scope: "desktop_windows",
      observedAt: new Date().toISOString(),
      windows: apps.map(a => ({ pid: a.Id, name: a.ProcessName, title: a.MainWindowTitle, minimized: a.Minimized === true })),
    };
  }
  return { success: false, windows: [] };
}

module.exports = {
  openApp,
  closeApp,
  openUrl,
  searchWeb,
  setVolume,
  adjustVolume,
  systemPower,
  takeScreenshot,
  getSystemInfo,
  formatUptime,
  focusExistingWindow,
  mediaControl,
  windowControl,
  clipboardControl,
  setBrightness,
  lockWorkstation,
  listRunningApps,
  resolveApp,
  normalizeAppName,
  normalizeLaunchTarget,
  normalizeUrl,
  webSearchUrl,
  WEB_SERVICES,
  KNOWN_APPS: [...Object.keys(APP_MAP[PLATFORM] || {}), ...Object.keys(WEB_SERVICES)],
};
