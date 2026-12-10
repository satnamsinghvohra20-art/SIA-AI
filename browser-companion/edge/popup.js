const api = globalThis.browser || globalThis.chrome;
api.runtime.sendMessage({ type: "SIA_STATUS" }).then((result) => {
  const status = document.getElementById("status");
  const session = document.getElementById("session");
  const copy = document.getElementById("copy");
  if (result && result.connected) {
    status.textContent = "Connected to SIA.";
    session.innerHTML = "Session ID for the Android companion:<br><code></code>";
    session.querySelector("code").textContent = result.sessionId;
    copy.hidden = false;
    copy.onclick = async () => {
      await navigator.clipboard.writeText(result.sessionId);
      copy.textContent = "Copied";
    };
  } else {
    status.textContent = "Not connected yet. Open SIA in this browser, sign in, then reload the page.";
  }
});

