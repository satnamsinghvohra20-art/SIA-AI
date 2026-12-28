(() => {
  function downloadTextFile(fileName, contents, mimeType, environment = {}) {
    const doc = environment.document || document;
    const urlApi = environment.urlApi || URL;
    const BlobType = environment.BlobType || Blob;
    const setTimeoutFn = environment.setTimeoutFn || setTimeout;
    const safeName = String(fileName || "sia-download.txt").replace(/[^a-z0-9._-]/gi, "_").slice(0, 80) || "sia-download.txt";
    const blob = new BlobType([String(contents)], { type: mimeType });
    const url = urlApi.createObjectURL(blob);
    let link;
    try {
      link = doc.createElement("a");
      link.href = url;
      link.download = safeName;
      link.hidden = true;
      doc.body.appendChild(link);
      link.click();
      return { fileName: safeName, blob };
    } finally {
      if (link) link.remove();
      setTimeoutFn(() => urlApi.revokeObjectURL(url), 1000);
    }
  }

  const api = { downloadTextFile };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") Object.assign(window, api);
})();
