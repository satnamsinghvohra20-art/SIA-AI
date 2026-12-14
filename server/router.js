const { classify } = require("./classifier");
const { MODEL_REGISTRY, getModelForCategory } = require("./modelRegistry");
const { callOpenRouter, isFreeTierAccount, refreshAccountTier } = require("./openrouterClient");
const { runSuperBlend } = require("./consensusEngine");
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
async function route({ message, history = [], forceCategory = null, forceModel = null, requestId = null }) {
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
    const classification = await classify(message);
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

  const res = await callOpenRouter({
    model: targetModel,
    messages,
    strictModel: Boolean(forceModel),
    returnMetadata: true,
  });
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
      modelLabel: res.modelLabel || modelLabel,
      latencyMs: res.latencyMs,
      why,
    },
  };
}

module.exports = { route, getModelForCategory };
