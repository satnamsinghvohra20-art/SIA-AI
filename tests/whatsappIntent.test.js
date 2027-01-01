const test = require("node:test");
const assert = require("node:assert/strict");
const { parseWhatsAppMessageRequest, resolveWhatsAppMessageRequest } = require("../server/whatsappIntent");
const { startTask, confirmPending } = require("../server/deviceControl/agentLoop");
const browserBridge = require("../server/deviceControl/browserBridge");
const mobileBridge = require("../server/deviceControl/mobileBridge");
const { prepareWhatsAppSubmission } = require("../server/whatsappSubmission");

test("a shared browser does not carry contact follow-ups into another owner's voice session", async t => {
  const { withOwnerMemory } = require("../server/accounts/memoryIdentity");
  const { clearWhatsAppClarification } = require("../server/whatsappIntent");
  t.mock.method(browserBridge, "isConnected", () => true);
  t.mock.method(browserBridge, "sendCommand", async (_, type) => {
    assert.equal(type, "resolve_whatsapp_contact");
    return { available:true, ambiguous:true, matches:["Alex"] };
  });
  const ask = (body, scope) => resolveWhatsAppMessageRequest("Message Alex: " + body, "shared-pc", scope);
  const reply = scope => resolveWhatsAppMessageRequest("+1 202 555 0149", "shared-pc", scope);
  await withOwnerMemory("owner-A", async () => {
    assert.match((await ask("First owner")).error,/multiple WhatsApp contacts/i);
    await ask("Chat one", "scope-one");
    await ask("Chat two", "scope-two");
  });
  await withOwnerMemory("owner-B", async () => {
    assert.equal((await reply()).recognized,false);
    await ask("Other owner");
    clearWhatsAppClarification("other-pc","scope-two");
  });
  await withOwnerMemory("owner-A", async () => {
    clearWhatsAppClarification("other-pc","scope-one");
    assert.equal((await reply("scope-one")).recognized,false);
    assert.equal((await reply("scope-two")).message,"Chat two");
    assert.equal((await reply()).message,"First owner");
  });
  await withOwnerMemory("owner-B", async () => {
    assert.equal((await reply()).message,"Other owner");
  });
});

test("short WhatsApp commands isolate the exact recipient and preserve the full body", async t => {
  t.mock.method(browserBridge, "isConnected", () => true);
  const lookups = [];
  t.mock.method(browserBridge, "sendCommand", async (_, type, {candidates}) => {
    assert.equal(type, "resolve_whatsapp_contact");
    lookups.push(candidates);
    return {contact:candidates[0], available:true};
  });
  const cases = [
    ["Message anuj Hi bro how you are doing?", "anuj", "Hi bro how you are doing?"],
    ["Message anuj hi bro how you're doing?", "anuj", "hi bro how you're doing?"],
    ["Message Lia M. Roy: Can we meet at 5:30?\nPlease confirm.", "Lia M. Roy", "Can we meet at 5:30?\nPlease confirm."],
    ["Sia, please message Priya Kaur Hello Priya, how are you?", "Priya Kaur", "Hello Priya, how are you?"],
    ["Send a message to Dev: please send this to Chris on WhatsApp", "Dev", "please send this to Chris on WhatsApp"],
    ["Message Priya Hi! remind Dev to call on WhatsApp", "Priya", "Hi! remind Dev to call on WhatsApp"],
    ["Text ‘Marta López’: I'll be there when I can.", "Marta López", "I'll be there when I can."],
    ["Send msg to ਅਮਨ ਸਿੰਘ ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ", "ਅਮਨ ਸਿੰਘ", "ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ"],
    ["Message ज्योति नमस्ते जी", "ज्योति", "नमस्ते जी"],
    ["Message Shop 2: 3 parcels", "Shop 2", "3 parcels"],
    ["Message 24 Seven: 3 parcels", "24 Seven", "3 parcels"],
    ["Message My Mom: Back at 7.", "My Mom", "Back at 7."],
    ["Message City Call Center: I need help.", "City Call Center", "I need help."],
    ["Message Taylor Can Lee: Are you coming?", "Taylor Can Lee", "Are you coming?"],
    ["Message Sam meet me at 5:30", "Sam", "meet me at 5:30"],
    ["WhatsApp Ana María: Call me if possible.", "Ana María", "Call me if possible."],
    ["Message Team 😊: See you at 7!", "Team 😊", "See you at 7!"],
  ];
  for (const [command,to,message] of cases) {
    const parsed = await resolveWhatsAppMessageRequest(command, "short-commands");
    assert.deepEqual(parsed, { recognized:true, to, message }, command);
    assert.deepEqual(lookups.at(-1), [to]);
    const submission = prepareWhatsAppSubmission("short-commands", {}, command, parsed);
    assert.equal(submission.explicitWhatsAppSend, true, command);
  }
  assert.equal(lookups.length, cases.length);
});

test("short messages never guess a body, cross channels or send from an edit", async t => {
  const lookup = t.mock.method(browserBridge, "sendCommand", async () => ({}));
  t.mock.method(browserBridge, "isConnected", () => true);
  for (const input of ["Message Sam", "Message Priya Singh", "Message Riya:", "Text +1 202 555 0143", "Message +123: hi"]) {
    const result = await resolveWhatsAppMessageRequest(input, "empty");
    assert.ok(result.error, input);
    assert.equal(result.message, undefined);
  }
  for (const input of ["Text editor", "Text to speech", "Message history", "Text file notes.txt",
    "Message Mary on Telegram: hello", "Message Kim on Instagram: hi", "Don't message Sam hi",
    "What message should I write?", "Write a message to Sam: test"]) {
    assert.equal(parseWhatsAppMessageRequest(input).recognized, false, input);
  }
  assert.equal(lookup.mock.callCount(), 0);
  for (const prefix of ["Message", "Send a WhatsApp message to"]) {
    const unclear = await resolveWhatsAppMessageRequest(prefix + " +1 202 555 0149 2 seats", "empty");
    assert.match(unclear.error, /colon/i);
    assert.equal(unclear.to, undefined);
    const clear = await resolveWhatsAppMessageRequest(prefix + " +1 202 555 0149: 2 seats", "empty");
    assert.equal(clear.number, "12025550149");
    assert.equal(clear.message, "2 seats");
  }
  const input = "Message Rita: Good morning";
  const parsed = parseWhatsAppMessageRequest(input);
  for (const options of [{editedMessageId:"old"}, {reviewBeforeSend:true}, {files:[{}]}, {workflow:{}}, {whatsAppSendId:42}]) {
    assert.equal(prepareWhatsAppSubmission("checked", options, input, parsed).explicitWhatsAppSend, false);
  }
  assert.equal(prepareWhatsAppSubmission("checked", {}, input, {...parsed,to:"Rita Sharma"}).explicitWhatsAppSend, false);
});

test("WhatsApp intent parser understands the compact request and clear multi-word names", () => {
  assert.deepEqual(parseWhatsAppMessageRequest("Send WhatsApp message anuj hello."), {
    recognized: true,
    to: "anuj",
    message: "hello.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest('Sia, send WhatsApp message "Anuj Singh": Hey bro.'), {
    recognized: true,
    to: "Anuj Singh",
    message: "Hey bro.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Sia, send a WhatsApp message to ‘Aabha Waghmare’: I’ll be ten minutes late."), {
    recognized: true,
    to: "Aabha Waghmare",
    message: "I’ll be ten minutes late.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Open WhatsApp and send a message to anuj. Hello."), {
    recognized: true,
    to: "anuj",
    message: "Hello.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Send WhatsApp message to Anuj: Hi Anuj, this is a test message from SIA."), {
    recognized: true,
    to: "Anuj",
    message: "Hi Anuj, this is a test message from SIA.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Send a WhatsApp message to Anuj. Hey bro."), {
    recognized: true,
    to: "Anuj",
    message: "Hey bro.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Text Anuj on WhatsApp: I am running late."), {
    recognized: true,
    to: "Anuj",
    message: "I am running late.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Send a message to Anuj Singh on WhatsApp saying I am running late."), {
    recognized: true,
    to: "Anuj Singh",
    message: "I am running late.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Text to ‘Aabha Waghmare’ on WhatsApp: I will call you."), {
    recognized: true,
    to: "Aabha Waghmare",
    message: "I will call you.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Send I am running late to Anuj Singh on WhatsApp"), {
    recognized: true,
    to: "Anuj Singh",
    message: "I am running late",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Send WhatsApp message Anuj Singh hello there."), {
    recognized: true,
    contactResolutionRequired: true,
    contactSearchCandidates: ["Anuj Singh"],
  });
  const greetingComma = parseWhatsAppMessageRequest("Send WhatsApp message Anuj Hi Anuj, this is a test message from SIA.");
  assert.equal(greetingComma.recognized, true);
  assert.equal(greetingComma.contactResolutionRequired, true, "a comma inside the message greeting must not be mistaken for the name/message boundary");
  assert.ok(greetingComma.contactSearchCandidates.includes("Anuj"));
  assert.deepEqual(parseWhatsAppMessageRequest('Open WhatsApp and message "Anuj Singh": Hey bro.'), {
    recognized: true,
    to: "Anuj Singh",
    message: "Hey bro.",
  });
  assert.equal(parseWhatsAppMessageRequest("send whatsapp message anuj").recognized, true);
  assert.match(parseWhatsAppMessageRequest("send whatsapp message anuj").error, /contact and message/i);
  assert.equal(parseWhatsAppMessageRequest("send whatsapp message anuj hello and open calculator").recognized, false);
  assert.deepEqual(parseWhatsAppMessageRequest("Would you send Anuj a WhatsApp message saying I am running late."), {
    recognized: true,
    to: "Anuj",
    message: "I am running late.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Could you send Anuj a WhatsApp message?"), {
    recognized: true,
    error: "Please include the message you want sent to this WhatsApp contact.",
  });
  assert.equal(parseWhatsAppMessageRequest("tell me a short joke").recognized, false);
});

test("incomplete WhatsApp requests never turn wording or a phone number into a message", async (t) => {
  const lookup = t.mock.method(browserBridge, "sendCommand", async () => ({}));
  t.mock.method(browserBridge, "isConnected", () => true);
  for (const request of [
    "Send a WhatsApp message to Anuj",
    "Send WhatsApp message to Anuj.",
    "Send WhatsApp message to Anuj Singh:",
    "Send WhatsApp message to ‘Anuj Singh’",
    "Send WhatsApp message to +91 98765 43210",
    "Send WhatsApp message to +123",
    "Send a message to Anuj on WhatsApp",
    "Text Priya Sharma on WhatsApp.",
    "Message +1 202 555 0112 on WhatsApp:",
    "Message Meera on WhatsApp saying",
    "Send a WhatsApp message to Anuj on WhatsApp.",
  ]) {
    const result = await resolveWhatsAppMessageRequest(request, "incomplete-message");
    assert.equal(result.recognized, true, request);
    assert.match(result.error || "", /include.*message/i, request);
    assert.equal(result.to, undefined);
    assert.equal(result.message, undefined);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test("international WhatsApp numbers route directly instead of searching contacts", async (t) => {
  t.mock.method(browserBridge, "isConnected", () => false);
  const lookup = t.mock.method(browserBridge, "sendCommand", async () => {
    throw new Error("numeric recipients must not use contact search");
  });
  const cases = [
    ["Send WhatsApp message to +1 202 555 0123: 12 boxes", "+1 202 555 0123", "12 boxes", "12025550123"],
    ["Send WhatsApp message to +1 202 555 0123, 123", "+1 202 555 0123", "123", "12025550123"],
    ["Send WhatsApp message to +1 202 555 0123:12:45  sharp\nBring lunch", "+1 202 555 0123", "12:45  sharp\nBring lunch", "12025550123"],
    ["Send WhatsApp message to 0065 6123 4567 hello", "0065 6123 4567", "hello", "6561234567"],
    ["Send WhatsApp message to +65 6123 4567 saying 2 items", "+65 6123 4567", "2 items", "6561234567"],
    ["Send WhatsApp message +91 98765 43210 Hello there.", "+91 98765 43210", "Hello there.", "919876543210"],
    ["Send WhatsApp message +91 98765‑43210 Hello there.", "+91 98765‑43210", "Hello there.", "919876543210"],
    ["Send WhatsApp message ＋９１ ９８７６５ ４３２１０ Hello there.", "＋９１ ９８７６５ ４３２１０", "Hello there.", "919876543210"],
    ["Send WhatsApp message 09876543210 Hello there.", "09876543210", "Hello there.", "919876543210"],
    ["Send WhatsApp message to 919876543210: Hello there.", "919876543210", "Hello there.", "919876543210"],
    ["Send WhatsApp message 9876543210 Hello there.", "9876543210", "Hello there.", "919876543210"],
    ["Send WhatsApp message 98765 43210 Hello there.", "98765 43210", "Hello there.", "919876543210"],
    ["Send Hello there to +919876543210 on WhatsApp", "+919876543210", "Hello there", "919876543210"],
    ["Text +919876543210 on WhatsApp: Hello there.", "+919876543210", "Hello there.", "919876543210"],
  ];
  for (const [instruction, to, message, number] of cases) {
    const result = await resolveWhatsAppMessageRequest(instruction, `numeric-recipient-${Math.random()}`);
    assert.deepEqual(result, { recognized: true, to, message, number }, instruction);
  }
  assert.equal(lookup.mock.callCount(), 0, "numeric recipients should go to WhatsApp's direct-chat route, not contact lookup");
});

test("chat submission preserves a spaced international number through the verified browser send", async (t) => {
  const instruction = "Send WhatsApp message +91 98765 43210 Hello there.";
  const sessionId = "numeric-chat-submit-test";
  const commands = [];
  t.mock.method(browserBridge, "isConnected", () => true);
  t.mock.method(browserBridge, "sendCommand", async (...args) => {
    commands.push(args);
    if (args[1] === "resolve_whatsapp_contact") throw new Error("numeric recipients must skip contact lookup");
    return { sent: true, verified: true, reusedTab: true };
  });
  t.mock.method(mobileBridge, "isDeviceConnected", () => false);

  const parsedWhatsAppRequest = await resolveWhatsAppMessageRequest(instruction, sessionId);
  const submission = prepareWhatsAppSubmission(sessionId, {}, instruction, parsedWhatsAppRequest);
  assert.equal(submission.explicitWhatsAppSend, true);
  const task = await startTask({ sessionId, instruction, ...submission });

  assert.equal(task.status, "done");
  assert.match(task.finalAnswer, /was sent/);
  assert.deepEqual(commands, [[sessionId, "send_whatsapp", {
    to: "+91 98765 43210", message: "Hello there.", number: "919876543210",
  }]]);
});

test("WhatsApp preserves the full greeting and polite message endings without searching for the body", async (t) => {
  t.mock.method(browserBridge, "isConnected", () => true);
  const lookup = t.mock.method(browserBridge, "sendCommand", async (_id, _action, params) => ({ contact: params.candidates[0] }));
  for (const [request, name, body] of [
    ["Sia, send a WhatsApp message to Anuj Hi Anuj, this is a test message from SIA.", "Anuj", "Hi Anuj, this is a test message from SIA."],
    ["Send WhatsApp message to Anuj Singh Hey Anuj, call me when you can.", "Anuj Singh", "Hey Anuj, call me when you can."],
    ["Send WhatsApp message to Anuj: call me if possible", "Anuj", "call me if possible"],
    ["Send WhatsApp message to Anuj: I said 'thank you'", "Anuj", "I said 'thank you'"],
  ]) {
    const result = await resolveWhatsAppMessageRequest(request, "complete-message");
    assert.deepEqual(result, { recognized: true, to: name, message: body });
    assert.deepEqual(lookup.mock.calls.at(-1).arguments[2].candidates, [name]);
  }
});

test("WhatsApp sends only the recipient to contact search, even for multiline or international messages", async t => {
  t.mock.method(browserBridge, "isConnected", () => true);
  const calls = [];
  t.mock.method(browserBridge, "sendCommand", async (id, action, params) => {
    assert.equal(action, "resolve_whatsapp_contact");
    calls.push(params.candidates);
    return { contact: params.candidates[0] };
  });
  const cases = [
    ["Send a WhatsApp message to Priya Sharma: Hi!\nCan we meet at 5:30?", "Priya Sharma", "Hi!\nCan we meet at 5:30?"],
    ["Send WhatsApp message to Mary Jones: Please reach Lee on WhatsApp tomorrow.", "Mary Jones", "Please reach Lee on WhatsApp tomorrow."],
    ["Message Lee on WhatsApp: Please forward to Mary on WhatsApp.", "Lee", "Please forward to Mary on WhatsApp."],
    ["Send I am running late to Priya Sharma on WhatsApp.", "Priya Sharma", "I am running late"],
    ["Send WhatsApp message to Lee: -2 today\n+3 tomorrow", "Lee", "-2 today\n+3 tomorrow"],
    ["Send WhatsApp message to ‘Marta López’:\nCheck this\nand open the link", "Marta López", "Check this\nand open the link"],
    ["Message ज्योति on WhatsApp: नमस्ते!", "ज्योति", "नमस्ते!"],
    ["Send ਗੁਰਪ੍ਰੀਤ a WhatsApp message: See you!", "ਗੁਰਪ੍ਰੀਤ", "See you!"],
  ];
  for (const [request, to, message] of cases) {
    const parsed = await resolveWhatsAppMessageRequest(request, "multi-body");
    assert.deepEqual(parsed, { recognized: true, to, message }, request);
    assert.deepEqual(calls.at(-1), [to], request);
    assert.equal(prepareWhatsAppSubmission("multi-body", {}, request, parsed).explicitWhatsAppSend, true);
  }
  assert.equal(calls.length, cases.length);
});

test("direct numbers work before or after WhatsApp, independent of the contact list and message digits", async t => {
  t.mock.method(browserBridge, "isConnected", () => true);
  t.mock.method(mobileBridge, "isDeviceConnected", () => false);
  const commands = [];
  t.mock.method(browserBridge, "sendCommand", async (_session, action, params) => {
    commands.push({ action, params });
    return { sent: true, verified: true, reusedTab: true };
  });
  const cases = [
    ["Send +1 (202) 555-0112 a WhatsApp message saying See you soon!", "+1 (202) 555-0112", "12025550112", "See you soon!"],
    ["Send +44 20 7946 0123 a WhatsApp message: -2 today\nLine 2", "+44 20 7946 0123", "442079460123", "-2 today\nLine 2"],
    ["Send WhatsApp message to +१ २०२ ५५५ ०११३: ३ बजे", "+१ २०२ ५५५ ०११३", "12025550113", "३ बजे"],
    ["Send WhatsApp message to +੧ ੨੦੨ ੫੫੫ ੦੧੧੪ that I will be late", "+੧ ੨੦੨ ੫੫੫ ੦੧੧੪", "12025550114", "I will be late"],
    ["Send WhatsApp message to +١ ٢٠٢ ٥٥٥ ٠١١٥: ١٢:٤٥", "+١ ٢٠٢ ٥٥٥ ٠١١٥", "12025550115", "١٢:٤٥"],
    ["Send WhatsApp message to +۱ ۲۰۲ ۵۵۵ ۰۱۱۶: ۲ items", "+۱ ۲۰۲ ۵۵۵ ۰۱۱۶", "12025550116", "۲ items"],
  ];
  const sessionId = "phone-first";
  for (const [instruction, to, number, message] of cases) {
    const parsed = await resolveWhatsAppMessageRequest(instruction, sessionId);
    assert.deepEqual(parsed, { recognized: true, to, number, message }, instruction);
    const submission = prepareWhatsAppSubmission(sessionId, {}, instruction, parsed);
    assert.equal(submission.explicitWhatsAppSend, true);
    const task = await startTask({ sessionId, instruction, ...submission });
    assert.equal(task.status, "done");
    assert.deepEqual(commands.at(-1), { action: "send_whatsapp", params: { to, number, message } });
    assert.equal(prepareWhatsAppSubmission(sessionId, {}, instruction, parsed).duplicate.code, "DUPLICATE_SEND");
  }
  for (const instruction of ["Send +1 202 555 0112 a WhatsApp message:", "Send WhatsApp message to +१ २०२ ५५५ ०११३", "Send WhatsApp message to +1 202 555 0112 saying", "Send +123 a WhatsApp message: hello"]) {
    const parsed = await resolveWhatsAppMessageRequest(instruction, sessionId);
    assert.ok(parsed.error, instruction);
    assert.equal(prepareWhatsAppSubmission(sessionId, {}, instruction, parsed).explicitWhatsAppSend, false);
  }
  assert.equal(commands.length, cases.length);
});

test("multi-word WhatsApp recipients are resolved against the connected WhatsApp contact search", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const requests = [];
  browserBridge.isConnected = (sessionId) => sessionId === "contact-lookup-test";
  browserBridge.sendCommand = async (...args) => {
    requests.push(args);
    return { contact: "Anuj Singh", ambiguous: false, matches: ["Anuj Singh"] };
  };
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const result = await resolveWhatsAppMessageRequest(
    "Send a WhatsApp message to Anuj Singh Hey bro.",
    "contact-lookup-test",
  );
  assert.deepEqual(result, { recognized: true, to: "Anuj Singh", message: "Hey bro." });
  assert.deepEqual(requests, [[
    "contact-lookup-test",
    "resolve_whatsapp_contact",
    { candidates: ["Anuj Singh"] },
  ]]);
});

test("WhatsApp contact resolution separates the actual contact name from a greeting and its comma", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const requests = [];
  browserBridge.isConnected = (sessionId) => sessionId === "greeting-comma-test";
  browserBridge.sendCommand = async (...args) => {
    requests.push(args);
    return { contact: "Anuj", ambiguous: false, matches: ["Anuj"] };
  };
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const result = await resolveWhatsAppMessageRequest(
    "Send WhatsApp message Anuj Hi Anuj, this is a test message from SIA.",
    "greeting-comma-test",
  );
  assert.deepEqual(result, { recognized: true, to: "Anuj", message: "Hi Anuj, this is a test message from SIA." });
  assert.equal(requests[0][1], "resolve_whatsapp_contact");
  assert.ok(requests[0][2].candidates.includes("Anuj"));
});

test("explicit WhatsApp recipient and message are verified against contacts before approval", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  let request;
  browserBridge.isConnected = (sessionId) => sessionId === "explicit-recipient-test";
  browserBridge.sendCommand = async (...args) => {
    request = args;
    return { contact: "Anuj", ambiguous: false, matches: ["Anuj"] };
  };
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const result = await resolveWhatsAppMessageRequest(
    "Send WhatsApp message to Anuj: Hi Anuj, this is a test message from SIA.",
    "explicit-recipient-test",
  );
  assert.deepEqual(result, { recognized: true, to: "Anuj", message: "Hi Anuj, this is a test message from SIA." });
  assert.deepEqual(request, ["explicit-recipient-test", "resolve_whatsapp_contact", { candidates: ["Anuj"] }]);
});

test("ambiguous WhatsApp contacts are not approved as a recipient guess", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  browserBridge.isConnected = (sessionId) => sessionId === "ambiguous-explicit-test";
  browserBridge.sendCommand = async () => ({ contact: "", ambiguous: true, matches: ["Anuj", "Anuj Singh"] });
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const result = await resolveWhatsAppMessageRequest(
    "Send WhatsApp message to Anuj: Hi Anuj, this is a test message from SIA.",
    "ambiguous-explicit-test",
  );
  assert.equal(result.to, undefined);
  assert.match(result.error, /Anuj, Anuj Singh/);
  assert.match(result.error, /No message was sent/);
});

test("voice-style WhatsApp tasks resolve the contact and show the exact message for approval", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const commands = [];
  browserBridge.isConnected = (sessionId) => sessionId === "voice-contact-test";
  browserBridge.sendCommand = async (...args) => {
    commands.push(args);
    return { contact: "Anuj Singh", ambiguous: false, matches: ["Anuj Singh"] };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const task = await startTask({
    sessionId: "voice-contact-test",
    instruction: "Send a WhatsApp message to Anuj Singh Hey bro.",
  });
  assert.equal(task.status, "awaiting_confirmation");
  assert.deepEqual(task.pendingConfirmation.params, { to: "Anuj Singh", message: "Hey bro." });
  assert.equal(commands.length, 1, "contact lookup is read-only; a send waits for approval");
  assert.equal(commands[0][1], "resolve_whatsapp_contact");
});

test("WhatsApp contact lookup never guesses when a name is ambiguous or unavailable", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async () => ({ contact: "", ambiguous: true, matches: ["Anuj Singh", "Anuj Singh"] });
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const ambiguous = await resolveWhatsAppMessageRequest("Send WhatsApp message Anuj Singh hello there.", "ambiguous-contact-test");
  assert.match(ambiguous.error, /multiple WhatsApp contacts|more than one WhatsApp contact/i);
  assert.equal(ambiguous.to, undefined);

  browserBridge.isConnected = () => false;
  const unavailable = await resolveWhatsAppMessageRequest("Send WhatsApp message Anuj Singh hello there.", "unpaired-contact-test");
  assert.match(unavailable.error, /connected WhatsApp Companion/i);
  assert.equal(unavailable.to, undefined);
});

test("a missing WhatsApp contact keeps its message for a verified name clarification", async t => {
  const originalConnected = browserBridge.isConnected;
  const originalCommand = browserBridge.sendCommand;
  const calls = [];
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async (_session, action, params) => {
    calls.push({action, params});
    return params.candidates[0] === "Jaan Singh"
      ? {contact:"Jaan Singh", ambiguous:false, matches:["Jaan Singh"]}
      : {contact:"", ambiguous:false, matches:[]};
  };
  t.after(() => {
    browserBridge.isConnected = originalConnected;
    browserBridge.sendCommand = originalCommand;
  });

  const pending = await resolveWhatsAppMessageRequest(
    "Send a WhatsApp message to my Jaan. I need one BHK urgently in Jai Nam.",
    "missing-contact-followup",
  );
  assert.match(pending.error, /holding the message for five minutes/i);
  assert.match(pending.error, /No message was sent/);
  const clarified = await resolveWhatsAppMessageRequest("Jaan Singh", "missing-contact-followup");
  assert.deepEqual(clarified, {
    recognized:true,
    to:"Jaan Singh",
    message:"I need one BHK urgently in Jai Nam.",
  });
  assert.deepEqual(calls.map(call => call.params.candidates[0]), ["my Jaan", "Jaan Singh"]);
  assert.equal(calls.some(call => call.action === "send_whatsapp"), false);
});

test("WhatsApp contact ambiguity keeps the message for a phone-number choice and still requires send approval", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const commands = [];
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async (...args) => {
    commands.push(args);
    if (args[1] === "resolve_whatsapp_contact") {
      return { contact: "", ambiguous: true, matches: ["Anuj Singh", "Anuj Singh"] };
    }
    return { sent: true, verified: true };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const ambiguous = await resolveWhatsAppMessageRequest(
    "Send WhatsApp message Anuj Singh hello there.",
    "ambiguous-phone-followup-test",
  );
  assert.match(ambiguous.error, /reply with the complete phone number and country code/i);
  assert.match(ambiguous.error, /message while you choose/i);

  const indianMobile = await resolveWhatsAppMessageRequest(
    "9876543210",
    "ambiguous-phone-followup-test",
  );
  assert.deepEqual(indianMobile, {
    recognized: true,
    to: "Anuj Singh",
    number: "919876543210",
    message: "hello there.",
  });

  const ambiguousAgain = await resolveWhatsAppMessageRequest(
    "Send WhatsApp message Anuj Singh hello there.",
    "ambiguous-phone-followup-test",
  );
  assert.match(ambiguousAgain.error, /reply with the complete phone number and country code/i);

  const clarified = await resolveWhatsAppMessageRequest(
    "+91 98765 43210",
    "ambiguous-phone-followup-test",
  );
  assert.deepEqual(clarified, {
    recognized: true,
    to: "Anuj Singh",
    number: "919876543210",
    message: "hello there.",
  });

  const approval = await startTask({
    sessionId: "ambiguous-phone-followup-test",
    instruction: "Send WhatsApp message Anuj Singh hello there.",
    parsedWhatsAppRequest: clarified,
  });
  assert.equal(approval.status, "awaiting_confirmation");
  assert.deepEqual(approval.pendingConfirmation.params, {
    to: "Anuj Singh",
    message: "hello there.",
    number: "919876543210",
  });
  assert.equal(commands.filter(([, action]) => action === "send_whatsapp").length, 0,
    "contact clarification must never send before the separate approval");
});

test("a name-only WhatsApp clarification is checked against the signed-in contact directory", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const commands = [];
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async (...args) => {
    commands.push(args);
    if (args[1] === "resolve_whatsapp_contact" && args[2].candidates[0] === "Anuj Singh") {
      return { contact: "Anuj Singh", ambiguous: false, matches: ["Anuj Singh"] };
    }
    return { contact: "", ambiguous: true, matches: ["Anuj", "Anuj Singh"] };
  };
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const pending = await resolveWhatsAppMessageRequest("Send WhatsApp message Anuj hello there.", "ambiguous-name-followup-test");
  assert.match(pending.error, /Reply with the exact contact name/);
  assert.deepEqual(commands[0][2].candidates, ["Anuj"]);
  const clarified = await resolveWhatsAppMessageRequest("Anuj Singh", "ambiguous-name-followup-test");
  assert.deepEqual(clarified, { recognized: true, to: "Anuj Singh", message: "hello there." });
  assert.deepEqual(commands[1], [
    "ambiguous-name-followup-test",
    "resolve_whatsapp_contact",
    { candidates: ["Anuj Singh"] },
  ]);
});

test("signed-out contact lookup gives one login instruction and keeps clarifications available", async t => {
  const session = "signed-out-lookup";
  const instruction = "Send WhatsApp message to Anuj: hello there.";
  const reason = "WhatsApp Web is signed out. Link your phone in the existing WhatsApp tab, then retry. No message was sent.";
  t.mock.method(browserBridge, "isConnected", () => true);
  let signedIn = false;
  t.mock.method(browserBridge, "sendCommand", async (_id, action, params) => {
    assert.equal(action, "resolve_whatsapp_contact");
    if (!signedIn) throw new Error(reason);
    return params.candidates[0] === "Anuj Singh"
      ? { contact: "Anuj Singh" }
      : { ambiguous: true, matches: ["Anuj", "Anuj Singh"] };
  });
  assert.deepEqual(await resolveWhatsAppMessageRequest(instruction, session), { recognized: true, error: reason });
  signedIn = true;
  assert.match((await resolveWhatsAppMessageRequest(instruction, session)).error, /Reply with the exact contact name/);
  signedIn = false;
  assert.deepEqual(await resolveWhatsAppMessageRequest("Anuj Singh", session), { recognized: true, error: reason });
  signedIn = true;
  assert.deepEqual(await resolveWhatsAppMessageRequest("Anuj Singh", session),
    { recognized: true, to: "Anuj Singh", message: "hello there." });
});

test("WhatsApp contact lookup reports companion failures clearly and confirms nothing was sent", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async () => { throw new Error("SIA Companion timed out while performing the browser action."); };
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalSendCommand;
  });

  const result = await resolveWhatsAppMessageRequest("Send WhatsApp message Anuj Singh hello there.", "lookup-timeout-test");
  assert.match(result.error, /contact lookup timed out/i);
  assert.match(result.error, /no message was sent/i);
  assert.equal(result.to, undefined);
});

test("compact WhatsApp request pauses for approval, then reports only the verified send", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const browserCommands = [];
  browserBridge.isConnected = (sessionId) => sessionId === "whatsapp-intent-test";
  browserBridge.sendCommand = async (...args) => {
    browserCommands.push(args);
    if (args[1] === "resolve_whatsapp_contact") return { contact: "anuj", ambiguous: false, matches: ["anuj"] };
    return { sent: true, verified: true, reusedTab: true };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const first = await startTask({
    sessionId: "whatsapp-intent-test",
    instruction: "Send WhatsApp message anuj hello.",
  });
  assert.equal(first.status, "awaiting_confirmation");
  assert.equal(first.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(first.pendingConfirmation.params, { to: "anuj", message: "hello." });
  assert.equal(browserCommands.length, 1, "contact lookup is allowed before approval, but the message must not send");

  const decision = {
    sessionId: "whatsapp-intent-test",
    taskId: first.taskId,
    confirmationId: first.pendingConfirmation.confirmationId,
    approved: true,
  };
  const [completed, duplicate] = await Promise.all([confirmPending(decision), confirmPending(decision)]);
  assert.match(duplicate.error, /isn't waiting/);
  assert.equal(completed.status, "done");
  assert.equal(completed.finalAnswer, "Confirmed the WhatsApp message to anuj was sent.");
  assert.deepEqual(browserCommands, [
    ["whatsapp-intent-test", "resolve_whatsapp_contact", { candidates: ["anuj"] }],
    ["whatsapp-intent-test", "send_whatsapp", { to: "anuj", message: "hello." }],
  ]);
});

test("polite recipient-first WhatsApp request asks approval before sending", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const commands = [];
  browserBridge.isConnected = (sessionId) => sessionId === "spoken-whatsapp-test";
  browserBridge.sendCommand = async (...args) => {
    commands.push(args);
    if (args[1] === "resolve_whatsapp_contact") return { contact: "Anuj", ambiguous: false, matches: ["Anuj"] };
    return { sent: true, verified: true, reusedTab: true };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const pending = await startTask({
    sessionId: "spoken-whatsapp-test",
    instruction: "Would you send Anuj a WhatsApp message saying I am running late.",
  });
  assert.equal(pending.status, "awaiting_confirmation");
  assert.deepEqual(pending.pendingConfirmation.params, { to: "Anuj", message: "I am running late." });
  assert.equal(commands.length, 1, "contact lookup may run before approval; sending must wait");

  const completed = await confirmPending({
    sessionId: "spoken-whatsapp-test",
    taskId: pending.taskId,
    confirmationId: pending.pendingConfirmation.confirmationId,
    approved: true,
  });
  assert.equal(completed.status, "done");
  assert.deepEqual(commands, [
    ["spoken-whatsapp-test", "resolve_whatsapp_contact", { candidates: ["Anuj"] }],
    ["spoken-whatsapp-test", "send_whatsapp", { to: "Anuj", message: "I am running late." }],
  ]);
});

test("a WhatsApp follow-up belongs only to the original chat and can be cancelled", async (t) => {
  const session = "same-device";
  const lookups = [];
  t.mock.method(browserBridge, "isConnected", id => id === session);
  t.mock.method(browserBridge, "sendCommand", async (id, type) => {
    lookups.push([id, type]);
    return { ambiguous: true, matches: ["Anuj", "Anuj"] };
  });
  const ask = (text, scope) => resolveWhatsAppMessageRequest(text, session, scope);
  const request = "Send WhatsApp message to Anuj: First chat only.";
  const phone = "+91 98765 43210";
  assert.match((await ask(request, "chat-a")).error, /multiple WhatsApp contacts/i);
  assert.deepEqual(await ask(phone, "chat-b"), { recognized: false });
  assert.equal((await ask(phone, "chat-a")).message, "First chat only.");
  await ask(request, "chat-a");
  assert.match((await ask("cancel", "chat-a")).error, /cancelled/);
  assert.deepEqual(await ask(phone, "chat-a"), { recognized: false });
  const explicit = await ask("Send WhatsApp message to +91 98765 43210: Hi.", "chat-b");
  assert.equal(explicit.number, "919876543210");
  assert.equal(explicit.message, "Hi.");
  assert.deepEqual(lookups, [[session, "resolve_whatsapp_contact"], [session, "resolve_whatsapp_contact"]]);
});

test("WhatsApp intent reports disconnected companion without invoking a model", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  browserBridge.isConnected = () => false;
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const result = await startTask({
    sessionId: "whatsapp-intent-disconnected",
    instruction: "Send WhatsApp message anuj hello.",
  });
  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /no browser or Android companion is connected/i);
});
