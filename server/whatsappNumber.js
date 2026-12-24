"use strict";

function normalizePhoneText(value) {
  return String(value || "").normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\u2066-\u2069\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
}

function isPhoneLike(value) {
  const raw = normalizePhoneText(value);
  return /^[+\d\s().-]+$/.test(raw) && /\d/.test(raw);
}

// Only infer an Indian country code for unqualified mobile numbers.
// The optional "number" field already contains the resolved international digits.
function toWaMeNumber(value, { resolved = false } = {}) {
  const raw = normalizePhoneText(value);
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (!raw.startsWith("+")) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (!resolved) {
      if (/^0?[6-9]\d{9}$/.test(digits)) digits = "91" + digits.slice(-10);
      else if (digits.length < 11) return null;
    }
  }
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

module.exports = { normalizePhoneText, isPhoneLike, toWaMeNumber };
