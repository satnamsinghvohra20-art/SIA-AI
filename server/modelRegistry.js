/**
 * SIA model routing registry
 * --------------------------
 * Maps every task category to:
 *   - `model`:     configured paid route on OpenRouter
 *   - `freeModel`: configured free route whose ID is checked against OpenRouter's catalog
 *
 * Free-tier routing selects `freeModel` without first attempting the paid route.
 * Catalog listing does not guarantee that a provider will accept an inference request;
 * free providers can still rate-limit or become unavailable.
 *
 * Browse live catalog: https://openrouter.ai/models
 */

const MODEL_REGISTRY = {
  // 1. Heavy coding, system architecture, refactoring & bug fixing
  coding: {
    model: "anthropic/claude-sonnet-5.5",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Software development",
    why: "Routes repository work, architecture, and multi-file coding tasks to the configured coding model.",
  },

  // 2. High-speed, high-accuracy code generation & scripting
  coding_fast: {
    model: "deepseek/deepseek-v4.1-flash",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Short coding and scripting tasks",
    why: "Routes shorter coding, scripting, and algorithm tasks to the configured coding model.",
  },

  // 3. Python, backend, APIs, databases & logic architecture
  coding_python: {
    model: "qwen/qwen3-coder-next",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Python and backend development",
    why: "Routes Python, API, and backend tasks to the configured coding model.",
  },

  // 4. Advanced mathematical reasoning, STEM proofs, hard logic
  reasoning: {
    model: "openai/gpt-6.1-sol",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Math and scientific reasoning",
    why: "Routes mathematical, scientific, and multi-step reasoning tasks to the configured model.",
  },

  // 5. Open deep chain-of-thought step-by-step reasoning
  deep_thinking: {
    model: "anthropic/claude-opus-5.5",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Complex reasoning",
    why: "Routes complex reasoning tasks to the configured model; provider limits may vary.",
  },

  // 6. Fast mathematical & logic reasoning
  fast_reasoning: {
    model: "deepseek/deepseek-v4.1-flash",
    freeModel: "nvidia/nemotron-3.5-lightning:free",
    label: "Reasoning tasks",
    why: "Routes reasoning tasks to the configured fast model; provider limits may vary.",
  },

  // 7. Long-form creative writing, storytelling, essays, marketing copy
  creative: {
    model: "anthropic/claude-fable-5.2",
    freeModel: "google/gemma-4-31b-it:free",
    label: "Creative writing",
    why: "Routes long-form writing and storytelling tasks to the configured model.",
  },

  // 8. High-speed brainstorming, slogans, creative copy & drafting
  creative_fast: {
    model: "anthropic/claude-haiku-5.5",
    freeModel: "google/gemma-4-31b-it:free",
    label: "Short writing tasks",
    why: "Routes short creative writing and brainstorming tasks to the configured model.",
  },

  // 9. Live web research with verified source citations & deep reasoning
  research: {
    model: "perplexity/sonar-pro-search",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Web research",
    why: "Routes research requests to the configured search-capable model; verify important claims.",
  },

  // 10. Instant real-time web search, current news & quick fact lookups
  research_fast: {
    model: "perplexity/sonar",
    freeModel: "nvidia/nemotron-3.5-lightning:free",
    label: "Quick research",
    why: "Routes shorter research and factual lookup requests to the configured model.",
  },

  // 11. Multimodal visual understanding (charts, diagrams, UI, complex images)
  vision: {
    model: "google/gemini-3.8-flash",
    freeModel: "nvidia/nemotron-3.5-super-vl:free",
    label: "Image and visual analysis",
    why: "Routes image and visual-analysis requests to the configured vision model.",
  },

  // 12. Real-time visual OCR, screenshots & instant photo inspection
  vision_fast: {
    model: "google/gemini-3.5-flash-lite",
    freeModel: "nvidia/nemotron-3.5-super-vl:free",
    label: "Image and OCR tasks",
    why: "Routes image, screenshot, and OCR requests to the configured vision model.",
  },

  // 13. Massive 1M-2M token context window (entire codebases, books, huge PDFs)
  long_context: {
    model: "google/gemini-4-carbon",
    freeModel: "nvidia/nemotron-3.5-lightning:free",
    label: "Long documents",
    why: "Routes long-document tasks to the configured model; the live catalog shows its context limit when available.",
  },

  // 14. High-speed general everyday knowledge & conversation
  fast_general: {
    model: "openai/gpt-6-luna",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "General questions",
    why: "Routes everyday questions and conversation to the configured general model.",
  },

  // 15. Lowest latency instant conversational chat
  ultra_fast_chat: {
    model: "openai/gpt-6-luna",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Short conversations",
    why: "Routes short conversational requests to the configured model; response time varies.",
  },

  // 16. Flagship multimodal omni intelligence
  flagship_omni: {
    model: "openai/gpt-6.1-terra",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "General and multimodal requests",
    why: "Routes general and multimodal requests to the configured model when supported.",
  },

  // 17. Fast and efficient everyday drafting & summaries
  gpt_fast: {
    model: "openai/gpt-5.6-luna",
    freeModel: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    label: "Drafting and summaries",
    why: "Routes drafting and summarization requests to the configured model.",
  },

  // 18. Structured JSON, tabular data, CSV parsing & schema validation
  data: {
    model: "openai/gpt-6-luna",
    freeModel: "nvidia/nemotron-3.5-lightning:free",
    label: "Structured data",
    why: "Routes structured data and JSON tasks to the configured model; validate generated output.",
  },

  // 19. Device-control agent loop (tool calling for Edge, Windows & Mobile)
  device_control: {
    model: "openai/gpt-6-luna",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Device control",
    why: "Routes device-control planning to the configured tool-capable model; local tools and approvals are still required.",
  },

  // 20. Open-weights flagship foundation model
  open_source: {
    model: "meta-llama/llama-4-maverick",
    freeModel: "nvidia/nemotron-3.5-lightning:free",
    label: "Open models",
    why: "Routes open-model tasks to the configured model; availability and licensing depend on the provider.",
  },

  // 21. Massive open-weights giant MoE
  open_source_giant: {
    model: "qwen/qwen3.8-2.4t-a95b",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Large open models",
    why: "Routes large-model reasoning tasks to the configured model.",
  },

  // 22. Multilingual translation, cross-language reasoning & global dialect
  multilingual: {
    model: "qwen/qwen3.8-max-0902",
    freeModel: "google/gemma-4-31b-it:free",
    label: "Multilingual tasks",
    why: "Routes multilingual requests to the configured model; language quality can vary.",
  },

  // 23. Cybersecurity, code vulnerability auditing & enterprise logic
  cybersecurity: {
    model: "mistralai/mistral-large-4-0",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Security review",
    why: "Routes security-review requests to the configured model; independently verify findings.",
  },

  // 24. Truth-seeking, witty real-time intelligence
  witty_unfiltered: {
    model: "x-ai/grok-4.7",
    freeModel: "google/gemma-4-31b-it:free",
    label: "Conversational tasks",
    why: "Routes conversational requests to the configured model.",
  },

  // 25. High-speed scientific calculations & analytical intelligence
  math_science: {
    model: "deepseek/deepseek-v4-pro",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Science and calculations",
    why: "Routes science and calculation requests to the configured model; check critical results.",
  },

  // 26. Enterprise strategy, financial reports, contract analysis
  finance_business: {
    model: "cohere/command-a-plus",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Business and finance",
    why: "Routes business and finance requests to the configured model; verify consequential decisions.",
  },

  // 27. Multi-Model Super-Blend (Combines top models & synthesizes best answer)
  super_blend: {
    model: "openai/gpt-6.1-terra",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Multi-model synthesis",
    why: "Runs the configured specialist models in parallel and asks a synthesis model to combine their replies.",
  },

  // 28. Universal default intelligent orchestrator
  default: {
    model: "openai/gpt-6-luna",
    freeModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "General assistant",
    why: "Routes uncategorized requests to the configured general model.",
  },
};

/**
 * Resolves the configured model ID for a category and account tier.
 */
function getModelForCategory(category, { freeTier = false } = {}) {
  const entry = MODEL_REGISTRY[category] || MODEL_REGISTRY.default;
  const resolvedId = freeTier ? (entry.freeModel || entry.model) : entry.model;
  return {
    ...entry,
    label: resolvedId,
    category: MODEL_REGISTRY[category] ? category : "default",
    model: resolvedId,
    paidModel: entry.model,
    freeModel: entry.freeModel,
  };
}

function getModelRegistryAvailability(liveModelIds, checkedAt = null) {
  if (!(liveModelIds instanceof Set)) {
    return { status: "unknown", checkedAt: null, checkedModelCount: 0, missing: [] };
  }
  const required = new Map();
  for (const [category, entry] of Object.entries(MODEL_REGISTRY)) {
    for (const tier of ["model", "freeModel"]) {
      const model = entry[tier];
      if (!model || model === "openrouter/free") continue;
      if (!required.has(model)) required.set(model, []);
      required.get(model).push({ category, tier: tier === "model" ? "paid" : "free" });
    }
  }
  const missing = [...required.entries()]
    .filter(([model]) => !liveModelIds.has(model))
    .flatMap(([model, routes]) => routes.map((route) => ({ ...route, model })));
  return {
    status: missing.length ? "outdated" : "current",
    checkedAt,
    checkedModelCount: required.size,
    missing,
  };
}

module.exports = { MODEL_REGISTRY, getModelForCategory, getModelRegistryAvailability };
