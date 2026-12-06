import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkMpwVersionRule, compareMpwVersions, MPW_CHANNEL_KEYS, MPW_CHANNEL_MAX_BYTES, MPW_CHANNEL_MAX_KEYS, verifyMpwChannel } from "../lib/mpw/channel.ts";
import { KEY_A, KEY_B, KEY_C, mpwPointer, signMpwChannel } from "./_mpwChannelFixture.mjs";

/**
 * The update channel is believed only when a key in the app's list signed the exact pointer text (lib/mpw/channel.ts).
 * Everything else - another key, one flipped bit, an unknown key id, a field too many or too few - is refused, and with
 * no key in the list nothing is accepted at all.
 */

const TRUSTED = [KEY_A.trusted];
const reasonOf = (text: string, keys = TRUSTED) => { const result = verifyMpwChannel(text, keys); return result.ok === false ? result.reason : "accepted"; };
const envelopeOf = (text: string): { pointer: string; kid: string; sig: string } => JSON.parse(text);

describe("the signed channel file", () => {
  it("is accepted when a trusted key signed the pointer, and gives the pin of that release", () => {
    const pointer = mpwPointer({ version: "3.4.3", manifestSha256: "1".repeat(64) });
    const result = verifyMpwChannel(signMpwChannel(pointer), TRUSTED);
    assert.ok(result.ok);
    assert.deepEqual(result.channel.pointer, pointer);
    assert.equal(result.channel.kid, "test-a");
    assert.deepEqual(result.channel.pin, { version: "3.4.3", manifestSha256: "1".repeat(64) });
    // The text is what is signed: its field order and spacing do not matter as long as the signature is over it.
    const spaced = JSON.stringify(Object.fromEntries(Object.entries(pointer).reverse()), null, 2);
    assert.equal(reasonOf(signMpwChannel(spaced)), "accepted");
  });

  it("accepts nothing while the key list is empty, which is what the app ships with", () => {
    assert.deepEqual(MPW_CHANNEL_KEYS, []);
    const valid = signMpwChannel(mpwPointer());
    assert.deepEqual(verifyMpwChannel(valid), { ok: false, reason: "no-keys" });
    assert.equal(reasonOf(valid, []), "no-keys");
    assert.equal(reasonOf("not even JSON", []), "no-keys");
  });

  it("refuses a pointer signed by another key, even under a trusted key id", () => {
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_C, { kid: "test-a" })), "signature");
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_B, { kid: "test-a" }), [KEY_A.trusted, KEY_B.trusted]), "signature");
    // A forger without any trusted key: a pointer that is consistent in itself, under its own key id.
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_C)), "unknown-kid");
  });

  it("refuses the pointer after any single bit of it changed", () => {
    const envelope = envelopeOf(signMpwChannel(mpwPointer()));
    const bytes = Buffer.from(envelope.pointer, "utf8");
    let checked = 0;
    for (let index = 0; index < bytes.length; index += 1) {
      for (let bit = 0; bit < 7; bit += 1) {
        const changed = Buffer.from(bytes);
        changed[index]! ^= 1 << bit;
        assert.equal(reasonOf(JSON.stringify({ ...envelope, pointer: changed.toString("latin1") })), "signature", `byte ${index}, bit ${bit}`);
        checked += 1;
      }
    }
    assert.equal(checked, bytes.length * 7);
    // A version bumped by one digit is one such change: a signed 3.4.3 never passes as 3.4.2 or 3.5.3.
    assert.equal(reasonOf(JSON.stringify({ ...envelope, pointer: envelope.pointer.replace('"3.4.3"', '"3.5.3"') })), "signature");
  });

  it("refuses a changed, shortened, padded or re-encoded signature", () => {
    const envelope = envelopeOf(signMpwChannel(mpwPointer()));
    const signature = Buffer.from(envelope.sig, "base64");
    assert.equal(signature.length, 64);
    for (const index of [0, 31, 32, 63]) {
      const changed = Buffer.from(signature);
      changed[index]! ^= 1;
      assert.equal(reasonOf(JSON.stringify({ ...envelope, sig: changed.toString("base64") })), "signature", `byte ${index}`);
    }
    for (const sig of ["", envelope.sig.slice(0, -2), `${envelope.sig}AAAA`, `${envelope.sig}\n`, ` ${envelope.sig}`, envelope.sig.replace(/=+$/, ""),
      signature.toString("base64url"), signature.toString("hex"), signature.subarray(0, 63).toString("base64")]) {
      if (sig === envelope.sig) continue;
      assert.equal(reasonOf(JSON.stringify({ ...envelope, sig })), "signature", JSON.stringify(sig));
    }
  });

  it("refuses a key id that is not in the list, and a list that is not usable", () => {
    const signedByB = signMpwChannel(mpwPointer(), KEY_B);
    assert.equal(reasonOf(signedByB), "unknown-kid");
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_A, { kid: "TEST-A" })), "unknown-kid");
    const valid = signMpwChannel(mpwPointer());
    assert.equal(MPW_CHANNEL_MAX_KEYS, 2);
    assert.equal(reasonOf(valid, [KEY_A.trusted, KEY_B.trusted, KEY_C.trusted]), "keys-invalid", "three keys");
    assert.equal(reasonOf(valid, [KEY_A.trusted, { ...KEY_B.trusted, kid: "test-a" }]), "keys-invalid", "one key id twice");
    assert.equal(reasonOf(valid, [{ kid: "test-a", publicKey: "AAAA" }]), "keys-invalid", "not a 32-byte key");
    assert.equal(reasonOf(valid, [{ kid: "bad kid", publicKey: KEY_A.trusted.publicKey }]), "keys-invalid");
  });

  it("serves two keys while one is being replaced, and stops serving a removed one", () => {
    const both = [KEY_A.trusted, KEY_B.trusted];
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_A), both), "accepted");
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_B), both), "accepted");
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_A), [KEY_B.trusted]), "unknown-kid");
    assert.equal(reasonOf(signMpwChannel(mpwPointer(), KEY_B), [KEY_B.trusted]), "accepted");
  });

  it("refuses a channel file with a missing or an unknown field, or that is not such a file at all", () => {
    const envelope = envelopeOf(signMpwChannel(mpwPointer()));
    for (const missing of ["pointer", "kid", "sig"] as const) {
      const { [missing]: _removed, ...rest } = envelope;
      assert.equal(reasonOf(JSON.stringify(rest)), "envelope", `without ${missing}`);
    }
    assert.equal(reasonOf(JSON.stringify({ ...envelope, extra: 1 })), "envelope");
    assert.equal(reasonOf(JSON.stringify({ ...envelope, pointer: JSON.parse(envelope.pointer) })), "envelope", "the pointer as an object, not its text");
    assert.equal(reasonOf(JSON.stringify({ ...envelope, kid: 1 })), "envelope");
    for (const text of ["", "null", "[]", "\"text\"", "{", JSON.stringify([envelope])]) {
      assert.match(reasonOf(text), /^(not-json|envelope)$/, JSON.stringify(text));
    }
    assert.equal(reasonOf(JSON.stringify({ ...envelope, kid: `test-a${" ".repeat(MPW_CHANNEL_MAX_BYTES)}` })), "too-large");
  });

  it("refuses a correctly signed pointer with a missing or an unknown field", () => {
    for (const field of ["schema", "version", "manifestSha256", "payloadSha256", "distTag", "sourceCommit", "loader"]) {
      assert.equal(reasonOf(signMpwChannel(mpwPointer({ [field]: undefined }))), "pointer", `without ${field}`);
    }
    assert.equal(reasonOf(signMpwChannel(mpwPointer({ notes: "added later" }))), "pointer", "a field this build does not know");
    assert.equal(reasonOf(signMpwChannel(mpwPointer({ schema: "imggen2.mpw-channel/2" }))), "pointer");
    for (const text of ["", "null", "[]", "{", "3"]) assert.equal(reasonOf(signMpwChannel(text)), "pointer", JSON.stringify(text));
  });

  it("refuses a correctly signed pointer whose values are not what a release has", () => {
    // A prerelease, a range or a tag never names one released payload.
    for (const version of ["3.4.3-rc1", "3.4.3-rc.1", "3.4.3+build", "v3.4.3", "3.4", "3.4.3.1", " 3.4.3", "3.x.0", "", 3]) {
      assert.equal(reasonOf(signMpwChannel(mpwPointer({ version, distTag: `mpw-plugin-v${version}` }))), "pointer", JSON.stringify(version));
    }
    const bad: Record<string, unknown[]> = {
      manifestSha256: ["A".repeat(64), "a".repeat(63), "a".repeat(65), 1],
      payloadSha256: ["g".repeat(64), "", null],
      // The tag is part of the address the payload comes from: only this release's own tag.
      distTag: ["mpw-plugin-v3.4.2", "main", "mpw-plugin-v3.4.3/../../other", "../mpw-plugin-v3.4.3", "MPW-PLUGIN-V3.4.3", ""],
      sourceCommit: ["c".repeat(39), "C".repeat(40), "main"],
      loader: ["1", 0, -1, 1.5, null, true],
    };
    for (const [field, values] of Object.entries(bad)) {
      for (const value of values) assert.equal(reasonOf(signMpwChannel(mpwPointer({ [field]: value }))), "pointer", `${field}=${JSON.stringify(value)}`);
    }
    // A loader this build does not read is a well-formed pointer: the version rule, not the schema, keeps it out.
    assert.equal(reasonOf(signMpwChannel(mpwPointer({ loader: 2 }))), "accepted");
  });
});

describe("the version rule", () => {
  const SHA = "a".repeat(64), OTHER = "b".repeat(64);
  const bundled = { version: "3.3.13", manifestSha256: "0".repeat(64) };
  const candidate = (version: string, manifestSha256 = SHA, loader = 1) => ({ version, manifestSha256, loader });
  const verdict = (...args: Parameters<typeof checkMpwVersionRule>) => { const result = checkMpwVersionRule(...args); return result.ok === false ? result.reason : "ok"; };

  it("orders versions by number, not by text", () => {
    assert.ok(compareMpwVersions("3.10.0", "3.9.9") > 0);
    assert.ok(compareMpwVersions("3.3.13", "3.3.9") > 0);
    assert.ok(compareMpwVersions("3.4.0", "3.3.99") > 0);
    assert.ok(compareMpwVersions("2.99.99", "3.0.0") < 0);
    assert.equal(compareMpwVersions("3.4.3", "3.4.3"), 0);
    assert.equal(compareMpwVersions("3.04.3", "3.4.3"), 0);
    assert.ok(compareMpwVersions("3.4.99999999999999999999", "3.4.99999999999999999998") > 0, "no precision is lost on a long number");
    assert.throws(() => compareMpwVersions("3.4.3-rc1", "3.4.3"), TypeError);
  });

  it("takes only a release newer than the shipped payload and everything already held", () => {
    assert.equal(verdict(candidate("3.3.14"), bundled), "ok");
    assert.equal(verdict(candidate("3.10.0"), bundled), "ok");
    assert.equal(verdict(candidate("3.3.12"), bundled), "older");
    assert.equal(verdict(candidate("3.3.9"), bundled), "older", "9 is below 13");
    const active = { version: "3.4.2", manifestSha256: SHA }, pending = { version: "3.4.3", manifestSha256: SHA };
    assert.equal(verdict(candidate("3.4.1"), bundled, [active]), "older", "newer than the shipped one but not than the active one");
    assert.equal(verdict(candidate("3.4.3"), bundled, [active]), "ok");
    assert.equal(verdict(candidate("3.4.2"), bundled, [active, pending]), "older", "a channel that went back below the waiting release");
    assert.equal(verdict(candidate("3.4.4"), bundled, [active, pending]), "ok");
  });

  it("takes nothing below the highest release this install has held, even when that release is gone", () => {
    // 3.4.5 was held and dropped; the channel is put back to a file that was validly signed for 3.4.1.
    assert.equal(verdict(candidate("3.4.1"), bundled, [], "3.4.5"), "older");
    assert.equal(verdict(candidate("3.4.4"), bundled, [], "3.4.5"), "older");
    // That release itself is fetched again, and anything newer is taken.
    assert.equal(verdict(candidate("3.4.5"), bundled, [], "3.4.5"), "ok");
    assert.equal(verdict(candidate("3.4.6"), bundled, [], "3.4.5"), "ok");
    assert.equal(verdict(candidate("3.4.5"), bundled, [{ version: "3.4.5", manifestSha256: SHA }], "3.4.5"), "current");
    // A mark below what the app ships changes nothing; none at all is the rule as it was.
    assert.equal(verdict(candidate("3.3.14"), bundled, [], "3.3.1"), "ok");
    assert.equal(verdict(candidate("3.3.14"), bundled, [], null), "ok");
    assert.equal(verdict(candidate("3.4.6"), bundled, [], "latest"), "version-form");
  });

  it("calls the release the install already has current, and refuses the same version as a downloaded release with other content", () => {
    assert.equal(verdict(candidate("3.3.13", bundled.manifestSha256), bundled), "current");
    // The shipped manifest records the dist commit and the channel's cannot, so their hashes never match: the same version is
    // the release the app carries whatever the hash, and nothing is fetched for it. Reverting this makes every start fail.
    assert.equal(verdict(candidate("3.3.13", OTHER), bundled), "current");
    assert.equal(verdict(candidate("3.3.13", OTHER), bundled, [], "3.3.13"), "current");
    const active = { version: "3.4.2", manifestSha256: SHA }, pending = { version: "3.4.3", manifestSha256: SHA };
    assert.equal(verdict(candidate("3.4.2"), bundled, [active]), "current");
    assert.equal(verdict(candidate("3.4.2", OTHER), bundled, [active]), "same-version-different-sha");
    assert.equal(verdict(candidate("3.4.3"), bundled, [active, pending]), "current");
    assert.equal(verdict(candidate("3.4.3", OTHER), bundled, [active, pending]), "same-version-different-sha");
    assert.equal(verdict(candidate("3.4.2", OTHER), bundled, [active, pending]), "same-version-different-sha", "below the waiting release, and not the active one either");
    // The shipped payload being at the candidate's version does not excuse a downloaded release of that version with other content.
    assert.equal(verdict(candidate("3.3.13", OTHER), bundled, [{ version: "3.3.13", manifestSha256: SHA }]), "same-version-different-sha");
    // Below a downloaded release the shipped version is older, hash or no hash.
    assert.equal(verdict(candidate("3.3.13", OTHER), bundled, [active]), "older");
    assert.equal(verdict(candidate("3.3.13", bundled.manifestSha256), bundled, [active]), "older");
  });

  it("refuses another major than the shipped one and a loader contract this build does not read", () => {
    assert.equal(verdict(candidate("4.0.0"), bundled), "major");
    assert.equal(verdict(candidate("2.99.0"), bundled), "major");
    assert.equal(verdict(candidate("4.0.0"), bundled, [{ version: "4.0.0", manifestSha256: SHA }]), "major", "the major is the shipped payload's, whatever is held");
    assert.equal(verdict(candidate("3.4.3", SHA, 2), bundled), "loader");
    assert.equal(verdict(candidate("3.4.3", SHA, 0), bundled), "loader");
    assert.equal(verdict(candidate("3.4.3-rc1"), bundled), "version-form");
    assert.equal(verdict(candidate("3.4.3"), { ...bundled, version: "3.x" }), "version-form");
    assert.equal(verdict(candidate("3.4.3"), bundled, [{ version: "latest", manifestSha256: SHA }]), "version-form");
    // The same number written another way is still that version: the shipped one (current) and a downloaded one (refused).
    assert.equal(verdict(candidate("3.03.13", OTHER), bundled), "current");
    assert.equal(verdict(candidate("3.04.2", OTHER), bundled, [{ version: "3.4.2", manifestSha256: SHA }]), "same-version-different-sha");
  });
});
