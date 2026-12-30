const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { PC_DICTATION_ACTION, PC_DICTATION_PREPARE } = require("../server/deviceControl/companionProtocol");
const { transcribePcm, warmDictation, prepareDictation, closeDictation } = require("../desktop-companion/windowsDictation");

const siteSearch = process.argv.includes("--site-search");
const phrase = siteSearch ? "Open YouTube then search for classical music" : "What programs are currently running";
const expectedReply = siteSearch ? "classical music" : "Voice test editor";
const expectedAction = siteSearch ? "SIA_OPEN_URL" : "list_running_apps";

async function writeSpeechFixture(destination, words = phrase) {
  if (process.platform !== "win32") throw new Error("This smoke test needs Windows with English speech installed.");
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Speech
    $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
      $speaker.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Male, [System.Speech.Synthesis.VoiceAge]::Adult, 0, [cultureinfo]'en-US')
      $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,16,1)
      $speaker.SetOutputToWaveFile($env:SIA_TEST_WAV, $format)
      $prompt = [System.Speech.Synthesis.PromptBuilder]::new()
      $prompt.AppendBreak([TimeSpan]::FromMilliseconds(850))
      $prompt.AppendText($env:SIA_TEST_PHRASE)
      # Keep the fake microphone from looping the same command during a test.
      $prompt.AppendBreak([TimeSpan]::FromSeconds(40))
      $speaker.Speak($prompt)
    } finally { $speaker.Dispose() }
  `], { env: { ...process.env, SIA_TEST_WAV: destination, SIA_TEST_PHRASE: words }, windowsHide: true, timeout: 60000 });
}

async function checkPcVoice(devtools, waitForPageValue, baseUrl, checkSearchTab) {
  const pairing = await devtools.evaluate(`fetch("/api/desktop-companion/pair", { method: "POST" }).then(r => r.json())`);
  const endpoint = new URL("/ws/desktop", baseUrl.replace(/^http/, "ws"));
  endpoint.searchParams.set("sessionId", pairing.sessionId);
  endpoint.searchParams.set("pairToken", pairing.pairToken);
  endpoint.searchParams.set("ownerId", pairing.command.split(" ").at(-1));
  const pc = new WebSocket(endpoint, { headers: { "X-SIA-Dictation-Prepare": "1" } });
  const preparationMs = [];
  const actions = [], transcripts = [], uploads = [];
  const processingMs = [], failures = [];
  let browser;
  pc.on("message", async raw => {
    const { id, action, params } = JSON.parse(raw.toString());
    if (!id) return;
    actions.push(action);
    try {
      let result;
      if (action === PC_DICTATION_PREPARE) {
        assert.deepEqual(params, {});
        const start = Date.now();
        result = await prepareDictation();
        preparationMs.push(Date.now() - start);
      } else if (action === PC_DICTATION_ACTION) {
        const start = Date.now();
        try { result = await transcribePcm(params.pcm); }
        finally { processingMs.push(Date.now() - start); }
        transcripts.push(result);
      } else if (!siteSearch && action === "list_running_apps") {
        result = { success: true, scope: "desktop_windows", windows: [{ title: "Voice test editor", name: "editor" }] };
      } else {
        throw new Error("Unexpected desktop action");
      }
      pc.send(JSON.stringify({ id, ok: true, result }));
    } catch (error) {
      failures.push(error.message);
      pc.send(JSON.stringify({ id, ok: false, error: error.message }));
    }
  });
  try {
    await new Promise((resolve, reject) => { pc.once("open", resolve); pc.once("error", reject); });
    if (siteSearch && !checkSearchTab) {
      // Inspect the destination without navigating any real tab. A home
      // page or a search on the default engine is a failed site request.
      const pair = await devtools.evaluate(`fetch("/api/browser-companion/pair", {method:"POST",
        headers:{"Content-Type":"application/json"},body:"{}"}).then(r=>r.json())`);
      const url = new URL("/ws/browser", baseUrl.replace(/^http/, "ws"));
      url.searchParams.set("sessionId", pair.sessionId);
      url.searchParams.set("pairToken", pair.pairToken);
      browser = new WebSocket(url);
      browser.on("message", raw => {
        const {id, type, params} = JSON.parse(raw.toString());
        if (!id) return;
        actions.push(type);
        const ok = type === expectedAction && params?.url === "https://www.youtube.com/results?search_query=classical%20music";
        if (!ok) failures.push("Unexpected browser request: " + type + " " + params?.url);
        browser.send(JSON.stringify({id, ok, result: ok ? {openedUrl: params.url, reusedTab: true} : undefined}));
      });
      await new Promise((resolve, reject) => { browser.once("open", resolve); browser.once("error", reject); });
    }
    // Begin recording right after connection, without waiting for Windows.
    warmDictation();
    devtools.on("Network.requestWillBeSent", ({ request }) => {
      if (request.url.includes("/api/voice/transcribe")) uploads.push(new URL(request.url).pathname);
    });
    await devtools.evaluate(`(() => {
      // The streamed chat can also speak through the browser's speech queue.
      // Disable that separate output before moving to the next microphone.
      if (autoVoiceEnabled) voiceToggleBtn.click();
      const mode = document.getElementById("dictation-source");
      mode.value = "pc";
      mode.dispatchEvent(new Event("change"));
      window.voiceTestReplies = [];
      speakText = (text, button, done) => { window.voiceTestReplies.push(text); done?.(); };
      document.getElementById("live-voice-btn").click();
      return true;
    })()`);
    // Allow startup, capture, and reply, but never accept a second upload.
    const outcome = await waitForPageValue(devtools, `liveAssistantCaption.textContent.includes("Windows was unsure")
      ? "uncertain" : window.voiceTestReplies.length && liveState === "LISTENING" && "complete"`, "a full spoken task and return to listening", 175_000);
    assert.equal(outcome, "complete", "Windows did not return a confident result");
    const replies = await devtools.evaluate(`document.getElementById("live-end-btn").click(); window.voiceTestReplies`);
    assert.equal(replies.length, 1);
    assert.ok(replies[0].includes(expectedReply), replies[0]);
    assert.deepEqual(uploads, ["/api/voice/transcribe/pc"]);
    const turn = [PC_DICTATION_PREPARE, PC_DICTATION_ACTION];
    if (checkSearchTab) await checkSearchTab("Sia Live");
    else turn.push(expectedAction);
    assert.deepEqual(actions, turn);
    const checkTranscript = text => siteSearch
      ? assert.match(text, /^open youtube (?:and|then|and then) search for classical music$/i)
      : assert.equal(text.toLowerCase(), phrase.toLowerCase());
    checkTranscript(transcripts[0].text);
    const conversationId = await devtools.evaluate("activeConversationId");
    const getHistory = () => devtools.evaluate(`fetch("/api/history?conversationId="+encodeURIComponent(${JSON.stringify(conversationId)})).then(r=>r.json()).then(x=>x.messages)`);
    const history = await getHistory();
    checkTranscript(history.at(-2).content);
    assert.equal(history.at(-1).content, replies[0]);

    // Each new stream starts at the beginning of the same synthetic WAV.
    // Require exactly one request per surface and no use of cloud dictation.
    await devtools.evaluate(`document.getElementById("mic-btn").click(); true`);
    // Navigation backgrounds SIA. Observe the actual results tab first,
    // then check the rendered reply when the user returns to SIA.
    if (checkSearchTab) await checkSearchTab("chat");
    await waitForPageValue(devtools, `!activeVoiceCapture && !sendBtn.disabled &&
      [...chatWindow.querySelectorAll(".msg.assistant .bubble")].filter(el =>
        el.innerText.includes(${JSON.stringify(expectedReply)})).length === 2`,
      "chat microphone dispatch");
    if (checkSearchTab) {
      const labels = await devtools.evaluate('[...chatWindow.querySelectorAll(".action-chip-link")].map(link=>link.textContent)');
      assert.ok(labels.length && labels.every(label => /Open youtube\.com/i.test(label)), JSON.stringify(labels));
    }
    await devtools.evaluate(`document.getElementById("device-control-btn").click(); true`);
    await waitForPageValue(devtools, `!deviceOverlay.hidden && !deviceMicBtn.disabled`, "the Device Control mic");
    await devtools.evaluate(`deviceMicBtn.click(); true`);
    if (checkSearchTab) await checkSearchTab("Device Control");
    await waitForPageValue(devtools, `deviceCurrentTask?.status === "done" && document.getElementById("device-log").innerText.includes(${JSON.stringify(expectedReply)})`,
      "device microphone dispatch");
    const turns = await getHistory();
    assert.equal(turns.length, 6);
    for (let i = 0; i < turns.length; i += 2) {
      checkTranscript(turns[i].content);
      assert.ok(turns[i + 1].content.includes(expectedReply));
    }
    const saved = turns.map(m => [m.id, m.at]);
    const visible = () => devtools.evaluate(`[...chatWindow.querySelectorAll(".msg[data-message-id]")]
      .map(el => [el.dataset.messageId, el.querySelector("time")?.dateTime])`);
    assert.deepEqual(await visible(), saved, "All three voice turns should be visible before reload");
    await devtools.evaluate("window.beforeVoiceReload = true; true");
    await devtools.send("Page.reload");
    await waitForPageValue(devtools, `!window.beforeVoiceReload && typeof historyLoadToken !== "undefined"
      && historyLoadToken > 0 && !historyLoading`, "saved voice transcript");
    assert.equal(await devtools.evaluate("activeConversationId"), conversationId);
    assert.deepEqual(await visible(), saved, "Reload must restore the three turns in order with their timestamps");
    assert.deepEqual(await getHistory(), turns);
    console.log("Live, chat and Device Control voice turns matched history before and after reload.");
    assert.deepEqual(uploads, Array(3).fill("/api/voice/transcribe/pc"));
    assert.deepEqual(actions, Array(3).fill(turn).flat());
    assert.deepEqual(failures, []);
    assert.equal(transcripts.length, 3);
    transcripts.forEach(result => checkTranscript(result.text));
    console.log("Windows dictation passed", { transcript: transcripts[0].text, actions, uploads, preparationMs, processingMs });
  } catch (error) {
    const status = await devtools.evaluate(`[liveState,liveAssistantCaption.textContent,liveMicStatus.textContent,
      document.getElementById("device-log").innerText,deviceMicBtn.title,activeVoiceCapture?.recorder?.state,input.placeholder]`);
    if (checkSearchTab) {
      // Only the temporary browser with generated speech and test history.
      const diagnostic = await devtools.evaluate(`(async () => {
        const history = await fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r=>r.json());
        return {busy: history.inProgress, count: history.messages?.length, hidden: document.hidden,
          composerLocked: sendBtn.disabled, bubbles: [...chatWindow.querySelectorAll(".msg .bubble")].map(el=>el.innerText.slice(-220))};
      })()`);
      console.log("Voice search diagnostic", diagnostic, (await devtools.send("Target.getTargets")).targetInfos
        .filter(t => t.type === "page" && t.url.startsWith("https://www.youtube.com/")).map(t => [t.title, t.url.split("&")[0]]));
    }
    throw new Error(error.message + " " + JSON.stringify({ actions, uploads, transcripts, status, processingMs, failures }));
  } finally {
    browser?.terminate();
    pc.close();
    closeDictation();
  }
}

module.exports = { writeSpeechFixture, checkPcVoice };
