require("dotenv").config();
const { startListening } = require("./voiceCapture");
const { transcribe } = require("./stt");
const { speak } = require("./speak");
const deviceAgent = require("../deviceControl/agentLoop");
const { route } = require("../router");
const { classify } = require("../classifier");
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
    .replace(/^(hey\s+sia|hi\s+sia|ok\s+sia|sia|hey\s+jarvis|jarvis)[,\s:]*/i, "")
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
    await brainStore.appendMessage(sessionId, "user", userText);
    await brainStore.appendMessage(sessionId, "assistant", assistantText);
    try {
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

      const cleanedText = cleanWakePrefix(rawText) || rawText;
      // Never write the microphone transcript or user command into server logs.
      logEvent("voice.command", { action: "transcription", status: "received" });

      const classification = await classifyText(cleanedText);
      if (classification.category === "device_control") {
        await safeSpeak("Right away.");
        const snapshot = await deviceAgentImpl.startTask({
          sessionId,
          instruction: cleanedText,
          onStep: async (entry) => {
            if (entry.type === "action" && entry.result?.ok) {
              const actionName = entry.action.replace(/_/g, " ");
              if (entry.action === "open_url") {
                await safeSpeak("Opening in your browser.");
              } else if (entry.action === "search_web") {
                await safeSpeak("Searching the web.");
              } else {
                await safeSpeak(`${actionName} completed.`);
              }
            } else if (entry.type === "action" && entry.result?.error) {
              await safeSpeak("A step had an issue. Check the SIA task result for details.");
            }
          },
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
        try {
          await saveTurn(rawText, failureReply);
        } catch (saveError) {
          logEvent("voice.history", {
            action: "save",
            status: "failed",
            code: saveError?.code || "VOICE_HISTORY_SAVE_FAILED",
          });
        }
        await safeSpeak(failureReply);
      }
    }
  };
}

async function startVoiceAgent({
  initializeMemory = memoryPersistence.initialize,
  listen = startListening,
} = {}) {
  try {
    await initializeMemory();
  } catch (error) {
    logStructuredEvent("memory.persistence", {
      action: "voice_startup",
      status: "failed",
      code: error?.code || "MEMORY_STARTUP_FAILED",
    });
  }

  logStructuredEvent("voice.agent", { action: "startup", status: "online" });
  return listen({
    onUtterance: () => {
      logStructuredEvent("voice.agent", { action: "capture", status: "utterance_detected" });
    },
    onCommand: createVoiceCommandHandler(),
    onError: (error) => logStructuredEvent("voice.agent", {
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
