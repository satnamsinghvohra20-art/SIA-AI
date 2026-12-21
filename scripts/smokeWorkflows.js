const assert = require("node:assert/strict");
const WebSocket = require("ws");

module.exports = async function smokeWorkflows(page, wait, base) {
  const values = {
    customer_followup: { recipient: "Anuj", message: 'Hi Anuj, ask "Meera".\nThanks!' },
    meeting_brief: { title: "Delivery review", notes: "SOURCE_MEETING: Discuss the delay. Date is not agreed." },
    document_review: { question: "Extract the delivery commitment." },
    spreadsheet_review: { question: "Calculate units times amount in INR." },
    shopping_compare: { product: "Nova headphones", market: "India INR Delhi", stores: "Shop Example, Retail Example" },
  };
  const sources = {
    document_review: { name: "brief.txt", type: "text/plain", content: "SOURCE_DOCUMENT: Meera will send the delivery estimate on Friday." },
    spreadsheet_review: { name: "sales.csv", type: "text/csv", content: "item,units,amount\nWidget,2,125\nGadget,1,75" },
  };
  const pair = await page.evaluate(`fetch("/api/browser-companion/pair", {method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(r=>r.json())`);
  const url = new URL("/ws/browser", base.replace("http:", "ws:"));
  url.searchParams.set("sessionId", pair.sessionId); url.searchParams.set("pairToken", pair.pairToken);
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  let sent = 0, cart = 0, product = false;
  socket.on("message", raw => {
    const command = JSON.parse(String(raw));
    if (!command.id) return;
    let result;
    if (command.type === "send_whatsapp") {
      assert.equal(command.params.to, values.customer_followup.recipient);
      assert.equal(command.params.message, values.customer_followup.message);
      sent++; result = { sent: true, verified: true, reusedTab: true };
    } else if (command.type === "SIA_OPEN_URL") {
      product = command.params.url === "https://shop.example/nova";
      result = { openedUrl: command.params.url, reusedTab: true };
    } else if (command.params?.action === "add_to_cart") {
      cart++; result = { clicked: true };
    } else if (command.params?.action === "ui_read_screen") {
      result = { url: product ? "https://shop.example/nova" : "https://search.example", cartReviewToken: "fixture-review",
        visibleElements: cart ? [{ name: "Cart" }, { name: "Nova headphones Quantity 1" }]
          : product ? [{ name: "Nova headphones INR 2,499 free delivery" }, { name: "Add to Cart", role: "Button", enabled: true, x: 30, y: 50 }]
            : [{ name: "Shop Example: Nova headphones INR 2,499 free delivery" }, { name: "Retail Example: Nova headphones INR 2,999 free delivery" }] };
    } else { socket.send(JSON.stringify({id:command.id,ok:false,error:"Unexpected fixture command"})); return; }
    socket.send(JSON.stringify({ id: command.id, ok: true, result }));
  });
  try {
    await page.evaluate(`autoVoiceEnabled = false; true`);
    for (const [id, fields] of Object.entries(values)) {
      const previousChat = await page.evaluate("activeConversationId");
      await page.evaluate(`document.getElementById("new-chat-btn").click(); true`);
      await wait(page, `activeConversationId && activeConversationId !== ${JSON.stringify(previousChat)} && !historyLoading && !sendBtn.disabled && !document.querySelector("#chat-window .msg")`, "an empty workflow chat");
      // Council must retain document attachments. Actions must bypass Council.
      await page.evaluate(`isConsensusModeActive = ${id === "document_review" || id === "customer_followup"}; document.getElementById("workflows-btn").click(); true`);
      await page.evaluate(`(() => {
        const select = document.getElementById("workflow-select");
        select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event("change"));
        for(const [key,value] of Object.entries(${JSON.stringify(fields)})) document.querySelector("#workflow-fields [name="+key+"]").value=value;
        return true;
      })()`);
      if (id === "document_review") {
        await page.evaluate(`document.getElementById("workflow-form").requestSubmit(); true`);
        assert.match(await page.evaluate(`document.getElementById("workflow-error").textContent`), /Attach a document/);
      }
      if (sources[id]) {
        await page.evaluate(`(() => {
          const source = ${JSON.stringify(sources[id])}, transfer = new DataTransfer();
          transfer.items.add(new File([source.content],source.name,{type:source.type}));
          const field = document.getElementById("workflow-files");
          field.files = transfer.files; field.dispatchEvent(new Event("change"));
          return true;
        })()`);
        await wait(page, `!workflowFileLoad && workflowFiles.length === 1`, "processed workflow sources");
      }
      if (id === "meeting_brief") {
        const desktop = await page.evaluate(`(() => {
          const r=document.getElementById("workflow-dialog").getBoundingClientRect();
          return r.width>0 && r.left>=0 && r.right<=innerWidth;
        })()`);
        assert.equal(desktop, true);
        await page.send("Emulation.setDeviceMetricsOverride", {width:390,height:844,deviceScaleFactor:1,mobile:true});
        assert.equal(await page.evaluate(`document.getElementById("workflow-dialog").getBoundingClientRect().right <= innerWidth`), true);
        await page.send("Emulation.clearDeviceMetricsOverride");
      }
      await page.evaluate(`document.getElementById("workflow-form").requestSubmit(); true`);
      try {
        await wait(page, `!document.getElementById("workflow-dialog").open && !sendBtn.disabled && document.querySelector("#chat-window .assistant")`, "the workflow response");
      } catch (error) {
        throw new Error(id + ": " + error.message + " " + JSON.stringify(await page.evaluate(`({
          open: document.getElementById("workflow-dialog").open,
          error: document.getElementById("workflow-error").textContent,
          busy: sendBtn.disabled, chat: chatWindow.innerText
        })`)));
      }
      if (id === "customer_followup" || id === "shopping_compare") {
        assert.equal(id === "customer_followup" ? sent : cart, 0);
        await wait(page, `document.querySelector(".chat-approval-approve") && !document.querySelector(".chat-approval-approve").disabled`, "the action approval");
        await page.evaluate(`document.querySelector(".chat-approval-approve").click(); true`);
        await wait(page, `!document.querySelector(".chat-approval-card") && !sendBtn.disabled`, "the confirmed workflow result");
        assert.equal(id === "customer_followup" ? sent : cart, 1);
      } else {
        assert.equal(await page.evaluate(`Boolean(document.querySelector(".download-response-btn"))`), true);
      }
      const history = await page.evaluate(`fetch("/api/history?conversationId="+activeConversationId).then(r=>r.json())`);
      assert.equal(history.inProgress, false);
      assert.equal(history.messages.length, 2);
      assert.match(history.messages.at(-1).content,
        id === "customer_followup" ? /Confirmed.*sent/i : id === "shopping_compare" ? /cart/i
          : id === "spreadsheet_review" ? /INR 325/ : /SOURCE_/);
      console.log("Workflow UI passed:", id);
    }
    // Closing an upload and changing chat must discard its sources.
    await page.evaluate(`document.getElementById("workflows-btn").click(); document.getElementById("workflow-close").click(); true`);
    assert.equal(await page.evaluate(`document.getElementById("workflow-dialog").open`), false);
  } finally { socket.terminate(); }
};
