const assert = require("node:assert/strict");
const WebSocket = require("ws");
const fs = require("node:fs");
const path = require("node:path");

// Use the shipping page script and a local DOM storefront. Only navigation,
// the extension message channel and the model are simulated. A successful
// response requires an actual button click and an independent cart read.
async function loadTestShop(page) {
  const companion = fs.readFileSync(path.join(__dirname, "../browser-companion/edge/page-actions.js"), "utf8");
  await page.evaluate(`(() => {
    const frame = window.document.createElement("iframe");
    frame.style.cssText = "position:fixed;left:0;top:0;width:620px;height:420px;pointer-events:none;z-index:-1";
    window.document.body.appendChild(frame);
    const { document, Element, innerWidth, innerHeight } = frame.contentWindow;
    const getComputedStyle = frame.contentWindow.getComputedStyle.bind(frame.contentWindow);
    const location = { href: "https://search.example/" };
    let listener;
    const globalThis = { browser: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } } };
    ${companion}
    document.body.innerHTML = '<article>Shop Example: Nova headphones INR 2,499 MRP INR 3,999 free delivery</article>' +
      '<article>Shop Example: Nova headphones Save INR 1,500 free delivery</article>' +
      '<article>Retail Example: Nova headphones INR 2,999 free delivery</article>';
    window.testShop = {
      clicks: 0,
      open() {
        location.href = "https://shop.example/nova";
        document.body.innerHTML = '<h1 style="margin-top:100px">Nova headphones</h1>' +
          '<strong class="price">Selling price INR 2,499</strong><span class="price">MRP INR 3,999</span>' +
          '<span class="price">Bank offer INR 2,099</span><p id="delivery">Delivery: Free</p>' +
          '<button style="position:absolute;left:10px;top:30px;width:105px;height:42px">Add to Cart</button>';
        document.querySelector("button").onclick = () => {
          this.clicks++;
          location.href = "https://shop.example/cart";
          document.body.innerHTML = '<h1>Shopping Cart</h1>' +
            '<div class="cart-item"><a href="/nova">Nova headphones</a><span class="price">INR 2,499</span>' +
            '<span>Quantity: 1</span></div><button>Checkout</button>';
          document.querySelector("button").onclick = () => { this.checkout = true; };
        };
      },
      send(action, params) {
        return new Promise(resolve => listener({ type: "SIA_PAGE_ACTION", action, params }, {}, resolve));
      },
      close() { frame.remove(); delete window.testShop; }
    };
    return true;
  })()`);
}

module.exports = async function smokeWorkflows(page, wait, base) {
  const values = {
    customer_followup: { recipient: "98765 43210", message: 'Hello, ask "Meera".\nThanks!' },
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
  await loadTestShop(page);
  let sent = 0, cart = 0;
  let failure;
  const handleCommand = async command => {
    if (!command.id) return;
    let result;
    if (command.type === "resolve_whatsapp_contact") {
      assert.ok(command.params.candidates.includes("Example"));
      result = { contact: "Example", matches: ["Example"], ambiguous: false, available: true };
    } else if (command.type === "send_whatsapp" && command.params.to === "Example") {
      assert.equal(command.params.message, "Hello from chat.");
      sent++; result = { sent: true, verified: true, reusedTab: true };
    } else if (command.type === "send_whatsapp") {
      assert.equal(command.params.to, "+919876543210");
      assert.equal(command.params.number, "919876543210");
      assert.equal(command.params.message, values.customer_followup.message);
      sent++; result = { sent: true, verified: true, reusedTab: true };
    } else if (command.type === "SIA_OPEN_URL") {
      if (command.params.url === "https://shop.example/nova") await page.evaluate("window.testShop.open(); true");
      result = { openedUrl: command.params.url, reusedTab: true };
    } else if (["add_to_cart", "ui_read_screen"].includes(command.params?.action)) {
      const { action, params } = command.params;
      result = await page.evaluate(`window.testShop.send(${JSON.stringify(action)},${JSON.stringify(params)})`);
      assert.equal(result.ok, true, result.error);
      cart = await page.evaluate("window.testShop.clicks");
      if (cart && action === "ui_read_screen") {
        assert.ok(result.visibleElements.some(row => row.role === "Cart item" && /Nova headphones.*Quantity: 1/i.test(row.name)),
          "SIA Companion did not capture the cart item and quantity together");
        assert.equal(await page.evaluate("Boolean(window.testShop.checkout)"), false);
      }
    } else { socket.send(JSON.stringify({id:command.id,ok:false,error:"Unexpected fixture command"})); return; }
    socket.send(JSON.stringify({ id: command.id, ok: true, result }));
  };
  socket.on("message", raw => {
    const command = JSON.parse(String(raw));
    handleCommand(command).catch(error => {
      failure = error;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: command.id, ok: false, error: error.message }));
    });
  });
  try {
    await page.evaluate(`autoVoiceEnabled = false; true`);
    for (const [id, fields] of Object.entries(values)) {
      // Hold the chat-list refresh until the follow-up form has a draft.
      // A slow refresh used to close the newly opened form and erase it.
      if (id === "customer_followup") {
        await page.evaluate(`(() => {
          const original = window.fetch;
          const hold = new Promise(resolve => { window.releaseList = resolve; });
          window.fetch = async (url, options) => {
            const response = await original(url, options);
            if (url === "/api/conversations" && (!options?.method || options.method === "GET")) {
              window.fetch = original;
              window.listHeld = true;
              await hold;
            }
            return response;
          };
          return true;
        })()`);
      }
      const previousChat = await page.evaluate("activeConversationId");
      await page.evaluate(`document.getElementById("new-chat-btn").click(); true`);
      await wait(page, `activeConversationId && activeConversationId !== ${JSON.stringify(previousChat)} && !historyLoading && !sendBtn.disabled && !document.querySelector("#chat-window .msg")`, "an empty workflow chat");
      // Council must retain document attachments. Actions must bypass Council.
      await page.evaluate(`(() => {
        isConsensusModeActive = ${id === "document_review" || id === "customer_followup"};
        const dialog = document.getElementById("workflow-dialog");
        window.__workflowSmokeTrace = [];
        const showModal = dialog.showModal.bind(dialog);
        dialog.showModal = (...args) => {
          window.__workflowSmokeTrace.push("showModal called");
          try { return showModal(...args); }
          catch (error) { window.__workflowSmokeTrace.push(error.name + ": " + error.message); throw error; }
        };
        document.getElementById("workflows-btn").click();
        return true;
      })()`);
      try {
        await wait(page, 'document.getElementById("workflow-dialog").open', "the workflow form");
      } catch (error) {
        const state = await page.evaluate(`(() => ({ ready: document.readyState,
          button: document.getElementById("workflows-btn")?.outerHTML,
          buttonDisabled: document.getElementById("workflows-btn")?.disabled,
          dialog: document.getElementById("workflow-dialog")?.outerHTML.slice(0, 500),
          dialogOpen: document.getElementById("workflow-dialog")?.open,
          trace: window.__workflowSmokeTrace,
          activeTag: document.activeElement?.tagName, activeId: document.activeElement?.id }))()`);
        throw new Error(error.message + " " + JSON.stringify(state));
      }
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
      if (id === "customer_followup") {
        await wait(page, "window.listHeld === true", "the delayed chat list");
        await page.evaluate("window.releaseList(); true");
        await wait(page, `!document.getElementById("new-chat-btn").disabled &&
          document.getElementById("workflow-dialog").open &&
          document.querySelector("#workflow-fields [name=message]").value === ${JSON.stringify(fields.message)}`,
          "the preserved follow-up draft");
        assert.equal(await page.evaluate('document.getElementById("workflow-run").textContent'), "Send WhatsApp");
        await page.evaluate(`(() => {
          const recipient = document.querySelector("#workflow-fields [name=recipient]");
          recipient.value = ${JSON.stringify(values.customer_followup.recipient)};
          recipient.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`);
        try {
          await wait(page, 'document.querySelector("#workflow-fields small")?.textContent.includes("+919876543210")', "the normalized WhatsApp recipient");
        } catch (error) {
          const state = await page.evaluate(`(() => ({ workflow: workflowSelect.value,
            dialogOpen: workflowDialog.open, recipient: document.querySelector("#workflow-fields [name=recipient]")?.value,
            preview: document.querySelector("#workflow-fields small")?.textContent }))()`);
          throw new Error(error.message + " " + JSON.stringify(state));
        }
        const preview = await page.evaluate('document.querySelector("#workflow-fields small").textContent');
        assert.match(preview, /\+919876543210/);
      }
      await page.evaluate('document.getElementById("workflow-run").click(); true');
      try {
        await wait(page, `!document.getElementById("workflow-dialog").open && !sendBtn.disabled && document.querySelector("#chat-window .assistant")`, "the workflow response");
      } catch (error) {
        throw new Error(id + ": " + error.message + " " + JSON.stringify(await page.evaluate(`({
          open: document.getElementById("workflow-dialog").open,
          error: document.getElementById("workflow-error").textContent,
          busy: sendBtn.disabled, chat: chatWindow.innerText
        })`)));
      }
      if (id === "customer_followup") {
        assert.equal(sent, 1);
        assert.equal(await page.evaluate('Boolean(document.querySelector(".chat-approval-card"))'), false);
      } else if (id === "shopping_compare") {
        assert.equal(cart, 0);
        await wait(page, `document.querySelector(".chat-approval-approve") && !document.querySelector(".chat-approval-approve").disabled`, "the action approval");
        if (id === "shopping_compare") {
          const prompt = await page.evaluate('document.querySelector(".chat-approval-card p").innerText');
          assert.match(prompt, /INR 2,499 at Shop Example including free delivery/);
          assert.doesNotMatch(prompt, /1,500|2,099|3,999/);
          assert.match(prompt, /Nova headphones/);
          assert.doesNotMatch(prompt, /"x":|_cartReview/);
        }
        await page.evaluate(`document.querySelector(".chat-approval-approve").click(); true`);
        await wait(page, `!document.querySelector(".chat-approval-card") && !sendBtn.disabled`, "the confirmed workflow result");
        assert.equal(cart, 1);
      } else {
        assert.equal(await page.evaluate(`Boolean(document.querySelector(".download-response-btn"))`), true);
      }
      const history = await page.evaluate(`fetch("/api/history?conversationId="+activeConversationId).then(r=>r.json())`);
      assert.equal(history.inProgress, false);
      assert.equal(history.messages.length, 2);
      if (id !== "shopping_compare") {
        const clocks = await page.evaluate(`[...document.querySelectorAll("#chat-window .msg time.message-time")]
          .map(el => ({ at: el.dateTime, text: el.textContent, title: el.title, separate: !el.closest(".bubble") }))`);
        assert.deepEqual(clocks.map(clock => clock.at), history.messages.map(m => m.at));
        assert.ok(clocks.every(clock => clock.text && clock.title && clock.separate));
      }
      assert.match(history.messages.at(-1).content,
        id === "customer_followup" ? /Confirmed.*sent/i : id === "shopping_compare" ? /cart/i
          : id === "spreadsheet_review" ? /INR 325/ : /SOURCE_/);
      console.log("Workflow UI passed:", id);
      if (id === "customer_followup") {
        // The chat mic and keyboard can submit without a button as submitter.
        // This runs against the in-process companion fixture, never WhatsApp.
        await page.evaluate('input.value = "Send WhatsApp message Example Hello from chat."; composer.requestSubmit(); true');
        await wait(page, '!sendBtn.disabled && document.querySelectorAll("#chat-window .assistant").length >= 2', "a direct chat response");
        assert.equal(sent, 2);
        assert.equal(await page.evaluate('Boolean(document.querySelector(".chat-approval-card"))'), false);
        const chatHistory = await page.evaluate('fetch("/api/history?conversationId="+activeConversationId).then(r=>r.json())');
        assert.equal(chatHistory.pendingApprovals.length, 0);
        assert.match(chatHistory.messages.at(-1).content, /Confirmed.*Example.*sent/i);
      }
    }
    // Closing an upload and changing chat must discard its sources.
    await page.evaluate(`document.getElementById("workflows-btn").click(); document.getElementById("workflow-close").click(); true`);
    assert.equal(await page.evaluate(`document.getElementById("workflow-dialog").open`), false);
  } finally {
    socket.terminate();
    await page.evaluate("window.testShop.close(); true");
    if (failure) throw failure;
  }
};
