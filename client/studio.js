(() => {
  "use strict";
  const canvas = document.querySelector(".silk");
  if (!canvas) return;
  const toggle = document.querySelector(".motion");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const hero = !!canvas.closest(".art");
  const ctx = canvas.getContext("2d");
  let visible = false, paused = false, frame = 0, previous = 0, phase = 0;
  try { paused = localStorage.getItem("sia-pause") === "yes"; } catch {}
  function draw() {
    const w = canvas.width, h = canvas.height;
    if (!ctx || !w || !h) return;
    ctx.clearRect(0, 0, w, h);
    const ink = ctx.createLinearGradient(0, 0, w, 0);
    ["#6378f3","#99c9ff","#ddd6ff","#a391fc","#efadc4","#ffcf94"].forEach((c,i) => ink.addColorStop(i/5,c));
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(1,w/1050);
    ctx.globalCompositeOperation = "lighter";
    const lines = hero ? 62 : 34;
    for (let i=0; i<lines; i++) {
      const v = i/(lines-1);
      ctx.globalAlpha = .25 + .42*Math.pow(Math.cos(v*Math.PI), 4);
      ctx.beginPath();
      for (let k=0; k<=100; k++) {
        const u=k/100;
        const angle = u*6.7 + .38*Math.sin(phase) + v*2.8;
        const fold = Math.sin(angle)*.22 + .095*Math.cos(10*u - phase*.7 - v*2);
        const y = .5 + fold + .15*(v-.5) + .055*Math.sin(phase*1.3+u*4);
        ctx.lineTo(w*u,h*y);
      }
      ctx.stroke();
    }
  }
  function tick(now) {
    if (now-previous >= 40) {
      phase += Math.min(now-previous,65)*.00054;
      previous = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  function update() {
    cancelAnimationFrame(frame);
    const stop = paused || reduced.matches;
    document.documentElement.classList.toggle("still",stop);
    toggle.hidden = reduced.matches;
    toggle.title = stop ? "Play motion" : "Pause motion";
    toggle.setAttribute("aria-label",toggle.title);
    toggle.querySelector("path").setAttribute("d",stop ? "M6 4L15 10L6 16Z" : "M7 5V15M13 5V15");
    if (visible && !document.hidden && !stop && ctx) frame = requestAnimationFrame(tick);
  }
  toggle.onclick = () => {
    paused = !paused;
    try { localStorage.setItem("sia-pause", paused ? "yes" : "no"); } catch {}
    update();
  };
  document.addEventListener("visibilitychange",update);
  reduced.addEventListener("change",update);
  new IntersectionObserver(([entry]) => {visible = entry.isIntersecting; update();}).observe(canvas);
  new ResizeObserver(([entry]) => {
    const scale = Math.min(2,devicePixelRatio,1500/Math.max(1,entry.contentRect.width));
    canvas.width = Math.round(entry.contentRect.width*scale);
    canvas.height = Math.round(entry.contentRect.height*scale);
    draw();
  }).observe(canvas);
  update();

  const grid = document.querySelector(".starters");
  if (!grid) return;
  const owner = document.body.classList.contains("owner-view");
  const options = owner ? [
    ["Prepare a meeting","Agenda and next steps","meeting_brief"],
    ["Review a document","Key points and gaps","document_review"],
    ["Analyze data","CSV and Excel reports","spreadsheet_review"],
  ] : [
    ["Make a plan","Break a goal into steps","Create a realistic plan with milestones and a first step for this goal: "],
    ["Learn a topic","Get a simple explanation","Explain this topic with an everyday example, then give me a short quiz: "],
    ["Improve writing","Polish a draft","Make this draft clear and concise while keeping my tone: "],
    ["Compare options","Weigh the tradeoffs","Compare these options in a table and explain when each makes sense: "],
    ["Brainstorm","Explore new directions","Suggest five distinct approaches to this challenge and the risks of each: "],
    ["Review code","Find issues and fixes","Review this code for correctness and performance. Include tests for the most important issues: "],
  ];
  const icons = ["M5 21V4Q9 1 13 4T21 4V14Q17 17 13 14T5 14","M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20","M4 20L5 15L17 3L21 7L9 19ZM14 6L18 10"];
  if (owner) icons[2]="M4 3V21H21M9 16V12M14 16V6M19 16V9";
  options.forEach(([title,description,value],index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[index%3]+'"/></svg><span>'+title+'<small>'+description+'</small></span>';
    button.onclick = () => {
      if (owner) {
        const open = document.getElementById("workflows-btn");
        const select = document.getElementById("workflow-select");
        if (open.disabled) return;
        if (select.value !== value) {
          select.value = value;
          select.dispatchEvent(new Event("change"));
        }
        open.click();
        return;
      }
      const input = document.getElementById("message");
      if (input.disabled) return;
      const panel = document.getElementById("ideas-panel");
      const draft = value + input.value;
      if (draft.length > input.maxLength) {
        panel.close();
        input.setCustomValidity("Shorten your draft to add this prompt.");
        input.reportValidity();
        input.setCustomValidity("");
        return;
      }
      panel.close();
      input.value = draft;
      input.dispatchEvent(new Event("input"));
      input.focus();
    };
    if (index < 3) grid.append(button);
    if (!owner) {
      const item = button.cloneNode(true);
      item.onclick = button.onclick;
      document.querySelector(".prompt-list").append(item);
    }
  });
})();
