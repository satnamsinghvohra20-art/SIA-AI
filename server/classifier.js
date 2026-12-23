const { callOpenRouter, isFreeTierAccount } = require("./openrouterClient");
const { getModelForCategory } = require("./modelRegistry");
const { logStructuredEvent } = require("./structuredLogger");

/**
 * CLASSIFIER (Heuristic routing with an optional model fallback)
 * -------------------------------------------------------------
 * Decides which specialized AI model best suits the user's task.
 */

const CATEGORY_KEYWORDS = {
  // Device & Universal Web/App Control
  device_control: [
    "open app", "close app", "open edge", "open chrome", "open browser",
    "open youtube", "open spotify", "open whatsapp", "open instagram", "open notepad",
    "open calendar", "open google calendar", "open outlook calendar",
    "open calc", "open calculator", "open website", "open url", "search on edge",
    "search in edge", "search in google", "search web", "browse", "browse to",
    "open amazon", "open flipkart", "open ebay", "open netflix", "open twitch",
    "open reddit", "open twitter", "open linkedin", "open github", "open stackoverflow",
    "open maps", "open google maps", "open wikipedia", "open news", "open gmail",
    "open mail", "open email", "open outlook", "open cricbuzz", "open weather",
    "open telegram", "open discord", "search youtube", "search spotify", "search amazon",
    "search google", "search wikipedia", "search maps", "search reddit", "search github",
    "play on youtube", "play on spotify", "play song", "play music", "play video", "play track",
    "turn on", "turn off", "shut down", "shutdown", "restart my", "set volume", "set the volume",
    "volume up", "volume down", "turn volume up", "turn the volume up", "turn volume down", "turn the volume down",
    "increase volume", "increase the volume", "raise volume", "raise the volume",
    "decrease volume", "decrease the volume", "lower volume", "lower the volume",
    "take a screenshot", "send a whatsapp", "send whatsapp", "message on instagram",
    "read message", "read messages", "view message", "view messages", "check message", "check messages",
    "read whatsapp", "view whatsapp", "check whatsapp", "check my whatsapp", "read my messages",
    "read chat", "view chat", "what messages", "read screen", "read the screen", "view screen",
    "what is on my screen", "what's on my screen",
    "call my", "place a call", "run the script", "delete the file", "control my device",
    "control my pc", "control my computer", "control my phone", "type text", "click on",
    "mute volume", "unmute volume", "type message", "press enter",
  ],

  // Python & Backend Logic
  coding_python: [
    "python", "pandas", "numpy", "django", "fastapi", "flask", "pytorch",
    "tensorflow", "asyncio", "pip install", "jupyter", "scikit-learn",
  ],

  // Rapid Syntax, Snippets & Code Gen
  coding_fast: [
    "snippet", "quick code", "write a function", "regex", "convert code",
    "format code", "css style", "html template", "bash script", "powershell script",
  ],

  // Heavy Coding & Architecture
  coding: [
    "code", "refactor", "debug", "stack trace", "algorithm", "compiler",
    "typescript", "javascript", "react", "vue", "nextjs", "node.js", "database design",
    "rest api", "graphql", "microservice", "class architecture", "git conflict",
  ],

  // Deep Open Chain-of-Thought
  deep_thinking: [
    "deep think", "step by step", "chain of thought", "first principles",
    "thorough deduction", "deep analysis", "philosophical proof", "reason deeply",
    "analyze assumptions",
  ],

  // Advanced Math & STEM Reasoning
  reasoning: [
    "prove", "theorem", "math proof", "calculus", "linear algebra", "discrete math",
    "combinatorics", "probability", "derive equation", "formal logic", "logic puzzle",
  ],

  // Rapid Logic & Quick Math
  fast_reasoning: [
    "riddle", "brain teaser", "quick math", "mental calculation", "logic test",
    "arithmetic challenge", "mental arithmetic",
  ],

  // Real-Time Web Research & Deep Citations
  research: [
    "live search", "verify source", "citation", "fact check", "research study",
    "peer-reviewed", "find sources", "deep research", "recent evidence",
  ],

  // Current news and factual lookups
  research_fast: [
    "latest news", "current price", "stock price", "today's news", "who won",
    "weather today", "what happened today", "live score", "recent news",
  ],

  // Deep Multimodal Vision & Diagrams
  vision: [
    "analyze image", "diagram", "flowchart", "system architecture diagram",
    "chart analysis", "infographic", "visual graph", "ui design review",
  ],

  // Image, OCR, and screenshot requests
  vision_fast: [
    "ocr", "screenshot", "read image", "extract text from image", "photo text",
    "receipt scan",
  ],

  // Massive 2M Context Document Analysis
  long_context: [
    "entire document", "whole book", "full codebase", "100 pages", "large pdf",
    "contract analysis", "summarize entire repo",
  ],

  // Structured Data, Tables & JSON
  data: [
    "json schema", "csv data", "xml parsing", "yaml", "sql query", "extract table",
    "tabular data", "database migration", "excel formulas", "parse spreadsheet",
  ],

  // Cybersecurity & Auditing
  cybersecurity: [
    "security audit", "vulnerability", "cve", "penetration test", "sql injection",
    "xss attack", "csrf", "jwt exploit", "auth bypass", "secure coding", "encryption cipher",
  ],

  // Multilingual & Translation
  multilingual: [
    "translate", "translate to", "translation", "in spanish", "in french", "in german",
    "in hindi", "in japanese", "in chinese", "in arabic", "multilingual",
  ],

  // Business Strategy & Financial Analysis
  finance_business: [
    "financial model", "dcf valuation", "roi calculation", "balance sheet",
    "investor pitch", "business strategy", "market sizing", "tam sam som",
    "p&l analysis", "venture capital",
  ],

  // Science & Calculations
  math_science: [
    "physics", "chemistry", "quantum", "thermodynamics", "differential equation",
    "organic chemistry", "biochemistry", "kinetics", "relativity",
  ],

  // Witty & Unfiltered Intelligence
  witty_unfiltered: [
    "roast", "tell a joke", "sarcastic", "humorous take", "funny story",
    "witty response", "grok",
  ],

  // Master Creative Writing & Prose
  creative: [
    "write a novel", "story", "screenplay", "narrative", "poetry", "character dialogue",
    "short story", "fiction", "worldbuilding",
  ],

  // Fast Creative Copy & Headlines
  creative_fast: [
    "slogan", "tagline", "headline", "ad copy", "social media caption",
    "brainstorm names", "marketing hook",
  ],

  // Open Source Flagship
  open_source: [
    "llama 3", "open source model", "open weights", "huggingface", "local llm",
  ],

  // Open Source 405B Giant
  open_source_giant: [
    "llama 405b", "largest open model", "massive open weights",
  ],

  // Short conversational requests
  ultra_fast_chat: [
    "hi", "hello", "hey", "yo", "good morning", "good evening", "howdy",
    "thanks", "thank you", "bye", "goodbye", "ping",
  ],

  // Fast General Everyday
  fast_general: [
    "quick question", "explain simply", "what is", "define", "how does",
    "give me a summary", "pros and cons",
  ],

  // Omni Flagship Multimodal
  flagship_omni: [
    "gpt-4o", "comprehensive analysis", "multidisciplinary overview",
  ],

  // GPT Fast Everyday
  gpt_fast: [
    "proofread", "fix grammar", "rephrase", "bullet points", "draft email",
  ],
};

// Compile the word-boundary matchers once at startup. Rebuilding one RegExp
// per keyword for every incoming prompt adds avoidable CPU and allocation work
// to the hottest part of automatic routing.
const CATEGORY_KEYWORD_PATTERNS = Object.entries(CATEGORY_KEYWORDS).map(([category, keywords]) => ({
  category,
  patterns: keywords.map((keyword) => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i");
  }),
}));

const DEVICE_APP_TARGETS = [
  "google calendar", "outlook calendar", "visual studio code", "file explorer", "task manager",
  "calculator", "notepad", "calendar", "firefox", "browser", "chrome", "edge", "terminal",
  "powershell", "command prompt", "settings", "camera", "photos", "paint", "youtube",
  "spotify", "whatsapp", "instagram", "flipkart", "amazon", "ebay", "netflix", "twitch",
  "reddit", "twitter", "linkedin", "github", "stackoverflow", "maps", "wikipedia", "gmail",
  "outlook", "telegram", "discord", "cricbuzz", "weather", "calc", "mail", "email",
];
const deviceAppTargetAlternation = DEVICE_APP_TARGETS
  .sort((a, b) => b.length - a.length)
  .map((target) => target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))
  .join("|");
const DEVICE_APP_ACTION_PATTERN = new RegExp(
  `\\b(?:open|launch|start|close|exit|quit|kill|switch\\s+to)\\s+(?:(?:the|my|a|an)\\s+)?(?:${deviceAppTargetAlternation})\\b`,
  "i",
);

const DEVICE_CONTROL_PATTERNS = [
  DEVICE_APP_ACTION_PATTERN,
  // Route requests to manipulate an existing visible surface to the UI agent,
  // while keeping requests to create a website or rewrite prose in chat on the
  // normal assistant route.
  /\b(?:make|change|adjust|fix|improve|edit|format|organize|arrange|customize|configure|zoom|resize|move|save|create|prepare|set\s+up)\b[\s\S]{0,100}\b(?:this|that|my|current|open|active|visible)\s+(?:page|webpage|website|site|browser|tab|window|screen|form)\b/i,
  /\b(?:change|adjust|set|increase|decrease|zoom)\b[\s\S]{0,60}\b(?:browser\s+zoom|zoom\s+(?:level|in|out)|(?:chrome|edge|firefox)\s+zoom)\b/i,
  /\b(?:organize|reorder|group|pin|unpin|close)\b[\s\S]{0,80}\btabs?\b[\s\S]{0,50}\b(?:open|current|active|browser|chrome|edge|firefox)\b/i,
  /\b(?:create|make|prepare|edit|format|update|set\s+up|save|open|complete|fill|organize|arrange)\b[\s\S]{0,140}\b(?:in|with|using|on)\s+(?:microsoft\s+)?(?:word|excel|powerpoint)\b/i,
  /\b(?:turn|switch|set|change|enable|disable|activate|deactivate|dim|brighten)\b[\s\S]{0,80}\b(?:lights?|lamps?|bulbs?|thermostats?|smart\s+plugs?|home\s+assistant|smart\s+home)\b/i,
  // Keep direct app/site/game commands working when the target is not in our
  // common-name allowlist. The device agent can resolve an installed target
  // on the paired PC or ask a focused follow-up if it cannot.
  /^(?:please\s+)?(?:open|launch|start|switch\s+to|bring\s+up|go\s+to|visit|close|exit|quit|kill)\s+(?:(?:the|my|a|an)\s+)?(?!by\b|source\b)[\p{L}\p{N}][\p{L}\p{N}\s&'()._+-]{0,60}(?:\s+for\s+me(?:\s+please)?|\s+please)?[.!?]*$/iu,
  /\b(?:open|launch|start|close|switch\s+to)\s+(?:the|my|a|an)\s+.{1,48}\b(?:app|application|program|software|browser|website|webpage|tab|window|file|folder|directory|document)\b/i,
  /\b(?:play|pause|stop|resume)\s+.+\s+(?:on|in)\s+(?:youtube|spotify|netflix)\b/i,
  /\b(order|buy|purchase|shop\s+for|add\s+to\s+cart|checkout)\b/i,
  /\b(run\s+command|run\s+terminal|execute\s+command|execute|exec|run\s+shell|run\s+script)\b/i,
  /\b(?:run|execute|open)\s+(?:a\s+)?(?:powershell|cmd)(?:\.exe)?\b/i,
  /\b(run|check)\s+(git\s+status|git\s+log|npm\s+test|ipconfig|my\s+ip|disk\s+space|battery|system\s+info|system\s+status|running\s+apps|processes)\b/i,
  /\b(git\s+status|ipconfig|ping\s+[a-z0-9.\-]+)\b/i,
  /\b(create|make|write|save|read|cat|delete|remove|move|rename|list|show)\s+(?:(?:a|an|the|my)\s+)?(?:file|folder|directory|dir|files|clipboard|note|notes|text\s+file|document)\b/i,
  /\b(write|save)\s+.+\s+(to|in|into)\s+(file\s+)?[a-z0-9_.\-\\/:~]+/i,
  /\b(send|text|message|dm|tell)\s+(a\s+)?(whatsapp|instagram|email|message|text|to)\b/i,
  /\b(?:send|text|message|dm)\s+[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?\s+(?:a\s+)?(?:whatsapp|instagram|telegram|signal|messenger)\s+(?:message|text|dm)\b/iu,
  /\b(send|tell)\s+.+\s+on\s+(whatsapp|instagram)\b/i,
  /\b(call|dial|phone|ring)\s+([a-z0-9+\s]+)/i,
  /\b(read|view|check|inspect|show|tell\s+me)\s+(?:(?:my|the)\s+)?(?:(?:latest|recent|unread|last)\s+)?(screen|messages|chats|whatsapp|notifications|inbox|window|clipboard|running\s+apps|open\s+windows)\b/i,
  /\b(what\s+is|what's)\s+(on\s+my|on\s+the|in\s+my)\s+(screen|clipboard)\b/i,
  /\b(take|capture)\s+(a\s+)?(screenshot|screen\s+capture)\b/i,
  /\b(?:move|rename|delete|remove|copy|open|read|create|save|list|find)\s+(?:(?:the|my|a|an|temporary|downloaded|latest|recent|new|old|this|that)\s+)*(?:[\w.-]{1,50}\s+)?(?:files?|folders?|directories|documents?|pdfs?|spreadsheets?|presentations?|photos?|images?)\b/i,
  /\b(?:create|make|write|save)\s+(?:(?:the|my|a|an)\s+)?notes?\b/i,
  /\b(?:move|rename|delete|remove|copy|open|read|create|save)\b.{0,100}\b[\w.-]+\.(?:txt|md|pdf|docx?|xlsx?|pptx?|csv|json|png|jpe?g|webp|mp[34])\b/i,
  /\b(?:next|previous|prev)\s+(?:track|song)\b|\b(?:play\s+)?(?:the\s+)?(?:next|previous|prev)\s+(?:track|song)\b/i,
  /\bturn\s+(?:the\s+)?(?:bluetooth|wi-?fi|wireless|airplane\s+mode|hotspot)\s+(?:on|off)\b/i,
  /\b(?:cheapest|lowest|least|best|cheaper)\b.{0,120}\b(?:cart|basket|bag)\b|\b(?:add|put)\b.{0,100}\b(?:to|in|into)\s+(?:my\s+)?(?:cart|basket|bag)\b/i,
  /\b(?:copy|save)\b.{0,100}\b(?:url|link|address)\b.{0,60}\b(?:clipboard|copy)\b/i,
  /\bswipe\s+(?:up|down|left|right)\b.{0,80}\b(?:phone|android|mobile)\b/i,
  /\b(set\s+(?:the\s+)?volume|turn\s+(?:the\s+)?volume|volume\s+to|volume\s+up|volume\s+down|volume\s+\d+|mute|unmute|increase\s+(?:the\s+)?volume|decrease\s+(?:the\s+)?volume)\b/i,
  /\b(set\s+brightness|brightness\s+to|brightness\s+\d+|dim\s+screen|brighten\s+screen|max\s+brightness)\b/i,
  /\b(?:enable|disable|turn\s+on|turn\s+off|toggle|change|switch|connect|disconnect|configure|set|open|show|check|adjust)\b.*\b(?:settings?|preferences|bluetooth|wi-?fi|wireless|dark\s+mode|light\s+mode|theme|wallpaper|airplane\s+mode|hotspot|location\s+services|notifications?|permissions?|camera\s+access)\b/i,
  /\b(?:take|capture|snap|record|film)\b.*\b(?:photo|picture|selfie|camera|video)\b/i,
  /\b(?:set|create|change|cancel|delete|start|stop|turn\s+on|turn\s+off|adjust)\b.*\b(?:alarm|timer)\b/i,
  /\b(?:book|reserve|register|sign\s+up|log\s+in|login|check\s+in|pay)\b.*\b(?:website|site|browser|page|form|button|service|account|flight|hotel|table|appointment|bill)\b/i,
  /\b(maximize|minimize|restore)\s+(this\s+|active\s+|all\s+)?(window|windows)\b/i,
  /\b(show\s+desktop|go\s+to\s+desktop|lock\s+(?:(?:the|my|this)\s+)?(?:screen|pc|computer|laptop|workstation))\b/i,
  /\b(shutdown|shut\s+down|restart\s+my|restart\s+computer|sleep\s+pc)\b/i,
  /^(?:please\s+)?(?:click|tap)\s+(?:on\s+)?(?:the\s+)?[a-z0-9_.-]+/i,
  /^(?:please\s+)?press\s+(?:the\s+)?(?:enter|return|escape|tab|space|backspace|delete|ctrl|control|alt|shift|win|windows|f(?:[1-9]|1[0-2]))\b/i,
  /^(?:please\s+)?type\s+.+\s+(?:into|in|on)\s+(?:the\s+)?(?:input|field|box|address\s+bar|search|chat|message|document|email|whatsapp|instagram)\b/i,
  /^(?:please\s+)?copy\s+.+\s+to\s+(?:the\s+)?clipboard\b/i,
  /\bscroll\s+(up|down)\b/i,
  /\b(search|find|google|browse|look\s+up)\s+(on|in|for)\s+(edge|chrome|google|youtube|spotify|amazon|flipkart|reddit|wikipedia|web|maps|internet)\b/i,
  /\b(?:search|find|look\s+up|browse|google)\s+(?:for\s+)?[\s\S]{1,120}\s+(?:on|in|using|via|through)\s+(?:google\s+)?(?:maps|youtube|spotify|amazon|flipkart|reddit|wikipedia|ebay|github|linkedin|twitter|tiktok|instagram|twitch|netflix)\b/i,
  /\b(?:search|find|look\s+up|browse|google)\s+(?:on\s+)?(?:youtube|spotify|amazon|flipkart|reddit|wikipedia|maps|ebay|github|linkedin|twitter|tiktok|instagram|twitch|netflix)\b/i,
  /\b(search\s+web|search\s+the\s+web|browse\s+to)\b/i,
  /\b(?:choose|pick|select|open|activate|expand|collapse|fill|complete|upload|attach|download|submit|toggle)\b.*\b(?:button|link|item|result|entry|option|menu|form|field|checkbox|dropdown|tab|page|website|screen|window)\b/i,
  /\b(?:how\s+much|how\s+many|what(?:\s+is|'s)?|show|check|tell\s+me|get|report)\b.*\b(?:ram|memory|cpu|processor|battery|storage|disk\s+space|operating\s+system|system\s+info(?:rmation)?|system\s+status)\b.*\b(?:this|my|the)?\s*(?:pc|computer|laptop|device|machine|system)?\b/i,
  /\b(not\s+open|not\s+opened|didn't\s+open|did\s+not\s+open|haven't\s+opened|have\s+not\s+opened|can't\s+see|cannot\s+see|open\s+it|open\s+again|do\s+it\s+again|try\s+again)\b/i,
  /\b(whatsapp|youtube|instagram|spotify|flipkart|amazon|netflix)\s+(is\s+not|not|again|please|now)\b/i,
];

const DEVICE_COMMAND_PREFIX = /^(?:open|launch|start|close|exit|quit|kill|play|pause|stop|resume|switch\s+to|bring\s+up|go\s+to|visit|order|buy|purchase|shop|add\s+to\s+cart|checkout|book|reserve|register|sign\s+up|log\s+in|login|check\s+in|pay|run|execute|exec|type|press|click|scroll|tap|swipe|copy|send|text|message|dm|tell|call|dial|phone|ring|read|view|check|inspect|show|take|capture|snap|record|film|set|turn|increase|decrease|lower|raise|maximize|minimize|restore|shutdown|shut\s+down|restart|sleep|lock|create|make|write|save|cat|delete|remove|move|rename|list|mute|unmute|search|browse|google|find|choose|pick|select|fill|complete|upload|attach|download|submit|toggle|enable|disable|connect|disconnect|configure|change|adjust|organize|reorder|group|pin|unpin|arrange|customize|zoom|resize|improve|fix|format|prepare)\b/i;

const SPOKEN_VERB_FORMS = Object.freeze({
  opening: "open", launching: "launch", starting: "start", closing: "close",
  playing: "play", pausing: "pause", stopping: "stop", resuming: "resume",
  switching: "switch", bringing: "bring", going: "go", visiting: "visit",
  ordering: "order", buying: "buy", adding: "add", checking: "check",
  reading: "read", showing: "show", taking: "take", capturing: "capture",
  setting: "set", turning: "turn", increasing: "increase", decreasing: "decrease",
  maximizing: "maximize", minimizing: "minimize", restoring: "restore",
  creating: "create", making: "make", writing: "write", saving: "save",
  deleting: "delete", removing: "remove", moving: "move", renaming: "rename",
  listing: "list", muting: "mute", unmuting: "unmute", searching: "search",
  browsing: "browse", googling: "google", finding: "find", choosing: "choose",
  picking: "pick", selecting: "select", filling: "fill", completing: "complete",
  uploading: "upload", attaching: "attach", downloading: "download", submitting: "submit",
  toggling: "toggle", enabling: "enable", disabling: "disable", connecting: "connect",
  disconnecting: "disconnect", configuring: "configure", changing: "change",
  adjusting: "adjust", texting: "text", messaging: "message", sending: "send",
  replying: "reply", forwarding: "forward", calling: "call", dialing: "dial",
  locking: "lock", looking: "look",
});

const deviceSpecsCommand = /^(?:(?:tell\s+me|show(?:\s+me)?|check|get|what(?:['’]s|\s+is|\s+are))\s+)?(?:my|this|the)\s+(?:device|computer|pc|laptop|system|machine)(?:['’]s)?\s+(?:config(?:uration)?|(?:hardware\s+)?spec(?:ification)?s|system\s+info(?:rmation)?)(?:\s+please)?[.?!]*$/i;

// Match current desktop requests only. Explanations, background processes and
// questions about other machines must not disclose window titles.
const windowNoun = "(?:apps|applications|programs|windows)";
const windowState = "(?:currently )?(?:open|runn?ing|active)";
const desktopTarget = "on (?:my|this|the) (?:pc|computer|laptop|desktop|device|system)";
const windowInventoryCommand = new RegExp(
  "^(?:(?:tell me|show me) )?(?:" +
    `(?:what|which|how many) ${windowNoun} (?:are|do i have) ${windowState}(?: (?:right now|now))?(?: ${desktopTarget})?|` +
    `(?:(?:list|show|check|get|detect) )?(?:all )?(?:(?:my|the) )?${windowNoun} (?:that are )?${windowState}(?: ${desktopTarget})?|` +
    `what(?: is|['’]s) ${windowState} ${desktopTarget}|` +
    `(?:(?:list|show|check|get|detect) )?(?:all )?(?:(?:my|the) )?(?:detected )?${windowState} ${windowNoun}(?: ${desktopTarget})?` +
  ")(?: right now| now| currently)?(?: please)?[.?!]*$", "i"
);

function isExplicitSystemInfoRequest(value) {
  const request = normalizeDeviceRequest(value);
  if (deviceSpecsCommand.test(request) || windowInventoryCommand.test(request)) return true;
  const text = String(value || "");
  const metric = /\b(?:ram|memory|cpu|processor|battery|storage|disk\s+space|operating\s+system|system\s+info(?:rmation)?|system\s+status)\b/i.test(text);
  const host = /\b(?:this|my|the)\s+(?:pc|computer|laptop|device|machine|system)\b/i.test(text);
  const personalMetric = /\b(?:my|this)\s+(?:ram|memory|cpu|processor|battery|storage|disk\s+space|operating\s+system)\b/i.test(text);
  const directAction = /\b(?:show|check|get|report)\b/i.test(text);
  return metric && (host || personalMetric || directAction);
}

function startsIntegrationAction(value, actions, targets) {
  const text = normalizeDeviceRequest(value);
  return new RegExp(`^(?:${actions})\\b[\\s\\S]{0,180}\\b(?:${targets})\\b`, "i").test(text);
}

function isExplicitPersonalIntegrationRequest(value) {
  const text = String(value || "");
  if (/^\s*how\s+(?:do|can|should|would)\s+(?:i|you)\b/i.test(text)) return false;
  const mailTargets = "emails?|e-mails?|gmail|inbox|outlook|mail|newsletters?";
  const mailActions = "send|reply|forward|read|search|find|check|show|list|summari[sz]e|archive|delete|mark|get|latest|recent|unread|today";
  const mailTask = startsIntegrationAction(text, mailActions, mailTargets)
    || /^\s*(?:what(?:\s+is|'s|\s+are)|which)\b[\s\S]{0,80}\b(?:latest|recent|unread)\b[\s\S]{0,80}\b(?:emails?|e-mails?|gmail|inbox|outlook|mail)\b/i.test(normalizeDeviceRequest(text))
    || /^\s*who\s+(?:sent|emailed)\b[\s\S]{0,160}\b(?:my\s+)?(?:emails?|e-mails?|gmail|inbox|outlook|mail)\b/i.test(normalizeDeviceRequest(text));
  if (mailTask) return true;

  const messagingTargets = "whatsapp|instagram|telegram|signal|messenger|messages?|chats?";
  const messagingActions = "send|reply|forward|read|search|find|check|show|list|summari[sz]e|latest|recent|unread|incoming";
  const request = normalizeDeviceRequest(text);
  const messagingTask = startsIntegrationAction(text, messagingActions, messagingTargets)
    || /^\s*who\s+(?:messaged|sent)\b[\s\S]{0,120}\b(?:whatsapp|instagram|telegram|signal|messenger|messages?|chats?)\b/i.test(request)
    || /^\s*(?:what|which)\b[\s\S]{0,100}\b(?:latest|recent|unread|incoming)\s+(?:messages?|chats?)\b[\s\S]{0,80}\b(?:whatsapp|instagram|telegram|signal|messenger)\b/i.test(request);
  if (messagingTask) return true;

  const calendarTargets = "calendar|meetings?|appointments?|events?";
  const calendarActions = "schedule|create|add|update|change|reschedule|cancel|delete|check|show|list|find|read|book|remind|upcoming|latest|today|tomorrow|this\\s+week|next";
  return startsIntegrationAction(text, calendarActions, calendarTargets)
    || /^\s*what(?:\s+is|'s)\s+(?:on|in)\b[\s\S]{0,80}\b(?:my\s+)?(?:calendar|meetings?|appointments?|events?)\b/i.test(request)
    || /^\s*what\s+do\s+i\s+have\b[\s\S]{0,80}\b(?:on|in)\s+(?:my\s+)?(?:calendar|meetings?|appointments?|events?)\b/i.test(request);
}

function normalizeDeviceRequest(value, { preserveEnding = false } = {}) {
  let text = String(value || "").trim()
    .replace(/^(?:hey\s+)?(?:sia|see\s+ya|seeya|shia|sierra)[,:\s-]*/i, "")
    .trim();

  // Normalize common spoken request framing before intent detection. This
  // lets polite requests take the same deterministic path as short commands.
  text = text
    .replace(/^(?:(?:i\s+(?:was|am)\s+|i['’]m\s+))?(?:just\s+)?wondering[, ]+(?:if|whether)\s+/i, "")
    .replace(/^i(?:['’]d| would)\s+(?:really\s+)?like\s+you\s+to\s+/i, "")
    .replace(/^do\s+me\s+a\s+favor\s+and\s+/i, "");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const previous = text;
    text = text
      .replace(/^(?:(?:(?:can|could|would|will)\s+you|you\s+(?:can|could|would|will))(?:\s+please)?(?:\s+mind)?|if\s+you\s+(?:can|could|would|will)|(?:can|could|would|will))\s+/i, "")
      .replace(/^if\s+i\s+/i, "")
      .replace(/^(?:please\s+)+/i, "")
      .replace(/^i\s+(?:want|need)\s+you\s+to\s+/i, "")
      .replace(/^i\s+(?:want|need)\s+to\s+/i, "")
      .replace(/^help\s+me\s+(?:to\s+)?/i, "")
      .trim();
    if (text === previous) break;
  }

  const firstWordMatch = text.match(/^([\p{L}]+)/u);
  const normalizedVerb = firstWordMatch && SPOKEN_VERB_FORMS[firstWordMatch[1].toLowerCase()];
  if (normalizedVerb) text = normalizedVerb + text.slice(firstWordMatch[0].length);

  // The end of a dictated message belongs to the recipient, including
  // wording such as "when you can" and "if possible".
  if (preserveEnding) return text;
  return text
    .replace(/\s+(?:when(?:ever)?\s+you\s+(?:can|get\s+a\s+chance|have\s+(?:a\s+)?moment)|if\s+possible|if\s+you\s+don['’]?t\s+mind)[.!?]*$/i, "")
    .trim();
}

function isInformationalQuestion(value) {
  return /^(?:how\b|what\b|why\b|when\b|where\b|who\b|which\b|explain\b|describe\b|tell\s+me\s+how\b|show\s+me\s+how\b)/i.test(String(value || "").trim());
}

function isExplicitScreenRequest(value) {
  return /\b(?:what\s+is\s+on\s+my\s+screen|what's\s+on\s+my\s+screen|what\s+is\s+on\s+the\s+screen|what\s+is\s+on\s+my\s+clipboard|(?:read|view|check|inspect|show|tell\s+me)\s+(?:my\s+)?(?:screen|messages|chats|whatsapp|notifications|inbox|window|clipboard|running\s+apps|open\s+windows))\b/i.test(String(value || ""));
}

function heuristicClassify(text) {
  const lower = text.toLowerCase().trim();
  const normalizedRequest = normalizeDeviceRequest(lower);
  const informational = isInformationalQuestion(lower) || isInformationalQuestion(normalizedRequest);
  if (!informational && /^compare\s+(?:current\s+)?prices?\b/i.test(normalizedRequest)
    && /\b(?:add|put|place)\b[^.!?]*\b(?:cart|basket|bag)\b/i.test(normalizedRequest)
    && !/\b(?:do not|don't|never)\s+(?:add|put|place)\b[^.!?]*\b(?:cart|basket|bag)\b/i.test(normalizedRequest)) {
    return "device_control";
  }
  const explicitSystemInfo = isExplicitSystemInfoRequest(lower);
  const explicitPersonalIntegration = isExplicitPersonalIntegrationRequest(lower);
  const canRouteDevice = (!informational && DEVICE_COMMAND_PREFIX.test(normalizedRequest))
    || isExplicitScreenRequest(lower) || explicitSystemInfo || explicitPersonalIntegration;

  // 1. Regex detection for explicit device-control requests
  if (canRouteDevice) {
    if (explicitSystemInfo || explicitPersonalIntegration) return "device_control";
    for (const pattern of DEVICE_CONTROL_PATTERNS) {
      if (pattern.test(normalizedRequest)) {
        return "device_control";
      }
    }
  }

  let bestCategory = null;
  let bestScore = 0;

  for (const { category, patterns } of CATEGORY_KEYWORD_PATTERNS) {
    if (category === "device_control" && !canRouteDevice) continue;
    const score = patterns.filter((pattern) => pattern.test(lower)).length;
    if (score > bestScore) {
      bestScore = score;
      bestCategory = category;
    }
  }

  // Require at least one matching signal
  return bestScore > 0 ? bestCategory : null;
}

async function llmClassify(text) {
  const categories = Object.keys(require("./modelRegistry").MODEL_REGISTRY).filter(
    (c) => c !== "default" && c !== "super_blend"
  );

  const systemPrompt = `Classify the user's prompt into exactly one of these categories: ${categories.join(
    ", "
  )}. Reply with ONLY the category name and nothing else.`;

  const fastClassifierModel = getModelForCategory("ultra_fast_chat", {
    freeTier: isFreeTierAccount(),
  }).model;

  try {
    const result = await callOpenRouter({
      model: fastClassifierModel,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: text },
      ],
      max_tokens: 15,
      temperature: 0.1,
    });
    const guess = result.trim().toLowerCase().replace(/[^a-z_]/g, "");
    return categories.includes(guess) ? guess : "default";
  } catch (err) {
    logStructuredEvent("classifier.fallback", { action: "classify", status: "failed", code: err?.code || "CLASSIFIER_FAILED" });
    return "default";
  }
}

async function classify(text) {
  const heuristicGuess = heuristicClassify(text);
  if (heuristicGuess) {
    return { category: heuristicGuess, method: "heuristic" };
  }

  const requestText = normalizeDeviceRequest(text);
  if (isInformationalQuestion(text) || isInformationalQuestion(requestText)) {
    return { category: "default", method: "heuristic" };
  }

  // Only pay the latency of an LLM classification call if the prompt hints at
  // an implicit device/system/app action that regex didn't catch.
  const maybeDeviceAction = /\b(app|screen|window|tab|browser|phone|mobile|pc|computer|laptop|desktop|file|folder|whatsapp|instagram|youtube|spotify|volume|battery|brightness|wifi|bluetooth|notify|notification)\b/i.test(text);
  if (!maybeDeviceAction) {
    return { category: "default", method: "heuristic" };
  }

  const llmGuess = await llmClassify(text);
  return { category: llmGuess, method: "llm" };
}

module.exports = { classify, heuristicClassify, normalizeDeviceRequest, isInformationalQuestion, deviceSpecsCommand, windowInventoryCommand };
