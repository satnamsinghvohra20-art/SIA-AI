const CREATE_VERBS = /\b(create|generate|make|draw|design|paint|illustrate|produce|render|animate)\b/i;
const EDIT_VERBS = /\b(edit|modify|retouch|redesign|change|transform|replace|remove|add to)\b/i;
const VIDEO_WORDS = /\b(videos?|clips?|animations?|movies?|footage|reels?)\b/i;
const IMAGE_WORDS = /\b(images?|pics?|pictures?|photos?|photographs?|artwork|illustrations?|drawings?|logos?|icons?|graphics?|avatars?|stickers?|emojis?|posters?|wallpapers?|backgrounds?|banners?|covers?|thumbnails?)\b/i;

function detectMediaIntent(input) {
  const prompt = typeof input === "string" ? input.trim() : "";
  if (!prompt) return null;
  const edit = EDIT_VERBS.test(prompt);
  if ((CREATE_VERBS.test(prompt) || edit) && VIDEO_WORDS.test(prompt)) {
    return { kind: "video", action: edit ? "edit" : "generate", prompt };
  }
  if ((CREATE_VERBS.test(prompt) || edit) && IMAGE_WORDS.test(prompt)) {
    return { kind: "image", action: edit ? "edit" : "generate", prompt };
  }
  return null;
}

function buildMediaIntentAnswer(intent, provider) {
  if (provider?.freeMode) {
    if (intent.kind === "image" && intent.action === "generate") {
      return "I prepared your image prompt in SIA Media Studio. The no-key free mode can generate new images up to 768px, but it may be rate-limited. Press Generate to send the prompt to Pollinations.";
    }
    return "I prepared your request in SIA Media Studio. The no-key free mode supports new images only; video generation and uploaded-media editing are disabled. This SIA installation does not include a local media generator.";
  }

  if (provider?.configured) {
    const name = provider.providerName || "selected media provider";
    return `I prepared your request in SIA Media Studio. ${name} is enabled; review its pricing, then press Generate if you want to start it. It may use provider credits.`;
  }

  return "I prepared your request in SIA Media Studio, but the selected paid media provider is not configured. No-key free mode supports new images only. Configure RUNWAYML_API_SECRET and select SIA_MEDIA_PROVIDER=runway in the server environment only if you choose to use a service that may charge credits.";
}

async function prepareMediaIntent(input, provider, ownerId) {
  const intent = detectMediaIntent(input);
  if (!intent) return null;

  if (provider?.freeMode && intent.kind === "image" && intent.action === "generate") {
    try {
      const task = await provider.submit({
        kind: "image",
        action: "generate",
        prompt: intent.prompt,
        ratio: "1024:1024",
      }, ownerId);
      if (!task?.id || task.ready !== true) {
        return {
          intent: { ...intent, generated: false },
          answer: "I recognized your image request, but the free image service did not confirm a finished image. No result is being shown as complete.",
          generated: false,
        };
      }
      return {
        intent: { ...intent, generated: true, ready: true, taskId: task.id, free: task.free === true },
        answer: "I generated your image with SIA's free image service. It's available temporarily in SIA Media Studio. Download a copy to keep it.",
        generated: true,
      };
    } catch (error) {
      const message = typeof error?.message === "string" && error.message.trim()
        ? error.message.trim()
        : "The free image service could not complete the request. Try again later.";
      return {
        intent: { ...intent, generated: false, error: message },
        answer: `I recognized your image request, but could not generate it: ${message}`,
        generated: false,
        error: message,
      };
    }
  }

  return { intent, answer: buildMediaIntentAnswer(intent, provider), generated: false };
}

module.exports = { detectMediaIntent, buildMediaIntentAnswer, prepareMediaIntent };
