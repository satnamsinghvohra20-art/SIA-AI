const API_ORIGIN = "https://api.dev.runwayml.com/v1";
const RUNWAY_VERSION = "2024-11-06";
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_DATA_URI_LENGTH = 5 * 1024 * 1024;
const MAX_FREE_IMAGE_BYTES = 8 * 1024 * 1024;
const POLLINATIONS_ORIGIN = "https://image.pollinations.ai/prompt/";
const FREE_CACHE_BYTES = 32 * 1024 * 1024;
const TASK_TTL_MS = 48 * 60 * 60 * 1000;

class MediaProviderError extends Error {
  constructor(message, status = 502, code = "MEDIA_PROVIDER_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validateDataUri(dataUri, kind) {
  if (typeof dataUri !== "string" || dataUri.length > MAX_DATA_URI_LENGTH) {
    throw new MediaProviderError(`${kind === "image" ? "Image" : "Video"} must be under 3.3 MB.`, 400, "MEDIA_FILE_TOO_LARGE");
  }
  const allowed = kind === "image"
    ? /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i
    : /^data:video\/(?:mp4|webm|quicktime);base64,[a-z0-9+/]+={0,2}$/i;
  if (!allowed.test(dataUri)) {
    throw new MediaProviderError(`Choose a valid ${kind === "image" ? "PNG, JPEG, or WebP image" : "MP4, WebM, or MOV video"}.`, 400, "MEDIA_FILE_INVALID");
  }
  return dataUri;
}

function buildRequest({ kind, action, prompt, ratio, duration, imageDataUrl, videoDataUrl }) {
  const cleanPrompt = typeof prompt === "string" ? prompt.trim() : "";
  if (!cleanPrompt || cleanPrompt.length > 1000) {
    throw new MediaProviderError("Enter a prompt between 1 and 1,000 characters.", 400, "MEDIA_PROMPT_INVALID");
  }
  if (!['image', 'video'].includes(kind) || !['generate', 'edit'].includes(action)) {
    throw new MediaProviderError("Choose image or video generation or editing.", 400, "MEDIA_REQUEST_INVALID");
  }

  if (kind === "image") {
    const validRatios = ["1920:1088", "1024:1024", "1088:1920"];
    if (!validRatios.includes(ratio)) throw new MediaProviderError("Choose a supported image shape.", 400, "MEDIA_RATIO_INVALID");
    if (action === "generate" && !imageDataUrl) {
      return { endpoint: "/text_to_image", body: { model: "gpt_image_2_6_sunburst", promptText: cleanPrompt, ratio } };
    }
    const uri = validateDataUri(imageDataUrl, "image");
    return {
      endpoint: "/text_to_image",
      body: { model: "gen4_image", promptText: `@Source ${cleanPrompt}`, ratio, referenceImages: [{ uri, tag: "Source" }] },
    };
  }

  const validRatios = ["1280:720", "720:1280", "960:960"];
  if (action === "generate" && !validRatios.includes(ratio)) throw new MediaProviderError("Choose a supported video shape.", 400, "MEDIA_RATIO_INVALID");
  if (action === "generate" && ![5, 10].includes(Number(duration))) throw new MediaProviderError("Choose a 5 or 10 second clip.", 400, "MEDIA_DURATION_INVALID");
  if (action === "edit") {
    const uri = validateDataUri(videoDataUrl, "video");
    return {
      endpoint: "/video_to_video",
      body: { model: "seedance2_5", videoUri: uri, promptText: cleanPrompt, mode: "edit", duration: "auto" },
    };
  }
  if (imageDataUrl) {
    const uri = validateDataUri(imageDataUrl, "image");
    return {
      endpoint: "/image_to_video",
      body: { model: "seedance2_5", promptImage: uri, promptText: cleanPrompt, ratio, duration: Number(duration) },
    };
  }
  return {
    endpoint: "/text_to_video",
    body: { model: "seedance2_5", promptText: cleanPrompt, ratio, duration: Number(duration) },
  };
}

// Reject error documents, active content and common truncated responses before
// claiming success. The browser still has to decode the actual image.
async function readFreeImage(response) {
  const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const invalid = new MediaProviderError("The free image service returned an unexpected response. Try again later.", 502, "FREE_IMAGE_INVALID_RESPONSE");
  const tooLarge = new MediaProviderError("The free image service returned an image with an unsupported size.", 502, "FREE_IMAGE_SIZE_INVALID");
  const oversized = Number(response.headers.get("content-length")) > MAX_FREE_IMAGE_BYTES;
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType) || !response.body || oversized) {
    await response.body?.cancel().catch(() => {});
    throw oversized ? tooLarge : invalid;
  }
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > MAX_FREE_IMAGE_BYTES) throw tooLarge;
      chunks.push(chunk);
    }
  } catch (error) {
    throw error === tooLarge ? tooLarge : invalid;
  }
  const buffer = Buffer.concat(chunks, length);
  let matches;
  if (contentType === "image/jpeg") {
    matches = length > 16 && buffer.toString("hex", 0, 3) === "ffd8ff" && buffer.toString("hex", length - 2) === "ffd9";
  } else if (contentType === "image/png") {
    matches = length >= 45 && buffer.toString("hex", 0, 8) === "89504e470d0a1a0a"
      && buffer.toString("latin1", 12, 16) === "IHDR" && buffer.toString("hex", length - 12) === "0000000049454e44ae426082";
  } else {
    matches = length >= 20 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.readUInt32LE(4) === length - 8
      && /^WEBPVP8[ LX]$/.test(buffer.toString("latin1", 8, 16));
  }
  if (!matches) throw invalid;
  return { buffer, contentType };
}

function createMediaProvider({
  apiKey = process.env.RUNWAYML_API_SECRET,
  providerMode = process.env.SIA_MEDIA_PROVIDER || "free",
  fetchImpl = fetch,
} = {}) {
  const freeMode = providerMode !== "runway";
  const tasks = new Map();
  let cachedBytes = 0;
  function discard(id) {
    const task = tasks.get(id);
    if (!task) return;
    clearTimeout(task.expiryTimer);
    cachedBytes -= task.outputBuffer?.length || 0;
    tasks.delete(id);
  }

  function remember(id, task) {
    discard(id);
    const size = task.outputBuffer?.length || 0;
    // Free images are temporary. Evict the oldest results before exceeding the memory budget.
    if (cachedBytes + size > FREE_CACHE_BYTES) {
      for (const [key, previous] of tasks) {
        if (previous.outputBuffer) discard(key);
        if (cachedBytes + size <= FREE_CACHE_BYTES) break;
      }
    }
    cachedBytes += size;
    task.expiresAt = Date.now() + TASK_TTL_MS;
    task.expiryTimer = setTimeout(() => discard(id), TASK_TTL_MS);
    task.expiryTimer.unref();
    tasks.set(id, task);
  }

  function lookup(id) {
    const task = tasks.get(id);
    if (task?.expiresAt <= Date.now()) {
      discard(id);
      return undefined;
    }
    return task;
  }

  let freeImageNextAllowedAt = 0;

  async function submitFreeImage(input, ownerId) {
    if (input.kind !== "image" || input.action !== "generate" || input.imageDataUrl) {
      throw new MediaProviderError(
        "Free mode supports new text-to-image generation only. Video generation and uploaded-media editing are disabled; this installation does not include a local media generator.",
        501,
        "FREE_MEDIA_UNSUPPORTED",
      );
    }
    const { body } = buildRequest(input);
    const waitMs = freeImageNextAllowedAt - Date.now();
    if (waitMs > 0) {
      const waitSeconds = Math.ceil(waitMs / 1000);
      throw new MediaProviderError(`The free image service is rate-limiting requests. Wait ${waitSeconds} seconds and try again.`, 503, "FREE_IMAGE_RATE_LIMITED");
    }
    const width = input.ratio === "1024:1024" ? 768 : input.ratio === "1088:1920" ? 436 : 768;
    const height = input.ratio === "1024:1024" ? 768 : input.ratio === "1088:1920" ? 768 : 436;
    const url = new URL(encodeURIComponent(body.promptText), POLLINATIONS_ORIGIN);
    url.searchParams.set("width", String(width));
    url.searchParams.set("height", String(height));
    url.searchParams.set("seed", String(Math.floor(Math.random() * 2_147_483_647)));
    url.searchParams.set("safe", "true");

    let response;
    try {
      // Keep the request machine-readable so the free endpoint returns its
      // JSON rate-limit errors instead of an image-shaped promotional card.
      response = await fetchImpl(url, { signal: AbortSignal.timeout(90_000), headers: { Accept: "*/*" } });
    } catch {
      throw new MediaProviderError("The free image service could not be reached. Try again later.", 502, "FREE_IMAGE_UNAVAILABLE");
    }
    if (!response.ok) {
      let retryAfter = response.headers.get("retry-after");
      if ([402, 429, 503].includes(response.status)) {
        try {
          const body = await response.json();
          const match = String(body?.error?.message || body?.message || "").match(/retry after\s+(\d+)\s*s(?:ec(?:ond)?s?)?/i);
          if (match) retryAfter = match[1];
        } catch { /* Keep the provider response private and use a generic retry hint. */ }
      }
      if ([402, 429, 503].includes(response.status)) {
        const seconds = Number.parseInt(retryAfter, 10);
        if (Number.isFinite(seconds) && seconds > 0) {
          freeImageNextAllowedAt = Math.max(freeImageNextAllowedAt, Date.now() + Math.min(seconds, 3600) * 1000);
          retryAfter = String(Math.min(seconds, 3600));
        }
        const message = response.status === 503 && !retryAfter
          ? "The free image service is temporarily unavailable. Try again later."
          : `The free image service is at its request limit. Wait${retryAfter ? ` ${retryAfter} seconds` : " a while"} and try again.`;
        throw new MediaProviderError(message, 503, "FREE_IMAGE_RATE_LIMITED");
      }
      throw new MediaProviderError("The free image service rejected this prompt. Try a different prompt or try again later.", 502, "FREE_IMAGE_REJECTED");
    }
    const { contentType, buffer } = await readFreeImage(response);
    const id = require("crypto").randomUUID();
    remember(id, {
      ownerId,
      kind: "image",
      createdAt: Date.now(),
      outputUrl: null,
      outputBuffer: buffer,
      outputContentType: contentType,
      free: true,
    });
    return { id, estimatedCost: { credits: 0 }, ready: true, free: true };
  }

  async function request(path, options = {}) {
    if (!apiKey) throw new MediaProviderError("Image and video generation needs a Runway API key configured by the SIA owner.", 503, "MEDIA_PROVIDER_NOT_CONFIGURED");
    let response;
    try {
      response = await fetchImpl(`${API_ORIGIN}${path}`, {
        ...options,
        signal: options.signal || AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "X-Runway-Version": RUNWAY_VERSION,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...options.headers,
        },
      });
    } catch {
      throw new MediaProviderError("Could not connect to the media provider. Please try again.");
    }
    if (!response.ok) {
      let providerCode = "";
      try {
        const body = await response.json();
        providerCode = String(body?.error?.code || body?.code || "");
      } catch { /* Keep provider details and secrets out of user-facing errors. */ }
      const message = response.status === 401 || response.status === 403
        ? "The configured media provider key is invalid or does not have access to this model."
        : response.status === 429
          ? "The media provider is busy or the account has reached its limit. Try again later."
          : "The media provider rejected this request. Check the prompt, model access, and account credits.";
      throw new MediaProviderError(message, 502, providerCode || "MEDIA_PROVIDER_REJECTED");
    }
    return response;
  }

  return {
    configured: freeMode || Boolean(apiKey),
    providerName: freeMode ? "Pollinations free" : "Runway",
    freeMode,
    buildRequest,
    attachImageToChat(id, ownerId, scope) {
      const task = lookup(id);
      if (scope && task?.free && task.ownerId === ownerId && !task.chatScope) task.chatScope = scope;
    },
    forgetChat(ownerId, scope) {
      if (!scope) return;
      for (const [id, task] of tasks) {
        if (task.ownerId === ownerId && task.chatScope === scope) discard(id);
      }
    },
    async submit(input, ownerId) {
      if (freeMode) return submitFreeImage(input, ownerId);
      const { endpoint, body } = buildRequest(input);
      const response = await request(endpoint, { method: "POST", body: JSON.stringify(body) });
      const result = await response.json();
      if (!result?.id || !TASK_ID_PATTERN.test(result.id)) throw new MediaProviderError("The media provider returned an invalid task ID.");
      remember(result.id, {
        ownerId,
        kind: input.kind,
        createdAt: Date.now(),
        outputUrl: null,
      });
      return { id: result.id, estimatedCost: result.estimatedCost || null };
    },
    async status(id, ownerId) {
      if (!TASK_ID_PATTERN.test(id)) throw new MediaProviderError("Media task not found.", 404, "MEDIA_TASK_NOT_FOUND");
      const task = lookup(id);
      if (!task || task.ownerId !== ownerId) {
        throw new MediaProviderError("Media task not found for this SIA session.", 404, "MEDIA_TASK_NOT_FOUND");
      }
      if (task.free) {
        return { id, status: "SUCCEEDED", progress: 100, ready: true, failed: false, error: null, kind: task.kind };
      }
      const response = await request(`/tasks/${id}`);
      const result = await response.json();
      if (result.status === "SUCCEEDED" && Array.isArray(result.output) && typeof result.output[0] === "string") {
        const output = new URL(result.output[0]);
        if (output.protocol !== "https:" || !output.hostname.endsWith(".cloudfront.net")) {
          throw new MediaProviderError("The provider returned an unsupported media download URL.");
        }
        task.outputUrl = output.href;
      }
      const status = String(result.status || "PENDING").toUpperCase();
      return {
        id,
        status,
        progress: Number.isFinite(result.progress) ? result.progress : null,
        ready: status === "SUCCEEDED" && Boolean(task.outputUrl),
        failed: ["FAILED", "CANCELED"].includes(status),
        error: ["FAILED", "CANCELED"].includes(status) ? "This media job did not complete. Try a shorter or clearer prompt." : null,
        kind: task.kind,
      };
    },
    async download(id, ownerId) {
      const task = lookup(id);
      if (!task || task.ownerId !== ownerId || !(task.free ? task.outputBuffer : task.outputUrl)) {
        throw new MediaProviderError("The media file is not ready to download.", 404, "MEDIA_OUTPUT_NOT_READY");
      }
      if (task.free) return new Response(task.outputBuffer, { headers: { "Content-Type": task.outputContentType } });
      return requestOutput(task.outputUrl, fetchImpl);
    },
  };
}

async function requestOutput(url, fetchImpl) {
  let response;
  try { response = await fetchImpl(url, { signal: AbortSignal.timeout(60000) }); }
  catch { throw new MediaProviderError("Could not retrieve the generated media file."); }
  if (!response.ok || !response.body) throw new MediaProviderError("Could not retrieve the generated media file.");
  return response;
}

module.exports = { createMediaProvider, buildRequest, validateDataUri, MediaProviderError, MAX_DATA_URI_LENGTH };
