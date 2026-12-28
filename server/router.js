const { classify } = require("./classifier");
const { MODEL_REGISTRY, getModelForCategory } = require("./modelRegistry");
const { callOpenRouter, isFreeTierAccount, refreshAccountTier } = require("./openrouterClient");
const { runSuperBlend } = require("./consensusEngine");
const desktopBridge = require("./deviceControl/desktopBridge");
const siaIdentity = require("./siaIdentity");
const { getModelByIdSync, matchBestModelFrom300 } = require("./modelsCatalog");
const { logModelCompletion } = require("./modelTelemetry");

/**
 * ROUTER
 * ------
 * The main orchestration function:
 *   1. Check account tier before selecting an eligible provider route
 *   2. Handle Super-Blend Multi-Model Fusion when requested
 *   3. Classify the task and select from the available model catalog
 *   4. Call with Sia's identity system prompt & return answer + routing metadata
 */
async function route({
  message,
  history = [],
  forceCategory = null,
  forceModel = null,
  requestId = null,
  sessionId = null,
  ownerId = null,
  classification: classificationOverride = null,
}) {
  await refreshAccountTier();
  const freeTier = isFreeTierAccount();

  if (!forceModel && forceCategory === "super_blend") {
    const blend = await runSuperBlend({ message, history, requestId });
    return {
      answer: blend.masterAnswer,
      routing: {
        category: "super_blend",
        classifiedBy: "multi_model_fusion",
        model: blend.synthesisModel,
        modelLabel: `⚡ Super-Blend Fusion (${blend.consensusCount} Models · ${blend.totalLatencyMs}ms)`,
        why: `Combined ${blend.consensusCount} successful configured model responses; independently verify important claims.`,
      },
      perspectives: blend.perspectives,
    };
  }

  let targetModel = null;
  let modelLabel = null;
  let categoryName = "general";
  let classifiedBy = "available_model_catalog";
  let why = "Auto-selected a model using task fit, available capabilities, account tier, and recent provider health; availability can still vary.";

  if (forceModel) {
    targetModel = forceModel;
    const catEntry = getModelByIdSync(forceModel);
    modelLabel = catEntry ? catEntry.name : forceModel;
    categoryName = catEntry?.category || "custom";
    classifiedBy = "user_override";
    why = `Manually selected model: ${modelLabel}`;
  } else if (forceCategory && MODEL_REGISTRY[forceCategory]) {
    const entry = getModelForCategory(forceCategory, { freeTier });
    targetModel = entry.model;
    modelLabel = entry.label;
    categoryName = forceCategory;
    classifiedBy = "category_override";
    why = entry.why;
  } else {
    const classification = classificationOverride || await classify(message);
    if (classification.category === "device_control") {
      const entry = getModelForCategory("device_control", { freeTier });
      targetModel = entry.model;
      modelLabel = entry.label;
      categoryName = "device_control";
      classifiedBy = classification.method;
      why = entry.why;
    } else {
      const bestMatch = matchBestModelFrom300(message, { freeTierOnly: freeTier });
      targetModel = bestMatch.model;
      modelLabel = bestMatch.modelLabel;
      categoryName = bestMatch.category;
      classifiedBy = "available_model_catalog";
      why = bestMatch.why;
    }
  }

  const messages = [
    { role: "system", content: siaIdentity.systemPrompt() },
    ...history,
    { role: "user", content: message },
  ];

  let res;
  let usedPairedPcFallback = false;
  try {
    res = await callOpenRouter({
      model: targetModel,
      messages,
      strictModel: Boolean(forceModel),
      returnMetadata: true,
    });
  } catch (providerError) {
    const textOnly = messages.every((item) => item?.content === null || typeof item?.content === "string");
    if (forceModel || !sessionId || !textOnly || !desktopBridge.isConnected(sessionId, ownerId)) {
      throw providerError;
    }

    try {
      const local = await desktopBridge.sendCommand(sessionId, "local_model_infer", {
        messages,
        max_tokens: 1200,
        temperature: 0.2,
      }, ownerId);
      const content = typeof local?.content === "string" ? local.content.trim() : "";
      if (!content) throw new Error("The paired PC returned an empty local-model response.");
      res = {
        ...local,
        content,
        model: typeof local.model === "string" && local.model.startsWith("ollama/")
          ? local.model
          : "ollama/local",
        latencyMs: Number.isFinite(local.latencyMs) ? local.latencyMs : 0,
      };
      usedPairedPcFallback = true;
    } catch {
      // Preserve the sanitized provider error. Do not expose local paths or
      // raw Ollama error details to the browser.
      throw providerError;
    }
  }
  logModelCompletion({
    requestId,
    category: categoryName,
    model: res.model || targetModel,
    durationMs: res.latencyMs,
    usage: res.usage,
  });

  return {
    answer: res.content,
    routing: {
      category: categoryName,
      classifiedBy,
      model: res.model || targetModel,
      modelLabel: usedPairedPcFallback
        ? `Local Ollama · ${String(res.model).replace(/^ollama\//, "")}`
        : res.modelLabel || modelLabel,
      latencyMs: res.latencyMs,
      why: usedPairedPcFallback
        ? "The cloud model was unavailable, so SIA answered with Ollama running on the paired PC."
        : why,
    },
  };
}

module.exports = { route, getModelForCategory };
