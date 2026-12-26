// Preloaded in the isolated media history test only. Block every real external request.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
global.fetch = async url => {
  const target = new URL(url);
  if (target.hostname !== "image.pollinations.ai") throw new Error("External fetch disabled in the media test");
  const failed = target.pathname.includes("INVALID");
  return new Response(failed ? "Invalid file" : png, { headers: { "Content-Type": "image/png" } });
};
