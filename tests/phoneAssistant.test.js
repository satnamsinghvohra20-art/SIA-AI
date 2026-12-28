const {test}=require("node:test");
const assert=require("node:assert/strict");
const {parse,number,link}=require("../client/phone");

test("phone commands preserve WhatsApp drafts and require valid numbers",()=>{
  assert.deepEqual(parse("Hey Sia, send a WhatsApp message to Ravi saying I'll be late"),["whatsapp","I'll be late","Ravi"]);
  assert.deepEqual(parse("WhatsApp 9876543210 Hello there"),["whatsapp","Hello there","9876543210"]);
  assert.equal(number("98765 43210"),"+919876543210");
  assert.equal(number("+1 (202) 555-0199"),"+12025550199");
  assert.equal(number("Ravi 9876543210"),"");
  assert.equal(link("whatsapp","Hi & hello?","9876543210"),"https://wa.me/919876543210?text=Hi%20%26%20hello%3F");
  assert.throws(()=>link("whatsapp","Hello","123"));
  assert.throws(()=>link("dial","","*123#"));
});
test("phone requests are limited to known actions and destinations",()=>{
  assert.deepEqual(parse("search the internet for Kalyan trains"),["web","Kalyan trains"]);
  assert.deepEqual(parse("search youtube for study tips"),["youtube","study tips"]);
  assert.deepEqual(parse("navigate to Kalyan"),["maps","Kalyan"]);
  assert.equal(parse("Tell me how to open WhatsApp"),null);
  assert.equal(parse("Never send WhatsApp to Ravi saying hello"),null);
  assert.equal(parse("open https://example.com"),null);
  assert.equal(link("web","one & two",""),"https://www.google.com/search?q=one%20%26%20two");
  assert.throws(()=>link("unknown","",""));
});
test("Android actions parse into editable settings",()=>{
  for(const [phrase,kind,value] of [
    ["Set alarm for 12:05 am","alarm","00:05"],["alarm at 7 pm","alarm","19:00"],
    ["set a timer for 15 minutes","timer","15"],["turn on the flashlight","torch","on"],
    ["volume 30 percent","volume","30"],["open bluetooth settings","bluetooth",""],
    ["check battery","battery",""],
  ]) assert.deepEqual(parse(phrase),[kind,value]);
});
