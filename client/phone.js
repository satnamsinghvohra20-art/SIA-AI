"use strict";
(() => {
  const tools = {
    whatsapp:["WhatsApp","Draft a message","Open WhatsApp"],
    web:["Search the web","Google search","Search Google"],
    maps:["Directions","Google Maps","Open Maps"],
    youtube:["YouTube","Search videos","Open YouTube"],
    dial:["Phone","Open the dialer","Open dialer"],
    sms:["Text message","Prepare an SMS","Open Messages"],
    mail:["Email","Write a draft","Open email"],
    music:["Music","Search Spotify","Search Spotify"],
    timer:["Timer","Minutes","Open timer"],
    alarm:["Alarm","Local time","Open alarm"],
    volume:["Media volume","0 to 100 percent","Set volume"],
    torch:["Flashlight","On or off","Apply"],
    camera:["Camera","Take a photo","Open camera"],
    calendar:["Calendar","New event","Review event"],
    wifi:["Wi-Fi","Network settings","Open settings"],
    bluetooth:["Bluetooth","Connection settings","Open settings"],
    battery:["Battery","Level and charging","Check battery"],
    calculator:["Calculator","Open calculator","Open calculator"],
    chat:["Sia AI","Chat and voice","Open Sia"],
  };
  const mobileOnly = new Set(Object.keys(tools).slice(8));
  const number = value => {
    const digits = value.trim().replace(/[ ().-]/g,"");
    if (/^[6-9]\d{9}$/.test(digits)) return "+91"+digits;
    if (/^\+?[1-9]\d{10,14}$/.test(digits)) return "+"+digits.replace(/^\+/,"");
    return "";
  };
  function parse(raw) {
    if (typeof raw !== "string" || raw.length>1600) return null;
    const s = raw.trim().replace(/^(?:hey\s+)?sia[, ]+|^please\s+/i,"").trim();
    let m;
    if ((m=s.match(/^(?:send\s+)?(?:a\s+)?(whats\s?app|sms|text)(?:\s+message)?\s+(?:to\s+)?(.+?)\s*(?:[:,]|\s+(?:saying|that says|message)\s+)\s*(.+)$/is)))
      return [m[1].toLowerCase().startsWith("whats")?"whatsapp":"sms",m[3],m[2]];
    if ((m=s.match(/^(?:send\s+)?(whats\s?app|sms|text)(?:\s+message)?\s+(?:to\s+)?(\+?[\d -]{10,})\s+(.+)$/is)))
      return [m[1].toLowerCase().startsWith("whats")?"whatsapp":"sms",m[3],m[2]];
    if ((m=s.match(/^(?:send\s+)?(?:a\s+)?whats\s?app(?:\s+message)?(?:\s+to\s+(.+))?$/i))) return ["whatsapp","",m[1]||""];
    if ((m=s.match(/^send (?:a )?message to (.+?) on whatsapp(?: saying|[:,])?\s*(.*)$/i))) return ["whatsapp",m[2],m[1]];
    if ((m=s.match(/^send (?:a )?message to (.+?) (?:saying|that says) (.+?) (?:on|via) whatsapp$/i))) return ["whatsapp",m[2],m[1]];
    if ((m=s.match(/^(?:call|dial)\s+(.+)$/i))) return ["dial","",m[1]];
    if ((m=s.match(/^(?:search|play|find)(?: on)? (youtube|spotify)(?: for)? (.+)$/i))) return [m[1].toLowerCase()==="youtube"?"youtube":"music",m[2]];
    if ((m=s.match(/^(?:google|search(?: (?:on )?(?:the )?(?:internet|web|google))?(?: for)?)\s+(.+)$/i))) return ["web",m[1]];
    if ((m=s.match(/^(?:navigate to|directions to|take me to|maps?)\s+(.+)$/i))) return ["maps",m[1]];
    if ((m=s.match(/^(?:play|find|search) (.+) on (youtube|spotify)$/i))) return [m[2].toLowerCase()==="youtube"?"youtube":"music",m[1]];
    if ((m=s.match(/^(?:set (?:a )?)?(?:timer (?:for )?)?(\d+)\s*(?:minutes?|mins?)(?: timer)?$/i))) return ["timer",m[1]];
    if ((m=s.match(/^(?:set (?:an? )?)?alarm (?:for |at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i))) {
      let h=Number(m[1]); if (m[3] && (h<1 || h>12)) return ["alarm",""];
      if (m[3]) h=h%12+(m[3].toLowerCase()==="pm"?12:0);
      return ["alarm",String(h).padStart(2,"0")+":"+(m[2]||"00")];
    }
    if ((m=s.match(/^(?:set )?(?:media )?volume (?:to )?(\d+)(?:%| percent)?$/i))) return ["volume",m[1]];
    if ((m=s.match(/^(?:turn |switch )?(?:(on|off) (?:the )?)?(?:flashlight|torch)(?: (on|off))?$/i))) return ["torch",m[1]||m[2]||"on"];
    if ((m=s.match(/^(?:open |check |show )?(?:my )?(whatsapp|camera|calendar|wi-?fi|bluetooth|battery|calculator|youtube|spotify|maps)(?: settings| level)?$/i)))
      return [m[1].toLowerCase().replace("-","").replace("spotify","music"),""];
    return null;
  }
  function link(kind,text,recipient) {
    const encode = encodeURIComponent;
    const phone = number(recipient);
    if (["dial","sms","whatsapp"].includes(kind) && recipient && !phone)
      throw Error("Enter the full phone number with country code, or a 10-digit Indian mobile.");
    if (kind==="dial" && !phone) throw Error("Enter a phone number.");
    if (kind==="mail" && !/^[^\s@?&#:]+@[^\s@?&#:]+\.[^\s@?&#:]+$/.test(recipient)) throw Error("Enter a valid email address.");
    if (!text && ["web","mail","sms"].includes(kind)) throw Error("Enter text first.");
    switch(kind) {
      case "whatsapp": if (!text && !phone) return "https://web.whatsapp.com/"; return "https://wa.me/"+phone.slice(1)+(text?"?text="+encode(text):"");
      case "web": return "https://www.google.com/search?q="+encode(text);
      case "maps": return text?"https://www.google.com/maps/dir/?api=1&destination="+encode(text):"https://www.google.com/maps";
      case "youtube": return text?"https://www.youtube.com/results?search_query="+encode(text):"https://www.youtube.com/";
      case "music": return "https://open.spotify.com/search/"+encode(text);
      case "dial": return "tel:"+phone;
      case "sms": return "sms:"+phone+"?body="+encode(text);
      case "mail": return "mailto:"+encode(recipient).replace("%40","@")+"?body="+encode(text);
      default: throw Error("This action needs the Android app.");
    }
  }
  if (typeof module!=="undefined") { module.exports={parse,number,link}; return; }
  const native = window.SiaPhone;
  const root = document.createElement(native?"main":"dialog");
  root.id="phone-panel";
  root.setAttribute("aria-label","Phone assistant");
  root.innerHTML=`
    <div class="ph-bar"><strong>✦ &nbsp; Sia <span> / Assistant</span></strong><button type="button" data-dismiss>Close</button></div>
    <section data-home>
      <h2>How can I <em>help?</em></h2>
      <p>Try “Search for train times” or “WhatsApp to Ravi saying I’m on my way”. Review each action before it opens.</p>
      <form data-command><input aria-label="Phone command" placeholder="Type a command…" maxlength="1600" required><button type="submit">Review</button></form>
      <button class="ph-speak" type="button">◉ &nbsp; Speak a command</button>
      <div class="ph-grid"></div>
    </section>
    <form data-review hidden>
      <h2></h2>
      <label data-recipient>Recipient<input autocomplete="off" maxlength="160"></label>
      <label data-content><span></span><textarea rows="3" maxlength="1600"></textarea></label>
      <p data-summary></p>
      <div class="ph-actions"><button type="button" data-back>Back</button><button type="submit"></button></div>
    </form>
    <p data-feedback role="status"></p>`;
  document.body.append(root);
  const $ = selector=>root.querySelector(selector);
  const review=$("[data-review]"), home=$("[data-home]"), field=$("textarea"), to=$("[data-recipient] input");
  const command=$("[data-command] input"), feedback=$("[data-feedback]"), speak=$(".ph-speak");
  let active, mic;
  function stop(){
    if(mic){const old=mic;mic=null;old.abort();}
    speak.textContent="◉   Speak a command";
  }
  function reset(){
    stop(); active=null; feedback.textContent=""; review.hidden=true; home.hidden=false;
    to.value=field.value="";root.scrollTop=0;
  }
  function open(args) {
    reset();
    if(!native && !root.open) root.showModal();
    if(!args) return;
    const [kind,text="",person=""]=args;
    if(!native && mobileOnly.has(kind)){
      feedback.textContent="Use the Sia Assistant Android app for "+tools[kind][0]+".";
      feedback.scrollIntoView({block:"nearest"});return;
    }
    active=kind;home.hidden=true;review.hidden=false;
    review.querySelector("h2").textContent=tools[kind][0];
    review.querySelector("[type=submit]").textContent=tools[kind][2];
    $("[data-recipient]").hidden=!["whatsapp","sms","dial","mail"].includes(kind);
    to.type=kind==="mail"?"email":"tel";
    to.placeholder=kind==="mail"?"name@example.com":kind==="dial"?"Enter full phone number":"+91 … or leave blank to choose";
    to.value=kind==="mail"?person:number(person)||(/\d/.test(person)?person:"");
    const prompts={whatsapp:"Message",web:"Search for",maps:"Destination",youtube:"Video or channel",sms:"Message",mail:"Message",music:"Song or artist",timer:"Minutes (1–1440)",alarm:"Time (24-hour HH:MM)",volume:"Volume (0–100)",torch:"Type on or off",calendar:"Event title"};
    $("[data-content]").hidden=!prompts[kind];field.value=text;
    $("[data-content] span").textContent=prompts[kind]||"";
    const update=()=>{
      let target=number(to.value);
      const who=target?"Number: "+target+". ":person?"Choose "+person+" yourself in the next app. ":"";
      $("[data-summary]").textContent=kind==="whatsapp"||kind==="sms"?who+"Check the recipient and tap Send in the messaging app.":kind==="dial"?who+"Confirm the call in the dialer.":kind==="mail"?"Review and send in your email app.":tools[kind][1];
    };
    to.oninput=update;update();
  }
  for(const [key,[title,description]] of Object.entries(tools)){
    if(!native && mobileOnly.has(key)) continue;
    const button=document.createElement("button");button.type="button";
    button.innerHTML="<b>"+title+"</b><small>"+description+"</small>";
    button.onclick=()=>open([key]);$(".ph-grid").append(button);
  }
  function interpret(text) {
    command.value=text;
    const action=parse(text);
    stop();
    if(action) open(action);
    else {feedback.textContent="Choose an action below or try “Search for "+text.slice(0,42)+"”.";command.focus();}
  }
  $("[data-command]").onsubmit=e=>{e.preventDefault();interpret(command.value);};
  $("[data-back]").onclick=reset;
  $("[data-dismiss]").onclick=()=>native?native.exit():root.close();
  root.addEventListener("close",()=>{reset();command.value="";});
  review.onsubmit=e=>{
    e.preventDefault();
    const text=field.value.trim(),recipient=to.value.trim();
    try{
      if(!mobileOnly.has(active)) {
        const uri=link(active,text,recipient);
        if(!native){
          if(active==="whatsapp" && !text && !recipient && /Android|iPhone/i.test(navigator.userAgent)){
            location.href="whatsapp://send";
          } else window.open(uri,"_blank","noopener,noreferrer");
          return;
        }
      }
      native.perform(active,text,number(recipient)||recipient);
    }catch(error){feedback.textContent=error.message;}
  };
  speak.onclick=()=>{
    feedback.textContent="";
    if(native) return native.listen();
    if(mic) return stop();
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Recognition){feedback.textContent="Use your keyboard microphone or type a command.";command.focus();return;}
    try{
      const current=mic=new Recognition();
      current.lang="en-IN";current.continuous=false;
      current.onresult=e=>{if(current===mic)interpret(e.results[0][0].transcript);};
      current.onend=()=>{if(current===mic)stop();};
      current.onerror=()=>{if(current===mic){stop();feedback.textContent="Couldn’t hear you. Check microphone access or type instead.";}};
      current.start();speak.textContent="Listening… Tap to stop";
    }catch{stop();feedback.textContent="Use keyboard dictation instead.";}
  };
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
  if(native) {
    window.phoneSpeech=interpret;
    window.phoneFeedback=message=>{feedback.textContent=message;feedback.scrollIntoView({block:"nearest"});};
    window.phoneBack=()=>active?reset():native.exit();
  } else {
    document.getElementById("phone-launch").onclick=()=>open();
    window.reviewPhoneCommand=text=>{
      const args=parse(text);
      if(!args) return false;
      const panel=document.getElementById("voice-panel");
      if(panel?.open) panel.close();
      open(args);
      return true;
    };
  }
})();
