const test = require("node:test");
const assert = require("node:assert/strict");
const { classify, normalizeDeviceRequest } = require("../server/classifier");

test("writing and advice requests stay on the general assistant route", async () => {
  const result = await classify("Draft an email to my supplier about a late delivery");

  assert.equal(result.category, "default");
  assert.equal(result.method, "heuristic");
});

test("explicit device actions still enter device control", async () => {
  const result = await classify("Open Calculator for me");

  assert.equal(result.category, "device_control");
  assert.equal(result.method, "heuristic");
});

test("direct commands for apps outside the common-name list enter device control", async () => {
  for (const prompt of [
    "Open Genshin Impact",
    "Sia, please launch Krita for me",
    "Switch to Proton Mail",
    "Bring up Blender",
    "Visit Steam",
  ]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the device agent`);
    assert.equal(result.method, "heuristic");
  }
});

test("natural requests to work on an existing page or Office document enter device control", async () => {
  for (const prompt of [
    "Make this page easier to read",
    "Change the browser zoom to 125%",
    "Organize the tabs I have open",
    "Set up this spreadsheet in Excel",
    "Create a weekly budget in Excel",
    "Format my report in Word",
    "Prepare a presentation in PowerPoint",
  ]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the connected UI agent`);
    assert.equal(result.method, "heuristic");
  }
});

test("creating a website or editing prose in chat stays on the assistant route", async () => {
  for (const prompt of [
    "Make a website for my business",
    "Make this email more professional",
  ]) {
    const result = await classify(prompt);
    assert.notEqual(result.category, "device_control", `${prompt} should not be treated as a current-screen action`);
  }
});

test("ordinary explanations and questions that mention action words do not become device tasks", async () => {
  const prompts = [
    "How do I open a business bank account?",
    "Explain how to open source AI models",
    "What type of AI is SIA?",
    "Start by explaining how to play a role in an AI team",
    "How does a phone network work?",
  ];

  for (const prompt of prompts) {
    const result = await classify(prompt);
    assert.notEqual(result.category, "device_control", `${prompt} should stay a question, not execute a device task`);
  }
});

test("polite voice commands normalize to the same device route as typed commands", async () => {
  const prompts = [
    "Sia, could you please open the calendar?",
    "Can you play classical music on Spotify?",
    "Please press the Enter key",
    "Could you type hello into the search field?",
  ];

  for (const prompt of prompts) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the device agent`);
  }
});

test("natural spoken request framing routes app, platform search, and messaging tasks without a model call", async () => {
  const prompts = [
    "Would you mind opening Calculator?",
    "I was wondering if you could open Krita.",
    "Could you search for vegetarian restaurants on Google Maps?",
    "Would you send Anuj a WhatsApp message saying I am running late?",
  ];

  for (const prompt of prompts) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the device agent`);
    assert.equal(result.method, "heuristic", `${prompt} should not need a cloud classifier call`);
  }

  assert.equal(normalizeDeviceRequest("Would you mind opening Calculator?"), "open Calculator?");
  assert.equal(normalizeDeviceRequest("I was wondering if you could search for cafes online"), "search for cafes online");
});

test("natural PC facts, screen locking, notes, and page choices reach device control", async () => {
  for (const prompt of [
    "Lock the screen",
    "How much RAM does this PC have?",
    "Create a note called ideas.txt with these ideas",
    "Choose the second result in Chrome",
    "Open the second item and fill in the form with my name",
    "Open WhatsApp on my Android phone",
    "Read my latest WhatsApp messages",
    "Enable Bluetooth",
    "Connect to my home Wi-Fi",
    "Change my wallpaper",
    "Take a photo with the camera",
    "Record a video",
    "Reply to the latest email",
    "Forward this email to Alex",
    "Archive the latest email",
    "Read my latest email",
    "Schedule a meeting tomorrow",
    "What is on my calendar today?",
    "Search YouTube for a painting tutorial",
    "Search Amazon for a phone case",
    "Set an alarm for 7 AM",
    "Book a table on OpenTable",
  ]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the device agent`);
    assert.equal(result.method, "heuristic", `${prompt} should not need a model call just to route`);
  }
});

test("general RAM explanations stay informational instead of reading local PC stats", async () => {
  const result = await classify("What is RAM?");
  assert.notEqual(result.category, "device_control");
  assert.equal(result.method, "heuristic");
});

test("email how-to questions remain advice instead of triggering inbox actions", async () => {
  const result = await classify("How do I reply to an email?");
  assert.notEqual(result.category, "device_control");
  assert.equal(result.method, "heuristic");
});

test("voice checks and general chat questions do not become messaging actions from distant keywords", async () => {
  for (const prompt of [
    "Sia microphone verification. Please answer in chat exactly VOICE CHECK OK. Do not run any device action.",
    "Can you tell me why people check their chat history?",
  ]) {
    const result = await classify(prompt);
    assert.notEqual(result.category, "device_control", `${prompt} should stay a conversational request`);
    assert.equal(result.method, "heuristic");
  }
});

test("short retrieval requests still route to the matching personal integration", async () => {
  for (const prompt of [
    "Latest WhatsApp messages",
    "What are my latest emails?",
    "Upcoming meetings on my calendar",
  ]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should reach the connected integration`);
    assert.equal(result.method, "heuristic");
  }
});

test("relative volume commands route to device control", async () => {
  for (const prompt of ["increase the volume by 10%", "lower volume by 5", "turn the volume down", "set the volume to 42%"]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should route to device control`);
    assert.equal(result.method, "heuristic");
  }
});

test("everyday file, media, settings, messaging, shopping, and clipboard commands route deterministically", async () => {
  for (const prompt of [
    "Move report.docx to Documents",
    "Delete the temporary file",
    "Turn Bluetooth on",
    "Play the next track",
    "Who messaged me on WhatsApp?",
    "Archive the latest newsletter",
    "Find the cheapest iPhone 15 Pro Max and add it to my cart",
    "Copy the current webpage URL to my clipboard",
    "Swipe down on my Android phone",
  ]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control");
    assert.equal(result.method, "heuristic");
  }
});

test("device routing does not turn writing or how-to questions into file or inbox actions", async () => {
  for (const prompt of [
    "Write a story about taking notes",
    "How do I archive a newsletter?",
    "How do I turn Bluetooth on?",
  ]) {
    const result = await classify(prompt);
    assert.notEqual(result.category, "device_control");
  }
});

test("routing matches whole keywords and keeps code generation separate from PC commands", async () => {
  const cases = [
    ["OCR this image", "vision_fast"],
    ["Summarize full codebase architecture", "long_context"],
    ["Write a PowerShell script", "coding_fast"],
    ["Run a PowerShell script", "device_control"],
    ["Analyze assumptions carefully", "deep_thinking"],
    ["Solve this arithmetic challenge", "fast_reasoning"],
    ["Find recent evidence about sleep", "research"],
    ["Translate this paragraph to French", "multilingual"],
    ["Tell a funny story", "witty_unfiltered"],
  ];

  for (const [prompt, expected] of cases) {
    const result = await classify(prompt);
    assert.equal(result.category, expected, `${prompt} should route to ${expected}`);
  }
});
