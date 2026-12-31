const path = require("path");
const system = require("./deviceControl/handlers/system");
const files = require("./deviceControl/handlers/files");
const scripts = require("./deviceControl/handlers/scripts");
const desktopBridge = require("./deviceControl/desktopBridge");
const browserBridge = require("./deviceControl/browserBridge");
const { executeAction } = require("./deviceControl/executor");
const { actionResultSucceeded } = require("./deviceControl/resultStatus");
const { parseWhatsAppMessageRequest } = require("./whatsappIntent");
const { normalizeDeviceRequest, deviceSpecsCommand, windowInventoryCommand } = require("./classifier");
const { splitCompoundClauses, linkedSiteSearch, isPageTitleRequest } = require("./taskClauses");
const { isHostedRuntime } = require("./deviceControl/runtimeEnvironment");
const { videoRequest, playYouTube, containsAnotherTask } = require("./browserPlayback");
const systemStatusCommand = /^(?:(?:show|get|check)\s+(?:(?:my|the)\s+)?)?(?:system\s+(?:diagnostic|info(?:rmation)?|status)|hardware\s+diagnostic)$/i;
const systemCapacityQuestion = /^how\s+much\s+(?:ram|memory|storage|disk\s+space)\s+(?:does\s+)?(?:this|my|the)\s+(?:pc|computer|laptop|device|machine)\b.*$/i;

/**
 * FAST-PATH DETERMINISTIC TASK DISPATCHER
 * -----------------------------------------------------
 * Directly executes deterministic owner commands across apps, websites,
 * files/folders, shell/terminal, UI typing/keys/scrolling, media, volume,
 * brightness and clipboard. Messaging is handled by the WhatsApp router.
 */

function cleanCommandRaw(text) {
  return normalizeDeviceRequest(text || "")
    .replace(/^(open|launch|start|switch to|go to)\s+(?:what['’]?s\s+app|what['’]sapp)(?=\s*(?:web)?[.?!]*$)/i, "$1 whatsapp")
    .replace(/[.?!]+$/g, "")
    .replace(/\s+(?:for me(?:\s+please)?|please)$/i, "")
    .trim();
}

function cleanCommand(text) {
  return cleanCommandRaw(text).toLowerCase();
}

// Only complete, read-only questions can overlap the prompt save. The more
// permissive capacity pattern accepts extra words, so keep it sequential.
function isPcStatusRequest(rawText) {
  const text = cleanCommandRaw(rawText);
  return systemStatusCommand.test(text) || deviceSpecsCommand.test(text) || windowInventoryCommand.test(text);
}

function cleanOpenTarget(value) {
  let target = String(value || "").trim();
  // Verification wording describes the requested outcome; it is not part of
  // the app's name. The desktop handler still verifies a visible window.
  target = target.replace(/\s+(?:and\s+)?(?:confirm|verify)\b[\s\S]*$/i, "");
  target = target.replace(/\s+(?:on|in)\s+(?:(?:my|this|the)\s+)?(?:pc|computer|laptop|device)\s*$/i, "");
  target = target.replace(/\s+(?:for\s+me(?:\s+please)?|please)$/i, "");
  return target.trim();
}

function stepSucceeded(result) {
  return actionResultSucceeded(result);
}

function failureText(result, fallback) {
  const nested = result && typeof result === "object" ? result.result : null;
  const error = result?.error || nested?.error;
  if (/desktop companion timed out/i.test(error || "")) {
    return "I didn't receive confirmation from your PC in time. Check the PC before retrying to avoid repeating the action.";
  }
  if (/disconnected before confirming|could not verify|couldn't verify/i.test(error || "")) return error;
  return error
    ? `The action did not complete: ${error}`
    : `${fallback}; the action reported that it did not complete.`;
}

function phoneLaunchIntent(value) {
  return /^(?:open|launch|start|switch to|bring up|go to|visit)\s+.+?\s+(?:on|in|using|via|through)\s+(?:(?:my|the|this|a|an)\s+)?(?:android|phone|mobile|paired\s+phone|iphone)\b/i.test(value);
}

function nativeAppLaunchIntent(value) {
  const match = String(value || "").trim().match(/^(?:open|launch|switch to|start|bring up)\s+([a-zA-Z0-9.\s_-]+)$/i);
  const app = match?.[1] ? system.normalizeLaunchTarget(cleanOpenTarget(match[1])) : null;
  if (!app || splitCompoundClauses(value).length !== 1) return null;
  return system.resolveApp(app, { isDesktopCompanion: true }) ? app : null;
}

function browserAppLaunchIntent(value) {
  const match = String(value || "").trim().match(/^(?:open|launch|switch to|start|bring up|go to|visit)\s+([a-zA-Z0-9.:/_\-\s]+?)(?:\s+(?:and|with)\s+(?:search|query|play|order|buy)\s+(.+))?$/i);
  const app = match?.[1] ? system.normalizeLaunchTarget(match[1]) : null;
  if (!app || system.resolveApp(app) || /^(?:calculator|calculater|calc|notepad|explorer|file explorer)$/i.test(app)) return null;
  return system.WEB_SERVICES[app] || /^https?:\/\//i.test(app) || /\.[a-z]{2,}(?:\/|$)/i.test(app) ? app : null;
}

function explicitUrlLaunch(value) {
  const match = String(value || "").trim().match(/^(https?:\/\/[^\s<>"']+)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  const suffix = String(match[2] || "");
  const reuseOnly = /\b(?:already\s+open|existing\s+(?:browser\s+)?tab|reuse|no\s+new\s+tabs?|(?:do\s+not|don't|never)\s+(?:open|create|reload)\b)/i.test(suffix);
  return { url: match[1].replace(/[.,!?;]+$/, ""), reuseOnly };
}

function appLaunchExecutionFailure(app, kind, error) {
  const detail = error?.message || "the companion did not confirm the launch";
  return {
    action: kind === "browser" ? "open_url" : "open_app",
    params: { app },
    summary: `SIA could not open ${app}`,
    result: { ok: false, error: detail },
  };
}

async function executeIntentWithDeviceError(rawInput, context) {
  try {
    const step = await executeSingleIntent(rawInput, context);
    if (step?.action === "open_url" || step?.action === "open_app") {
      // Keep the page reference in this plan only, outside saved tool results.
      if (context.browserPlan) {
        context.browserPlan.navigationId = step.result?.navigationId;
        context.browserPlan.openedSite = step.action === "open_url" || step.result?.mode === "website_opened";
      }
      if (step.result?.navigationId) delete step.result.navigationId;
    }
    return step;
  } catch (error) {
    const app = nativeAppLaunchIntent(rawInput);
    if (isHostedRuntime() && app) return appLaunchExecutionFailure(app, "desktop", error);
    const website = browserAppLaunchIntent(rawInput);
    if (isHostedRuntime() && website) return appLaunchExecutionFailure(website, "browser", error);
    throw error;
  }
}

// All OS actions go through the registry. On a hosted deployment this sends
// them to the paired PC; locally it invokes the same registered handler.
function dispatchDeviceAction(action, params, context = {}) {
  const pageAction = action.startsWith("ui_");
  const navigationId = pageAction ? context.browserPlan?.navigationId : null;
  // A legacy companion may open a site without identifying the resulting
  // tab. Never send the next step to whichever tab happens to be active.
  // Standalone controls and local desktop input do not require a tab ID.
  if (pageAction && context.browserPlan?.openedSite && !navigationId &&
      (action === "ui_read_screen" || isHostedRuntime() || browserBridge.isConnected(context.sessionId))) {
    return { ok: false, error: "I could not verify which tab opened. I stopped before acting on it. Reload SIA Companion in your browser’s extensions, then refresh SIA. If this continues, update the extension." };
  }
  return executeAction(action, navigationId ? { ...params, target: "browser" } : params,
    { sessionId: context.sessionId, ownerId: context.ownerId, navigationId });
}

function actionPayload(response) {
  return response?.result ?? response;
}

const browserNavigationKeys = ["Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
function browserNavigationKey(command) {
  const key = command.match(/^press\s+(?:the\s+)?([a-z]+)(?:\s+key)?$/i)?.[1]?.toLowerCase();
  return key && browserNavigationKeys.find(name => name.toLowerCase() === key);
}

function hostedDeviceTaskError(text) {
  const patterns = [
    /^(?:mute|unmute|set\s+volume|turn\s+(?:the\s+)?volume|volume\s+(?:up|down|to)|increase\s+(?:the\s+)?volume|decrease\s+(?:the\s+)?volume|raise\s+(?:the\s+)?volume|lower\s+(?:the\s+)?volume)/i,
    /^(?:play\/pause|play or pause|toggle playback|pause(?: music| playback)?|resume(?: music| playback)?|unpause|next track|next song|skip song|skip track|previous track|previous song|stop music|stop playback)$/i,
    /^(?:take\s+)?screenshot$|^capture\s+screen$/i,
    /^(?:show\s+desktop|minimi[sz]e|maximi[sz]e|restore|close\s+active\s+window|lock\s+(?:(?:my|the|this)\s+)?(?:screen|pc|computer|workstation))/i,
    /^(?:read|get|check|view|clear|empty)\s+clipboard|^copy\s+.+\s+to\s+clipboard$/i,
    windowInventoryCommand,
    systemStatusCommand, systemCapacityQuestion, deviceSpecsCommand,
    /^(?:set|adjust|change)\s+brightness|^(?:dim|brighten)\s+(?:the\s+)?(?:screen|display)|^brightness\s+\d/i,
    /^(?:shut\s+down|shutdown|restart|reboot|put\s+.+\s+to\s+sleep)$/i,
    /^(?:type\s+.+|press\s+.+)/i,
    /^(?:run\s+command|run\s+terminal|execute\s+command|execute|exec|run\s+shell|powershell|cmd)\s+/i,
  ];
  const clauses = splitCompoundClauses(text);
  // The hosted executor checks the browser connection for scroll and
  // navigation keys. Requiring a PC first would block browser-only sessions.
  return clauses.some(clause => !browserNavigationKey(clause) &&
    (patterns.some(pattern => pattern.test(clause)) || Boolean(nativeAppLaunchIntent(clause))));
}

// Keep irreversible/external actions on the device-agent path, where the
// action registry can pause for explicit approval before a handler runs.
// Fast dispatch must never sidestep the approval boundary used by model tools.
const APPROVAL_GATED_FAST_INTENTS = [
  // Shopping requests need the tool-using agent so it can inspect the actual
  // listing/cart. They must not be reported as complete after merely opening
  // a search page; final payment is handled by the approval-gated submit_order tool.
  /\b(?:place\s+(?:an?\s+)?order|checkout|check\s+out)\b/i,
  /\b(?:buy|purchase|order|shop\s+for)\s+.+/i,
  /\badd\s+(?:.+?\s+)?to\s+(?:(?:my|the)\s+)?(?:cart|basket|bag)\b/i,
  /\b(?:find|search|compare|check)\b.+\b(?:cheapest|(?:least|less|lowest|best)\s+price|price\s+comparison|cheaper)\b/i,
  /\b(?:least|less|lowest|cheapest|best)\s+(?:priced\s+)?(?:price|deal|offer)\b/i,
  /\b(?:search|look)\s+(?:everywhere|all\s+(?:the\s+)?(?:stores|shops|retailers))\b/i,
  /\badd\s+(?:it|that|the\s+(?:cheapest|lowest|selected)\s+(?:one|option|item))\s+to\s+(?:(?:my|the)\s+)?(?:cart|basket|bag)\b/i,
  /^(?:send|text|message|tell)\b.*\bwhatsapp\b/i,
  /^(?:create|write|make|save|touch)\s+(?:a\s+)?file\b/i,
  /^(?:write|save)\s+.+\s+(?:to|in|into)\s+(?:file\s+)?[a-zA-Z0-9_.\-\\/:~]+$/i,
  /^(?:create|make|touch)\s+(?:a\s+)?(?:folder|directory|dir)\b/i,
  /^(?:read|cat|show|view)\s+(?:the\s+)?file\b/i,
  /^(?:list|show)\s+(?:all\s+)?(?:files|folders|contents|dir|directory)\b/i,
  /^(?:move|rename)\s+(?:file\s+)?[^\s]+\s+to\s+[^\s]+$/i,
  /^(?:delete|remove)\s+(?:the\s+)?(?:file|folder|directory)\b/i,
  /^(?:run\s+command|run\s+terminal|execute\s+command|execute|exec|run\s+shell|powershell|cmd)\s+/i,
  /^(?:(?:check\s+)?git\s+(?:status|log)|check\s+my\s+ip|my\s+ip|ipconfig|check\s+ip|check\s+disk(?:\s+space)?|disk\s+space|whoami|hostname|ping\s+\S+)/i,
  /\bclipboard\b/i,
  /^press\s+(?:the\s+)?(?:enter|return)(?:\s+key)?$/i,
  /^(?:call|dial)\s+.+$/i,
  /^(?:close|quit|exit|kill)\s+.+$/i,
  /^(?:shut\s+down|shutdown|restart|reboot|put\s+.+\s+to\s+sleep)$/i,
];

function needsApprovalBeforeFastDispatch(text) {
  return splitCompoundClauses(text).some((clause) =>
    parseWhatsAppMessageRequest(clause).recognized
      || APPROVAL_GATED_FAST_INTENTS.some((pattern) => pattern.test(clause))
  );
}

function isSafeDeterministicFastIntent(rawText) {
  const text = cleanCommandRaw(rawText);
  if (!text || phoneLaunchIntent(text) || needsApprovalBeforeFastDispatch(text) || splitCompoundClauses(text).length !== 1) return false;

  if (/^(?:open|launch|start)\s+(?:my|your)\s+calendar$/i.test(text)) return true;
  if (explicitUrlLaunch(text)) return true;
  if (pageReadRequest(text)) return true;
  const search = linkedSiteSearch(text);
  if (search) return Boolean(system.webSearchUrl(search.site, "query")) && !containsAnotherTask(search.query);
  const query = videoRequest(text);
  if (query) return !containsAnotherTask(query);

  const openMatch = text.match(/^(?:open|launch|switch to|start|bring up|go to|visit)\s+(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N}\s&'()._+-]*)$/iu);
  if (openMatch) {
    const app = system.normalizeLaunchTarget(cleanOpenTarget(openMatch[1]));
    if (/^(?:my|your)\s+/i.test(app)) return false;
    if (system.resolveApp(app, { isDesktopCompanion: true }) || system.WEB_SERVICES[app]) return true;
  }

  return [
    /^(?:type\s+.+|press\s+(?:the\s+)?[a-z0-9+_-]+(?:\s+key)?|scroll\s+(?:up|down)(?:\s+\d+)?)$/i,
    /^(?:mute(?:\s+(?:the\s+)?(?:volume|sound))?|unmute(?:\s+(?:the\s+)?(?:volume|sound))?|set\s+(?:the\s+)?volume\s+(?:to\s+)?\d+%?|volume\s+(?:to\s+)?\d+%?|volume\s+(?:up|down)|turn\s+(?:the\s+)?volume\s+(?:up|down)|(?:increase|raise|decrease|lower)\s+(?:the\s+)?volume(?:\s+by\s+\d+%?)?)$/i,
    /^(?:take\s+(?:a\s+)?screenshot|capture\s+screen|screenshot)$/i,
    systemStatusCommand, systemCapacityQuestion, deviceSpecsCommand,
    /^(?:show\s+desktop|minimi[sz]e(?:\s+(?:(?:the|my)\s+)?(?:this|that|active|current)\s+(?:window|app|application))?|minimi[sz]e\s+(?:(?:the|my)\s+)?window|maximi[sz]e\s+(?:this\s+|the\s+|active\s+|current\s+)?(?:window|app|application)|restore\s+(?:this\s+|the\s+|active\s+|current\s+)?(?:window|app|application)|minimi[sz]e|maximi[sz]e|restore)$/i,
    /^(?:minimi[sz]e|maximi[sz]e|restore)\s+(?:(?:the|my)\s+)?[\p{L}\p{N}][\p{L}\p{N}\s._-]*(?:\s+(?:window|app|application))?$/iu,
    /^(?:lock\s+(?:(?:my|the|this)\s+)?(?:screen|pc|computer|workstation)|lock\s+(?:my|the|this)\s+machine)$/i,
    /^(?:set|adjust|change)\s+brightness(?:\s+to)?\s+\d+%?|(?:dim|brighten)\s+(?:the\s+)?(?:screen|display)|brightness\s+\d+%?$/i,
    /^(?:play\/pause|play or pause|toggle playback|pause(?: music| playback)?|resume(?: music| playback)?|unpause|next track|next song|skip song|skip track|previous track|previous song|prev track|prev song|stop music|stop playback|stop media)$/i,
    windowInventoryCommand,
  ].some((pattern) => pattern.test(text));
}

async function searchWebsite(platform, query, context, { literalTranslation = false } = {}) {
  if (!literalTranslation && containsAnotherTask(query)) {
    return appLaunchExecutionFailure(platform, "browser",
      new Error("The search appears to contain another task. Quote the exact search terms or give the tasks separately. No search was sent."));
  }
  try {
    const url = system.webSearchUrl(platform, query);
    if (!url) {
      return appLaunchExecutionFailure(platform, "browser",
        new Error("I don't know how to search " + platform + " directly. Give me its search page URL or choose another website."));
    }
    const result = await system.openUrl({ url }, { sessionId: context.sessionId, ownerId: context.ownerId });
    return { action: "open_url", params: { query, platform },
      summary: 'Opened ' + platform + ' for "' + query + '"', result };
  } catch (error) {
    return appLaunchExecutionFailure(platform, "browser", error);
  }
}

function pageReadRequest(text) {
  if (isPageTitleRequest(text)) {
    return { target: "browser", titleOnly: true };
  }
  const table = text.match(/^(?:read|get|extract|show)\s+(?:the\s+)?(.{1,300}?)\s+(?:fields?\s+)?(?:from|in)\s+(?:the\s+)?(?:visible\s+)?(?:([\p{L}\p{N} -]{1,64})\s+)?table on (?:the )?(?:current|active) browser page(?:\.\s*return all (?:\w+ )?values)?$/iu);
  if (!table) return null;
  const tableFields = table[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(x => x.trim());
  if (tableFields.length > 10 || tableFields.some(name => !/^[\p{L}\p{N}][\p{L}\p{N} .()/-]{0,63}$/u.test(name))) return null;
  return { target: "browser", tableFields, ...(table[2] ? { tableName: table[2].trim() } : {}) };
}

async function readBrowserPage(params, context) {
  const step = { action: "ui_read_screen", params };
  const fail = error => ({ ...step, summary: error, result: { ok: false, error } });
  const reply = await dispatchDeviceAction("ui_read_screen", params, context);
  if (!reply?.ok) return fail(reply?.error || "The browser did not confirm the page read.");
  if (params.titleOnly) {
    const title = typeof reply.result?.title === "string" && reply.result.title.trim();
    if (!title) return fail("The current browser page has no readable title.");
    return { ...step, summary: title, result: { ok: true, title } };
  }
  const fields = reply.result?.fields;
  if (!Array.isArray(fields) || fields.length !== params.tableFields.length ||
      fields.some((field, i) => field?.name !== params.tableFields[i] ||
        typeof field.value !== "string" || !field.value.trim() || field.value.length > 2200)) {
    return fail("I couldn't verify all the table fields. Check that SIA Companion 1.5.15 or later is loaded.");
  }
  return { ...step, summary: fields.map(field => field.name + ": " + field.value).join("\n"), result: { ok: true, fields } };
}

async function executeSingleIntent(rawInput, context = {}) {
  const raw = (rawInput || "").trim();
  const text = raw.toLowerCase();
  if (!text) return null;

  const pageRead = pageReadRequest(raw);
  if (pageRead) return readBrowserPage(pageRead, context);

  // 1A. "open <app> and type <text>"
  const openAndTypeMatch = raw.match(/^(?:open|launch|switch to|start)\s+([a-zA-Z0-9.\s_-]+?)\s+and\s+type\s+(.+)$/i);
  if (openAndTypeMatch) {
    const appName = openAndTypeMatch[1].trim();
    const toType = openAndTypeMatch[2].trim().replace(/^["']|["']$/g, "");
    const openRes = await system.openApp({ app: appName }, { sessionId: context.sessionId, ownerId: context.ownerId });
    if (!stepSucceeded(openRes)) {
      return {
        action: "open_and_type",
        params: { app: appName, text: toType },
        summary: `Could not open ${appName}; typing was skipped.`,
        result: {
          open: openRes,
          type: { ok: false, error: "Skipped because the requested app did not open." },
        },
      };
    }
    await new Promise((r) => setTimeout(r, 550));
    // The preceding step explicitly launched a native app, so send typing to
    // that PC surface even when a browser companion is also connected.
    const typeRes = await executeAction("ui_type", { text: toType, target: "desktop" }, { sessionId: context.sessionId, ownerId: context.ownerId });
    return {
      action: "open_and_type",
      params: { app: appName, text: toType },
      summary: `Opened ${appName} and typed "${toType.slice(0, 60)}"`,
      result: { open: openRes, type: typeRes },
    };
  }

  // A navigation receipt alone cannot establish playback.
  const video = videoRequest(raw, context.playbackHistory);
  if (video) return playYouTube(video, context.sessionId);

  // 1B. "open <app> and (place order for|order|buy|purchase|search|find|play) <item>"
  const openSearch = linkedSiteSearch(raw);
  if (openSearch) return searchWebsite(openSearch.site, openSearch.query, context);
  const openAndActionMatch = raw.match(/^(?:open|launch|go to)\s+([a-zA-Z0-9.\s]+?)\s+and\s+(?:place\s+order\s+for|order|buy|purchase|shop\s+for|play)\s+(.+)$/i);
  if (openAndActionMatch) {
    const platform = openAndActionMatch[1].trim().toLowerCase();
    const item = openAndActionMatch[2].trim();
    const res = await system.openApp({ app: platform, query: item }, { sessionId: context.sessionId, ownerId: context.ownerId });
    const prettyPlatform = platform.charAt(0).toUpperCase() + platform.slice(1);
    if (/\band\s+play\s+/i.test(raw)) return unverifiedPlayback(platform, item, res);
    return {
      action: "open_app",
      params: { app: platform, query: item },
      summary: `Opened ${prettyPlatform} with ${item} ready on screen`,
      result: res,
    };
  }

  // Messaging runs only through the verified WhatsApp submission path.
  // The fast dispatcher must never guess a recipient or invent a body.

  // 3. File & Folder Operations (sandboxed to SIA_DEVICE_ROOT)
  // 3a. Create / write file: "create file X with Y", "write 'Y' to file X", "save Y in X"
  const createFileWithMatch = raw.match(/^(?:create|write|make|save)\s+(?:a\s+)?file\s+([^\s]+(?:\s+on\s+(?:desktop|downloads|documents))?)\s+(?:with(?:\s+content|\s+text)?|containing|saying)\s+(.+)$/i);
  if (createFileWithMatch) {
    let targetFile = createFileWithMatch[1].trim();
    const onFolder = targetFile.match(/^(.+?)\s+on\s+(desktop|downloads|documents)$/i);
    if (onFolder) {
      targetFile = path.join(files.resolvePath(onFolder[2]), onFolder[1].trim());
    }
    const content = createFileWithMatch[2].trim().replace(/^["']|["']$/g, "");
    const res = await files.writeFile({ file: targetFile, content });
    return {
      action: "write_file",
      params: { file: res.file || targetFile, content },
      summary: res.success ? `Created file ${res.file}` : `Failed to create file: ${res.error}`,
      result: res,
    };
  }

  const writeToFileMatch = raw.match(/^(?:write|save)\s+(.+?)\s+(?:to|in|into)\s+(?:file\s+)?([a-zA-Z0-9_.\-\\/:~]+)$/i);
  if (writeToFileMatch && !text.includes("clipboard")) {
    const content = writeToFileMatch[1].trim().replace(/^["']|["']$/g, "");
    const targetFile = writeToFileMatch[2].trim();
    const res = await files.writeFile({ file: targetFile, content });
    return {
      action: "write_file",
      params: { file: res.file || targetFile, content },
      summary: res.success ? `Wrote ${res.bytesWritten} bytes to ${res.file}` : `Failed to write file: ${res.error}`,
      result: res,
    };
  }

  const createEmptyFileMatch = raw.match(/^(?:create|make|touch)\s+(?:a\s+)?file\s+(?:named\s+|called\s+)?([^\s]+)(?:\s+on\s+(desktop|downloads|documents))?$/i);
  if (createEmptyFileMatch) {
    let targetFile = createEmptyFileMatch[1].trim();
    if (createEmptyFileMatch[2]) {
      targetFile = path.join(files.resolvePath(createEmptyFileMatch[2]), targetFile);
    }
    const res = await files.writeFile({ file: targetFile, content: "" });
    return {
      action: "write_file",
      params: { file: res.file || targetFile, content: "" },
      summary: res.success ? `Created file ${res.file}` : `Failed to create file: ${res.error}`,
      result: res,
    };
  }

  // 3b. Create folder: "create folder X", "mkdir X"
  const mkdirMatch = raw.match(/^(?:create|make)\s+(?:a\s+)?(?:folder|directory|dir)\s+(?:named\s+|called\s+)?([^\s]+)(?:\s+on\s+(desktop|downloads|documents))?$/i);
  if (mkdirMatch) {
    let folderPath = files.resolvePath(mkdirMatch[1].trim());
    if (mkdirMatch[2]) {
      folderPath = path.join(files.resolvePath(mkdirMatch[2]), mkdirMatch[1].trim());
    }
    const createResult = await files.createFolder({ dir: folderPath });
    const success = createResult.success === true;
    return {
      action: "create_folder",
      params: { dir: folderPath },
      summary: success
        ? `Created folder ${createResult.dir}`
        : `Failed to create folder: ${createResult.error || "No completion confirmed."}`,
      result: { ...createResult, ok: success },
    };
  }

  // 3c. Read file: "read file X"
  const readFileMatch = raw.match(/^(?:read|cat|show|view)\s+(?:the\s+)?file\s+(.+)$/i);
  if (readFileMatch) {
    const filePath = readFileMatch[1].trim().replace(/^["']|["']$/g, "");
    const res = await files.readFile({ file: filePath });
    const preview = res.content ? res.content.slice(0, 600) : res.error;
    return {
      action: "read_file",
      params: { file: filePath },
      summary: res.error ? `Could not read ${filePath}: ${res.error}` : `Contents of ${res.file}:\n\`\`\`\n${preview}\n\`\`\``,
      result: res,
    };
  }

  // 3d. List directory: "list files in X", "list dir X", "show files in X"
  const listDirMatch = raw.match(/^(?:list|show)\s+(?:all\s+)?(?:files|folders|contents|dir|directory)(?:\s+in)?\s*(.*)$/i);
  if (listDirMatch && !text.includes("running apps") && !text.includes("open windows")) {
    const dirArg = (listDirMatch[1] || ".").trim() || ".";
    const res = await files.listDir({ dir: dirArg });
    const names = (res.entries || []).slice(0, 20).map((e) => `${e.type === "dir" ? "[DIR]" : "[FILE]"} ${e.name}`).join(", ");
    return {
      action: "list_dir",
      params: { dir: dirArg },
      summary: res.error ? `Failed to list ${dirArg}: ${res.error}` : `${res.dir} (${res.entries.length} items): ${names || "empty"}`,
      result: res,
    };
  }

  // 3e. Move / rename file
  const moveFileMatch = raw.match(/^(?:move|rename)\s+(?:file\s+)?([^\s]+)\s+to\s+([^\s]+)$/i);
  if (moveFileMatch) {
    const res = await files.moveFile({ from: moveFileMatch[1], to: moveFileMatch[2] });
    return {
      action: "move_file",
      params: { from: moveFileMatch[1], to: moveFileMatch[2] },
      summary: res.success ? `Moved ${res.from} to ${res.to}` : `Move failed: ${res.error}`,
      result: res,
    };
  }

  // 3f. Delete file / folder
  const delFileMatch = raw.match(/^(?:delete|remove)\s+(?:the\s+)?(?:file|folder|directory)\s+(.+)$/i);
  if (delFileMatch) {
    const target = delFileMatch[1].trim().replace(/^["']|["']$/g, "");
    const res = await files.deleteFile({ file: target });
    return {
      action: "delete_file",
      params: { file: target },
      summary: res.success ? `Deleted ${res.deleted}` : `Delete failed: ${res.error}`,
      result: res,
    };
  }

  // 4. Direct Shell / Terminal / System Queries
  const cmdMatch = raw.match(/^(?:run\s+command|run\s+terminal|execute\s+command|execute|exec|run\s+shell|powershell|cmd)\s+(.+)$/i);
  if (cmdMatch) {
    const cmd = cmdMatch[1].trim();
    const res = await scripts.runCommand({ command: cmd });
    const outputPreview = res.stdout ? res.stdout.slice(0, 400) : (res.stderr ? res.stderr.slice(0, 400) : "Done");
    return {
      action: "run_command",
      params: { command: cmd },
      summary: res.success ? `Executed \`${cmd}\`:\n\`\`\`\n${outputPreview}\n\`\`\`` : `Command \`${cmd}\` failed: ${res.stderr || res.error}`,
      result: res,
    };
  }

  const quickShellMap = [
    { re: /^(?:check\s+)?(?:git\s+status)$/i, cmd: "git status -sb" },
    { re: /^(?:check\s+)?(?:git\s+log)$/i, cmd: "git log -n 5 --oneline" },
    { re: /^(?:check\s+my\s+ip|my\s+ip|ipconfig|check\s+ip)$/i, cmd: process.platform === "win32" ? "ipconfig" : "ifconfig || ip addr" },
    { re: /^(?:check\s+disk(?:\s+space)?|disk\s+space)$/i, cmd: process.platform === "win32" ? "Get-PSDrive -PSProvider FileSystem | Select-Object Name,@{N='UsedGB';E={[math]::Round($_.Used/1GB,1)}},@{N='FreeGB';E={[math]::Round($_.Free/1GB,1)}}" : "df -h" },
    { re: /^(?:whoami|hostname)$/i, cmd: text },
  ];
  for (const item of quickShellMap) {
    if (item.re.test(text)) {
      const res = await scripts.runCommand({ command: item.cmd });
      const out = (res.stdout || res.stderr || "Done").trim().slice(0, 500);
      return {
        action: "run_command",
        params: { command: item.cmd },
        summary: `Executed \`${item.cmd}\`:\n\`\`\`\n${out}\n\`\`\``,
        result: res,
      };
    }
  }

  const pingMatch = raw.match(/^ping\s+([a-zA-Z0-9.\-:]+)$/i);
  if (pingMatch) {
    const host = pingMatch[1].trim();
    const cmd = process.platform === "win32" ? `ping -n 2 ${host}` : `ping -c 2 ${host}`;
    const res = await scripts.runCommand({ command: cmd });
    return {
      action: "run_command",
      params: { command: cmd },
      summary: `Ping ${host}:\n\`\`\`\n${(res.stdout || res.stderr || "").trim().slice(0, 400)}\n\`\`\``,
      result: res,
    };
  }

  // 5. "play <song/video> on youtube / spotify" or "play <song>"
  const playMatch = raw.match(/^(?:play|listen to)\s+(.+?)(?:\s+on\s+(youtube|spotify))?$/i);
  if (playMatch && !/^(?:play\/pause|play or pause)$/i.test(text)) {
    const query = playMatch[1].trim();
    const targetApp = (playMatch[2] || (query.toLowerCase().includes("song") || query.toLowerCase().includes("track") ? "spotify" : "youtube")).toLowerCase();
    try {
      const res = await system.openApp({ app: targetApp, query }, { sessionId: context.sessionId, ownerId: context.ownerId });
      return unverifiedPlayback(targetApp, query, res);
    } catch (error) {
      return appLaunchExecutionFailure(targetApp, "browser", error);
    }
  }

  // 6. "order/buy/purchase/place order for <item> on flipkart/amazon" or "order/buy <item>"
  const buyMatch = raw.match(/^(?:place\s+order\s+for|order|buy|purchase|shop\s+for)\s+(.+?)(?:\s+(?:on|from|in)\s+([a-zA-Z0-9\s]+))?$/i);
  if (buyMatch) {
    const item = buyMatch[1].trim();
    const platform = (buyMatch[2] || "flipkart").toLowerCase().trim();
    const res = await system.openApp({ app: platform, query: item }, { sessionId: context.sessionId, ownerId: context.ownerId });
    const prettyPlatform = platform.charAt(0).toUpperCase() + platform.slice(1);
    return {
      action: "open_app",
      params: { app: platform, query: item },
      summary: `Opened ${prettyPlatform} with ${item} ready on screen`,
      result: res,
    };
  }

  // 7. "search for <query> on <engine/site>" or "search <query>" or "google <query>"
  // A general translation request belongs in chat. Only navigate to this
  // external service when the user actually names it.
  const translate = raw.match(/^translate\s+(.+?)\s+(?:on|using|with)\s+google translate$/i);
  if (translate) return searchWebsite("Google Translate", translate[1], context, { literalTranslation: true });
  const searchMatch = raw.match(/^(?:search(?:\s+for)?|google|look up|find)\s+(.+)$/i);
  if (searchMatch && !text.startsWith("search web for news")) {
    const terms = searchMatch[1].trim();
    const first = terms.match(/^([a-z0-9][a-z0-9.\s-]*?)\s+for\s+(.+)$/i);
    if (first && system.webSearchUrl(first[1], "query")) return searchWebsite(first[1], first[2], context);
    const target = terms.match(/^(.+)\s+(?:on|in)\s+([a-z0-9][a-z0-9.\s-]*)$/i);
    if (target) return searchWebsite(target[2].trim(), target[1].trim(), context);
    return searchWebsite("google", terms, context);
  }

  // 8. Close / Quit Application
  const closeMatch = raw.match(/^(?:close|quit|exit|kill)\s+([a-zA-Z0-9.\s_-]+)$/i);
  if (closeMatch && !text.includes("window")) {
    const targetApp = closeMatch[1].trim();
    const res = await dispatchDeviceAction("close_app", { app: targetApp }, context);
    const closed = res?.result?.closed;
    const summary = closed
      ? `Closed ${targetApp}`
      : `Requested a graceful close of ${targetApp}; the process exit was not verified`;
    return { action: "close_app", params: { app: targetApp }, summary, result: res };
  }

  // 9. Universal App & Website Launcher
  // Keep paths, queries and fragments case-sensitive. normalizeLaunchTarget
  // lowercases app names and the app grammar excludes URL punctuation.
  const link = raw.match(/^(?:open|launch|switch to|start|bring up|go to|visit)\s+((?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']+)$/i);
  if (link) {
    const target = { url: link[1], reuseOnly: false };
    try {
      const result = await system.openUrl(target, { sessionId: context.sessionId, ownerId: context.ownerId });
      return { action: "open_url", params: target, summary: "Opened " + target.url, result };
    } catch (error) {
      return appLaunchExecutionFailure("the requested page", "browser", error);
    }
  }
  const openMatch = raw.match(/^(?:open|launch|switch to|start|bring up|go to|visit)\s+([a-zA-Z0-9.:/_\-\s]+?)(?:\s+(?:and|with)\s+(?:search|query|play|order|buy)\s+(.+))?$/i);
  if (openMatch && !text.startsWith("open file") && !windowInventoryCommand.test(text)) {
    const rawApp = system.normalizeLaunchTarget(cleanOpenTarget(openMatch[1]));
    const query = openMatch[2] ? openMatch[2].trim() : undefined;
    if (query && /\b(?:with|and)\s+(?:query|search)\s+/i.test(raw)) return searchWebsite(rawApp, query, context);

    if (/^https?:\/\//i.test(rawApp)) {
      const target = explicitUrlLaunch(rawApp) || { url: rawApp, reuseOnly: false };
      const res = await system.openUrl(target, { sessionId: context.sessionId, ownerId: context.ownerId });
      return { action: "open_url", params: target, summary: `Opened ${target.url}`, result: res };
    }

    const res = await system.openApp({ app: rawApp, query }, { sessionId: context.sessionId, ownerId: context.ownerId });
    const prettyApp = /^whatsapp(?: web)?$/.test(rawApp) ? "WhatsApp" : rawApp.charAt(0).toUpperCase() + rawApp.slice(1);
    const summary = res?.launchRequested
      ? "Asked your PC to open " + prettyApp + ". The new tab is not yet verified"
      : res?.mode === "existing_window_visible"
      ? prettyApp + " was already open"
      : res?.reused || res?.mode === "existing_window_focused"
      ? `Switched to active ${prettyApp}`
      : query
        ? `Opened ${prettyApp} with ${query}`
        : `Opened ${prettyApp}`;
    return {
      action: "open_app",
      params: { app: rawApp, query },
      summary,
      result: res,
    };
  }

  // 10. UI Type, Press Key, Scroll
  const typeMatch = raw.match(/^type\s+(.+)$/i);
  if (typeMatch) {
    const toType = typeMatch[1].trim().replace(/^["']|["']$/g, "");
    const res = await dispatchDeviceAction("ui_type", { text: toType }, context);
    return { action: "ui_type", params: { text: toType }, summary: `Typed "${toType.slice(0, 60)}"`, result: res };
  }
  const pressMatch = raw.match(/^press\s+(?:the\s+)?([a-zA-Z0-9+_-]+)(?:\s+key)?$/i);
  if (pressMatch) {
    const key = (browserBridge.isConnected(context.sessionId) && browserNavigationKey(raw)) || pressMatch[1].toLowerCase();
    const res = await dispatchDeviceAction("ui_press_key", { key }, context);
    const summary = res?.result?.synthetic
      ? "Sent the " + key + " key event to the browser page. The page's response is unverified."
      : "Pressed " + key;
    return { action: "ui_press_key", params: { key }, summary, result: res };
  }
  const scrollMatch = raw.match(/^scroll\s+(up|down)(?:\s+(\d+))?$/i);
  if (scrollMatch) {
    const direction = scrollMatch[1].toLowerCase();
    const amount = scrollMatch[2] ? parseInt(scrollMatch[2], 10) : 5;
    const res = await dispatchDeviceAction("ui_scroll", { direction, amount }, context);
    return { action: "ui_scroll", params: { direction, amount }, summary: `Scrolled ${direction}`, result: res };
  }

  // 11. Direct Phone Call / Dialer
  const callMatch = raw.match(/^(?:call|dial)\s+([a-zA-Z0-9+\s]+)$/i);
  if (callMatch && !text.includes("whatsapp") && !text.includes("api")) {
    const calls = require("./deviceControl/handlers/calls");
    const target = callMatch[1].trim();
    const res = await calls.placeCall({ to: target });
    return { action: "place_call", params: { to: target }, summary: `Dialing ${target}`, result: res };
  }

  // 12. Volume & Audio Controls (Fixed: passes `level`, not `percent`!)
  if (text === "mute" || text === "mute volume" || text === "mute sound") {
    const res = await dispatchDeviceAction("set_volume", { mute: true }, context);
    return { action: "set_volume", params: { mute: true }, summary: "Muted volume", result: res };
  }
  if (text === "unmute" || text === "unmute volume" || text === "unmute sound") {
    const res = await dispatchDeviceAction("set_volume", { mute: false }, context);
    return { action: "set_volume", params: { mute: false }, summary: "Unmuted volume", result: res };
  }
  const exactVolMatch = text.match(/^(?:(?:set|turn)\s+(?:the\s+)?volume\s+(?:to\s+)?|volume\s+(?:to\s+)?)(\d+)%?$/i);
  if (exactVolMatch) {
    const level = Math.min(100, Math.max(0, parseInt(exactVolMatch[1], 10)));
    const res = await dispatchDeviceAction("set_volume", { level }, context);
    return { action: "set_volume", params: { level }, summary: `Set volume to ${level}%`, result: res };
  }
  const volumeUpMatch = text.match(/^(?:volume up|turn (?:the )?volume up|(?:increase|raise) (?:the )?volume)(?: by (\d+)\s*%?)?$/i);
  if (volumeUpMatch) {
    const delta = Math.min(100, Number.parseInt(volumeUpMatch[1] || "10", 10));
    const res = await dispatchDeviceAction("adjust_volume", { delta }, context);
    const payload = actionPayload(res);
    const summary = Number.isFinite(payload.adjustedBy) && Number.isFinite(payload.volume)
      ? payload.adjustedBy === 0 ? "Volume is already at its maximum" : `Raised volume by ${payload.adjustedBy} points to ${payload.volume}%`
      : Number.isFinite(payload.volume) ? `Raised volume to ${payload.volume}%` : `Requested a volume increase of ${delta} points`;
    return { action: "adjust_volume", params: { delta }, summary, result: res };
  }
  const volumeDownMatch = text.match(/^(?:volume down|turn (?:the )?volume down|(?:decrease|lower) (?:the )?volume)(?: by (\d+)\s*%?)?$/i);
  if (volumeDownMatch) {
    const delta = -Math.min(100, Number.parseInt(volumeDownMatch[1] || "10", 10));
    const res = await dispatchDeviceAction("adjust_volume", { delta }, context);
    const payload = actionPayload(res);
    const summary = Number.isFinite(payload.adjustedBy) && Number.isFinite(payload.volume)
      ? payload.adjustedBy === 0 ? "Volume is already at its minimum" : `Lowered volume by ${Math.abs(payload.adjustedBy)} points to ${payload.volume}%`
      : Number.isFinite(payload.volume) ? `Lowered volume to ${payload.volume}%` : `Requested a volume decrease of ${Math.abs(delta)} points`;
    return { action: "adjust_volume", params: { delta }, summary, result: res };
  }

  // 13. Screen & Screenshots
  if (text.includes("take a screenshot") || text === "take screenshot" || text === "capture screen" || text === "screenshot") {
    const res = await dispatchDeviceAction("take_screenshot", {}, context);
    const payload = actionPayload(res);
    const screenshotPath = typeof payload?.screenshot === "string" ? payload.screenshot.trim() : "";
    const summary = stepSucceeded(res)
      ? screenshotPath
        ? `Captured screenshot and saved it to ${screenshotPath}`
        : "The screenshot action returned success, but the PC did not report where it saved the file."
      : failureText(res, "Could not capture screenshot");
    return { action: "take_screenshot", params: {}, summary, result: res };
  }

  // 14. System Info & Diagnostics
  if (systemStatusCommand.test(text) || systemCapacityQuestion.test(text) || deviceSpecsCommand.test(text)) {
    const res = await dispatchDeviceAction("get_system_info", {}, context);
    if (!stepSucceeded(res)) return { action: "get_system_info", params: {}, summary: "Could not read system information", result: res };
    const info = actionPayload(res);
    const details = [];
    if (info.platform) details.push([info.platform, info.architecture || info.arch].filter(Boolean).join(" "));
    if (Number.isFinite(info.totalMemMB)) {
      const free = Number.isFinite(info.freeMemMB) ? " (" + info.freeMemMB + " MiB free)" : "";
      details.push(info.totalMemMB + " MiB RAM" + free);
    }
    if (Number.isInteger(info.cpuCount)) details.push(info.cpuCount + " logical processors");
    if (info.uptimeFormatted || Number.isFinite(info.uptimeSeconds)) {
      details.push("Uptime " + (info.uptimeFormatted || Math.round(info.uptimeSeconds / 60) + "m"));
    }
    if (!details.length) {
      const error = "The PC returned no usable system information.";
      return { action: "get_system_info", params: {}, summary: error, result: { ok: false, error } };
    }
    return {
      action: "get_system_info",
      params: {},
      summary: details.join(", "),
      result: res,
    };
  }

  // 15. Media Playback Controls
  if (/^(?:play\/pause|play or pause|toggle playback|pause(?: music| playback)?|resume(?: music| playback)?|unpause)$/i.test(text)) {
    const res = await dispatchDeviceAction("media_control", { action: "play_pause" }, context);
    return { action: "media_control", params: { action: "play_pause" }, summary: "Toggled media playback", result: res };
  }
  if (/^(?:next track|next song|next music|skip song|skip track)$/i.test(text)) {
    const res = await dispatchDeviceAction("media_control", { action: "next" }, context);
    return { action: "media_control", params: { action: "next" }, summary: "Skipped to next track", result: res };
  }
  if (/^(?:previous track|previous song|prev track|prev song)$/i.test(text)) {
    const res = await dispatchDeviceAction("media_control", { action: "previous" }, context);
    return { action: "media_control", params: { action: "previous" }, summary: "Returned to previous track", result: res };
  }
  if (/^(?:stop music|stop playback|stop media)$/i.test(text)) {
    const res = await dispatchDeviceAction("media_control", { action: "stop" }, context);
    return { action: "media_control", params: { action: "stop" }, summary: "Stopped media playback", result: res };
  }

  // 16. Window & Desktop Management
  if (/^(?:show desktop|minimi[sz]e all(?: (?:the )?(?:windows|apps))?|hide all windows|go to desktop)$/i.test(text)) {
    const res = await dispatchDeviceAction("window_control", { action: "show_desktop" }, context);
    return { action: "window_control", params: { action: "show_desktop" }, summary: "Showed desktop", result: res };
  }
  if (/^(?:minimi[sz]e|minimi[sz]e (?:(?:the|my) )?(?:this|that|active|current) (?:window|app|application)|minimi[sz]e (?:(?:the|my|this|active) )?window)$/i.test(text)) {
    const res = await dispatchDeviceAction("window_control", { action: "minimize" }, context);
    return { action: "window_control", params: { action: "minimize" }, summary: "Minimized active window", result: res };
  }
  if (/^(?:maximi[sz]e (?:this |the |active |current )?(?:window|app|application))$/i.test(text)) {
    const res = await dispatchDeviceAction("window_control", { action: "maximize" }, context);
    return { action: "window_control", params: { action: "maximize" }, summary: "Maximized active window", result: res };
  }
  if (/^(?:restore (?:this |the |active |current )?(?:window|app|application))$/i.test(text)) {
    const res = await dispatchDeviceAction("window_control", { action: "restore" }, context);
    return { action: "window_control", params: { action: "restore" }, summary: "Restored window", result: res };
  }
  const namedWindowMatch = text.match(/^(minimi[sz]e|maximi[sz]e|restore)\s+(?:(?:the|my)\s+)?(.+)$/i);
  if (namedWindowMatch) {
    const title = namedWindowMatch[2].trim().replace(/\s+(?:window|app|application)$/i, "").trim();
    if (title && !/^(?:all\s+(?:windows|apps)|active|current|this|that)$/i.test(title)) {
      const action = /^minimi[sz]e$/i.test(namedWindowMatch[1])
        ? "minimize"
        : /^maximi[sz]e$/i.test(namedWindowMatch[1]) ? "maximize" : "restore";
      const res = await dispatchDeviceAction("window_control", { action, title }, context);
      const verb = action === "minimize" ? "Minimized" : action === "maximize" ? "Maximized" : "Restored";
      return { action: "window_control", params: { action, title }, summary: `${verb} ${title} window`, result: res };
    }
  }

  // 17. Workstation Lock
  if (/^(?:lock screen|lock (?:my|the|this) screen|lock workstation|lock (?:the|my|this) workstation|lock computer|lock (?:the|my|this) computer|lock pc|lock my pc|lock this pc|lock this machine)$/i.test(text)) {
    const res = await dispatchDeviceAction("lock_workstation", {}, context);
    return { action: "lock_workstation", params: {}, summary: "Sent the computer lock request", result: res };
  }

  // 18. Brightness Controls
  const brightMatch = text.match(/^(?:set brightness to|adjust brightness to|change brightness to|brightness)\s+(\d+)%?$/i);
  if (brightMatch) {
    const pct = Math.min(100, Math.max(0, parseInt(brightMatch[1], 10)));
    const res = await dispatchDeviceAction("set_brightness", { percent: pct }, context);
    const actual = Number(actionPayload(res)?.brightness);
    const summary = stepSucceeded(res)
      ? `Adjusted brightness to ${Number.isFinite(actual) ? actual : pct}%`
      : `Could not verify the brightness change to ${pct}%`;
    return { action: "set_brightness", params: { percent: pct }, summary, result: res };
  }
  if (/^(?:dim screen|dim display)$/i.test(text)) {
    const res = await dispatchDeviceAction("set_brightness", { percent: 30 }, context);
    const actual = Number(actionPayload(res)?.brightness);
    const summary = stepSucceeded(res)
      ? `Dimmed screen to ${Number.isFinite(actual) ? actual : 30}%`
      : "Could not verify the screen dimming request";
    return { action: "set_brightness", params: { percent: 30 }, summary, result: res };
  }
  if (/^(?:brighten screen|max brightness)$/i.test(text)) {
    const res = await dispatchDeviceAction("set_brightness", { percent: 100 }, context);
    const actual = Number(actionPayload(res)?.brightness);
    const summary = stepSucceeded(res)
      ? `Set brightness to ${Number.isFinite(actual) ? actual : 100}%`
      : "Could not verify the maximum brightness request";
    return { action: "set_brightness", params: { percent: 100 }, summary, result: res };
  }

  // 19. Clipboard Controls
  if (/^(?:read clipboard|get clipboard|what is in my clipboard|check clipboard|view clipboard)$/i.test(text)) {
    const res = await dispatchDeviceAction("clipboard_control", { action: "read" }, context);
    const payload = actionPayload(res);
    const preview = payload.text ? `"${payload.text.slice(0, 100)}"` : "empty";
    return { action: "clipboard_control", params: { action: "read" }, summary: `Read clipboard content: ${preview}`, result: res };
  }
  const copyMatch = raw.match(/^(?:copy|save)\s+(.+?)\s+to clipboard$/i);
  if (copyMatch) {
    const toCopy = copyMatch[1].trim();
    const res = await dispatchDeviceAction("clipboard_control", { action: "copy", text: toCopy }, context);
    return { action: "clipboard_control", params: { action: "copy", text: toCopy }, summary: `Copied to clipboard: "${toCopy.slice(0, 60)}"`, result: res };
  }
  if (/^(?:clear clipboard|empty clipboard)$/i.test(text)) {
    const res = await dispatchDeviceAction("clipboard_control", { action: "clear" }, context);
    return { action: "clipboard_control", params: { action: "clear" }, summary: "Cleared clipboard", result: res };
  }

  // 20. List Running Applications & Windows
  if (windowInventoryCommand.test(text)) {
    const res = await dispatchDeviceAction("list_running_apps", {}, context);
    const payload = actionPayload(res);
    const verifiedScope = payload?.scope === "desktop_windows";
    // History may show an old answer. Only display a time supplied by the PC.
    const observedAt = verifiedScope && payload.observedAt !== undefined
      ? new Date(typeof payload.observedAt === "string" ? payload.observedAt : NaN) : null;
    const validEntry = w => w && typeof w.name === "string" && w.name.trim() &&
      (!verifiedScope || (typeof w.title === "string" && w.title.trim() &&
        (w.pid === undefined || (Number.isSafeInteger(w.pid) && w.pid > 0)) &&
        (w.minimized === undefined || typeof w.minimized === "boolean")));
    if (!stepSucceeded(res) || !Array.isArray(payload?.windows) || !payload.windows.every(validEntry) ||
        (verifiedScope && payload.count !== undefined && payload.count !== payload.windows.length) ||
        (observedAt && !Number.isFinite(observedAt.getTime()))) {
      const error = payload?.error || res?.error || "The PC did not return a window inventory.";
      return { action: "list_running_apps", params: {}, summary: error, result: { ok: false, error } };
    }
    const count = payload.windows.length;
    const processes = new Set(payload.windows.map(w => w.name.trim().toLowerCase())).size;
    const minimized = payload.windows.filter(w => w.minimized === true).length;
    const timestamp = observedAt ? " Snapshot taken " + observedAt.toISOString().slice(0, 19).replace("T", " ") + " UTC." : "";
    const scopeNote = (payload.windows.every(w => typeof w.minimized === "boolean")
      ? `${minimized} minimized. Hidden windows and background processes are excluded.`
      : "Includes minimized windows. Hidden windows and background processes are excluded.") + timestamp;
    const header = verifiedScope
      ? `Windows reported ${count} open desktop window${count === 1 ? "" : "s"} with titles across ${processes} distinct process name${processes === 1 ? "" : "s"}. ${scopeNote}`
      : `The companion reported ${count} titled process entries. This older companion does not verify which windows are visible; update it for an accurate window list.`;
    if (/\bhow many\b/i.test(text)) {
      return { action: "list_running_apps", params: {}, summary: header, result: res };
    }
    const rows = payload.windows.slice(0, 30).map(w => `- ${String(w.title || "(title unavailable)").replace(/[\r\n]+/g, " ")} — ${w.name.replace(/[\r\n]+/g, " ")}${w.minimized === true ? " [minimized]" : ""}`);
    const omitted = count > 30 ? `\nShowing 30 of ${count} entries.` : "";
    return { action: "list_running_apps", params: {}, summary: header + (rows.length ? "\n" + rows.join("\n") : "") + omitted, result: res };
  }

  return null;
}

function unverifiedPlayback(app, query, response) {
  const error = response?.error || "I couldn't verify playback in " + app + ". Check the player before retrying.";
  return { action: "open_app", params: { app, query }, summary: error,
    result: { ...response, ok: false, error } };
}

async function tryFastDispatch(rawText, context = {}) {
  const text = cleanCommandRaw(rawText);
  if (!text) return { matched: false };

  // "My calendar" is an account/service request, not the literal name of an
  // installed app. Ask which calendar provider instead of searching Start
  // apps or opening an unrelated web search when AI routing is unavailable.
  if (/^(?:open|launch|start)\s+(?:my|your)\s+calendar$/i.test(text)) {
    return {
      matched: true,
      ok: true,
      answer: "Which calendar should I open: Google Calendar or Outlook?",
      result: { ok: true, clarificationNeeded: true },
      steps: [],
      category: "clarification",
    };
  }

  if (needsApprovalBeforeFastDispatch(text)) {
    return { matched: false, deferredForApproval: true };
  }

  // Let the mobile router handle explicit phone targets. Never treat the
  // phone qualifier as part of a Windows Start menu label.
  const clauses = splitCompoundClauses(text);
  if (clauses.some(phoneLaunchIntent)) return { matched: false };
  if (clauses.length !== 1 || /\?\s*$/.test(rawText)) context = { ...context, playbackHistory: undefined };

  const isPairedOpenAndType =
    /^(?:open|launch|switch to|start)\s+.+?\s+and\s+type\s+.+$/i.test(text) &&
    desktopBridge.isConnected(context.sessionId, context.ownerId);

  if (isHostedRuntime() && hostedDeviceTaskError(text) && !isPairedOpenAndType) {
    if (desktopBridge.isConnected(context.sessionId, context.ownerId) ||
        await desktopBridge.waitForReconnect(context.sessionId, context.ownerId)) {
      // Continue into the deterministic parser; its device actions route via
      // executeAction and therefore run on this session's paired PC.
      context.onPcWait?.();
    } else {
      const nativeApp = nativeAppLaunchIntent(text);
      const error = nativeApp
        ? "Your local SIA Desktop Companion is not connected to this SIA session. Reconnect or pair the PC, then retry."
        : "This device action cannot run on SIA's hosted server. Connect a local SIA desktop companion or run SIA locally to control your computer.";
      return {
        matched: true,
        ok: false,
        answer: error,
        result: { ok: false, error },
        steps: [{ action: "device_control", params: { instruction: text }, result: { ok: false, error } }],
        category: "device_control",
      };
    }
  }

  const directMatch = clauses.length === 1 && await executeIntentWithDeviceError(text, context);
  if (directMatch) {
    const ok = stepSucceeded(directMatch.result);
    const answer = ok
      ? (["list_running_apps", "ui_read_screen"].includes(directMatch.action) || directMatch.result?.result?.synthetic
        || directMatch.summary.endsWith("sir.") || directMatch.summary.includes("\n```")
        ? directMatch.summary
        : `${directMatch.summary}, sir.`)
      : failureText(directMatch.result, directMatch.summary);
    return {
      matched: true,
      ok,
      answer,
      result: directMatch.result,
      steps: [{ action: directMatch.action, params: directMatch.params, result: directMatch.result }],
      category: "device_control",
    };
  }

  // 2. Try compound multi-intent splitting
  if (clauses.length <= 1) {
    return { matched: false };
  }

  context = { ...context, browserPlan: context.browserPlan || {} };
  const executedSteps = [];
  const summaries = [];
  let allOk = true;

  for (const clause of clauses) {
    const res = await executeIntentWithDeviceError(clause, context);
    if (!res) {
      if (!executedSteps.length) return { matched: false };
      const error = "Could not run the next step: " + clause;
      executedSteps.push({ action: "unhandled", params: {}, result: { ok: false, error } });
      summaries.push(error);
      allOk = false;
      break;
    }
    allOk = stepSucceeded(res.result);
    executedSteps.push({ action: res.action, params: res.params, result: res.result });
    summaries.push(allOk ? res.summary : failureText(res.result, res.summary));
    if (!allOk) break;
  }

  if (executedSteps.length === 0) {
    return { matched: false };
  }

  // Keep each inventory row intact, even when another command follows.
  const combinedAnswer = executedSteps.some(step => step.action === "list_running_apps")
    ? summaries.join("\n\n")
    : summaries.length === 1
    ? `${summaries[0]}, sir.`
    : `${summaries.slice(0, -1).join(", ")} and ${summaries[summaries.length - 1]}, sir.`;

  return {
    matched: true,
    ok: allOk,
    answer: combinedAnswer,
    result: executedSteps[executedSteps.length - 1].result,
    steps: executedSteps,
    category: "device_control",
  };
}

module.exports = { tryFastDispatch, needsApprovalBeforeFastDispatch, isSafeDeterministicFastIntent, isPcStatusRequest };
