import test from "node:test";
import assert from "node:assert/strict";
import { normalize, merchantKey, merchantEquals } from "../scripts/lib/gmo-debit-merchants.mjs";

test("normalizes full-width characters and whitespace", () => {
  assert.equal(normalize(" ＳＥＶＥＮ－ＥＬＥＶＥＮ "), "seveneleven");
});

test("known English-language merchant maps to Japanese bank statement", () => {
  assert.equal(merchantEquals("MYBASKET OYAMAEKIKITAGUCH", "まいばすけっと オオヤマ"), true);
  assert.equal(merchantEquals("SEVEN-ELEVEN", "セブンイレブン"), true);
});

test("merchant mismatch remains unmatched", () => {
  assert.equal(merchantEquals("JR EAST", "ニューデイズ・キオスク モリオカシテンカ"), false);
  assert.equal(merchantEquals("SEVEN-ELEVEN", "ファミリーマート"), false);
});

test("short names do not match by substring alone", () => {
  assert.equal(merchantEquals("A", "A"), false);
});

test("merchantKey is stable for repeated input", () => {
  assert.equal(merchantKey("MYBASKET"), merchantKey("mybasket"));
});
