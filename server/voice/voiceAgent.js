require("dotenv").config();
const { startListening } = require("./voiceCapture");
const { transcribe } = require("./stt");
const { speak } = require("./speak");
const deviceAgent = require("../deviceControl/agentLoop");
const { resolveWhatsAppMessageRequest } = require("../whatsappIntent");
const { prepareWhatsAppSubmission } = require("../whatsappSubmission");
const { route } = require("../router");
const { classify } = require("../classifier");
const { instantAnswer } = require("../instantAnswers");
const brain = require("../memory/brainStore");
const memoryPersistence = require("../memoryPersistence");
const { logStructuredEvent } = require("../structuredLogger");

/**
 * VOICE AGENT (standalone process)
 * ---------------------------------
 * Run this alongside (or instead of) the web server for hands-free control:
 *
 *   node server/voice/voiceAgent.js
 *
 * Voice tasks and replies are stored in the configured voice session. The
 * local microphone starts only when this file is run as the main program;
 * importing the command handler for tests never opens a recording device.
 */

const VOICE_SESSION_ID = process.env.VOICE_SESSION_ID || "voice-loop";

function cleanWakePrefix(raw) {
  if (!raw) return "";
  return raw
    .replace(/^(?:(?:hey|hi|ok)\s+)?(?:sia|jarvis)(?=$|[,\s:.!?])[,\s:.!?]*/i, "")
    .trim();
}

function createVoiceCommandHandler({
  transcribeAudio = transcribe,
  speakText = speak,
  deviceAgentImpl = deviceAgent,
  routeImpl = route,
  classifyText = classify,
  brainStore = brain,
  flushMemory = memoryPersistence.flush,
  logEvent = logStructuredEvent,
  sessionId = VOICE_SESSION_ID,
} = {}) {
  const safeSpeak = async (text) => {
    if (!text) return;
    try {
      await speakText(text);
    } catch (error) {
      logEvent("voice.output", {
        action: "speak",
        status: "failed",
        code: error?.code || "VOICE_OUTPUT_FAILED",
      });
    }
  };

  const saveTurn = async (userText, assistantText) => {
    try {
      await brainStore.appendMessage(sessionId, "user", userText);
      await brainStore.appendMessage(sessionId, "assistant", assistantText);
      await flushMemory();
    } catch (error) {
      logEvent("memory.persistence", {
        action: "voice_save",
        status: "failed",
        code: error?.code || "MEMORY_SAVE_FAILED",
      });
    }
  };

  return async function handleCommand(wavFile) {
    let rawText = "";
    try {
      rawText = await transcribeAudio(wavFile);
      if (!rawText) {
        logEvent("voice.command", { action: "transcription", status: "empty" });
        return;
      }

      const cleanedText = cleanWakePrefix(rawText);
      if (!cleanedText) return;
      // Never write the microphone transcript or user command into server logs.
      logEvent("voice.command", { action: "transcription", status: "received" });

      const request = await resolveWhatsAppMessageRequest(cleanedText, sessionId);
      const submission = request.recognized ? prepareWhatsAppSubmission(sessionId, {}, cleanedText, request) : null;
      if (submission?.duplicate) {
        await saveTurn(rawText, submission.duplicate.error);
        await safeSpeak(submission.duplicate.error);
        return;
      }
      const direct = !submission && instantAnswer(cleanedText, {
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        history: () => brainStore.readHistory?.(sessionId, { limit: 2 })?.messages,
      });
      if (direct) {
        await saveTurn(rawText, direct.answer);
        await safeSpeak(direct.answer);
        return;
      }
      const classification = submission ? { category: "device_control" } : await classifyText(cleanedText);
      if (classification.category === "device_control") {
        // Step callbacks aren't awaited by the device loop. Speaking from
        // them can overlap the final reply or leak into the next recording.
        const snapshot = await deviceAgentImpl.startTask({
          sessionId,
          instruction: cleanedText,
          ...submission,
        });

        const reply = snapshot.finalAnswer || (snapshot.status === "awaiting_confirmation"
          ? "This task is waiting for your approval. Review and approve it in the SIA chat before I continue."
          : snapshot.status === "done"
            ? "The device task completed."
            : "I couldn't confirm that the device task completed. Check the SIA task result before retrying.");
        await saveTurn(rawText, reply);
        await safeSpeak(reply);
        return;
      }

      const persistedHistory = brainStore.getContextForModel(sessionId, cleanedText);
      const result = await routeImpl({ message: cleanedText, history: persistedHistory, classification });
      const answer = String(result?.answer || "I couldn't get a response for that request.");
      await saveTurn(rawText, answer);
      await safeSpeak(answer);
    } catch (error) {
      logEvent("voice.command", {
        action: "execution",
        status: "failed",
        code: error?.code || "VOICE_TASK_FAILED",
      });
      if (rawText) {
        const failureReply = "I couldn't complete that request because a SIA service failed. Check the SIA status and task details before retrying.";
        await saveTurn(rawText, failureReply);
        await safeSpeak(failureReply);
      }
    }
  };
}

async function startVoiceAgent({
  initializeMemory = memoryPersistence.initialize,
  listen = startListening,
  logEvent = logStructuredEvent,
} = {}) {
  try {
    await initializeMemory();
  } catch (error) {
    logEvent("memory.persistence", {
      action: "voice_startup",
      status: "failed",
      code: error?.code || "MEMORY_STARTUP_FAILED",
    });
  }

  logEvent("voice.agent", { action: "startup", status: "online" });
  return listen({
    onUtterance: () => {
      logEvent("voice.agent", { action: "capture", status: "utterance_detected" });
    },
    onCommand: createVoiceCommandHandler(),
    onError: (error) => logEvent("voice.agent", {
      action: "listen",
      status: "failed",
      code: error?.code || "VOICE_LISTEN_FAILED",
    }),
  });
}

if (require.main === module) {
  startVoiceAgent();
}

module.exports = { cleanWakePrefix, createVoiceCommandHandler, startVoiceAgent };
