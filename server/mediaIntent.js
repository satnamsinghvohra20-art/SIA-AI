const CREATE_VERBS = /\b(create|generate|make|draw|design|paint|illustrate|produce|render|animate)\b/i;
const EDIT_VERBS = /\b(edit|modify|retouch|redesign|change|transform|replace|remove|add to)\b/i;
const VIDEO_WORDS = /\b(video|clip|animation|movie|footage|reel)\b/i;
const IMAGE_WORDS = /\b(image|picture|photo|photograph|artwork|illustration|drawing|logo|poster|wallpaper|thumbnail)\b/i;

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

module.exports = { detectMediaIntent };
