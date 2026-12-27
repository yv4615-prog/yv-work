"use strict";
// Songs-gate wording check (ext 3): feed the LIVE /trial/check bodies
// saved by sim-trial-removed-live.py through the LOCAL chaiim-boot
// trial-gate client (the code that runs in the songs entry gate) and
// verify the caller is blocked with the right message in both cases:
//   control: plain exhausted trial  -> generic trial-end message.
//   removed: removed subscriber     -> "המנוי הוסר" expired message.
// chaiim-boot itself is NOT deployed from here (needs a push), so
// this proves the contract between the live server response and the
// client code that will consume it.
const fs = require("fs");
const { createTrialGateClient } = require("/home/hatch/workspace/chaim-yemot-phone/src/trial-gate");

const PHONE = "0500000001";
const ENV = { TRIAL_GATE_URL: "http://152.70.5.57:10000/trial/check", TRIAL_GATE_SECRET: "sim" };

const bodies = JSON.parse(fs.readFileSync("/tmp/sim-trial-removed-bodies.json", "utf8"));

function must(cond, label) {
  console.log(`${cond ? "PASS " : "FAIL "}${label}`);
  if (!cond) process.exitCode = 1;
}

(async () => {
  for (const [name, body] of Object.entries(bodies)) {
    const gate = createTrialGateClient({
      env: ENV,
      fetch: async () => ({ ok: true, status: 200, json: async () => body })
    });
    const res = await gate.gate(PHONE, "3", {});
    const blocked = typeof res === "string" && res.startsWith("read=t-");
    const keys = typeof res === "string" && /1\.2\.0,,Ok,end$/.test(res);
    must(blocked, `${name}: songs gate blocks the caller`);
    must(keys, `${name}: blocked keypad has keys 1/2/0`);
    must(res.includes("הניסיון החינם שלך הסתיים"), `${name}: trial-end message heard`);
    if (name === "control") {
      must(!res.includes("המנוי הוסר"), "control: generic message, no 'removed' wording");
    }
    if (name === "removed") {
      must(res.includes("המנוי הוסר"), "removed: hears 'המנוי הוסר'");
      must(/לחדש את המנוי/.test(res), "removed: hears how to renew");
    }
  }
  console.log(process.exitCode ? "SONGS-CHECK FAIL" : "SONGS-CHECK PASS");
})();
