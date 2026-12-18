import assert from "node:assert/strict";
import {
  candidate,
  subnet,
  verify,
  encode,
  decode,
  id,
  comparison,
  clean,
} from "../link.mjs";
import { test } from "node:test";
const host = "a=candidate:1 1 udp 12345 172.20.10.2 5555 typ host";
const sdp = [
  "v=0",
  "o=- 123 2 IN IP4 8.8.8.8",
  "a=fingerprint:sha-256 AB:CD",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "c=IN IP4 8.8.8.8",
  host,
  host.replace("172.20.10.2", "8.8.8.8"),
  "a=sctp-port:5000",
].join("\r\n");
test("LAN prefixes", () => {
  for (const a of [
    "192.168.10.1",
    "172.31.0.1",
    "10.1.1.1",
    "169.254.0.1",
    "fe80::a",
    "fd11::a",
  ])
    assert.ok(subnet(a));
  for (const a of [
    "8.8.8.8",
    "172.32.0.1",
    "172.15.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "0.0.0.0",
    "192.168.0.256",
    "010.1.2.3",
    "::1",
    "fd00::a::b",
    "ff00::",
    "x.local",
  ])
    assert.equal(subnet(a), null);
});
test("SDP filtering", () => {
  assert.ok(!clean(sdp).includes("8.8.8.8"));
  assert.equal(clean(clean(sdp)), clean(sdp));
  for (const l of [
    host.replace("udp", "tcp"),
    host.replace("host", "relay"),
    host.replace("host", "srflx"),
    host + " rport 999",
  ])
    assert.equal(candidate(l), null);
  assert.ok(candidate(host.replace("172.20.10.2", "abc.local")));
  assert.throws(() => clean(sdp.replace(host, "")));
});
test("selected pair only", () => {
  const make = (addr, over = {}) =>
    new Map([
      ["t", { type: "transport", selectedCandidatePairId: "p" }],
      [
        "p",
        {
          type: "candidate-pair",
          state: "succeeded",
          localCandidateId: "l",
          remoteCandidateId: "r",
        },
      ],
      [
        "l",
        {
          type: "local-candidate",
          candidateType: "host",
          protocol: "udp",
          address: "10.0.1.2",
          ...over,
        },
      ],
      [
        "r",
        {
          type: "remote-candidate",
          candidateType: "host",
          protocol: "udp",
          address: addr,
        },
      ],
    ]);
  const safe = make("10.0.1.4");
  assert.ok(verify(safe).key);
  safe.delete("t");
  assert.throws(() => verify(safe));
  for (const x of ["foo.local", "10.0.2.1", "8.8.8.8", undefined])
    assert.throws(() => verify(make(x)));
  for (const x of [
    { candidateType: "prflx" },
    { networkType: "cellular" },
    { vpn: true },
    { protocol: "tcp" },
  ])
    assert.throws(() => verify(make("10.0.1.4", x)));
});
test("one binary QR per direction, integrity and session", async () => {
  const sid = id();
  const full = sdp.replace(
    "AB:CD",
    Array.from({ length: 32 }, (_, i) =>
      i.toString(16).padStart(2, "0").toUpperCase(),
    ).join(":"),
  );
  const offer = await encode(sid, { type: "offer", sdp: full });
  const answer = await encode(sid, { type: "answer", sdp: full });
  for (const [type, code] of [
    ["offer", offer],
    ["answer", answer],
  ]) {
    assert.ok(code.qr.length < 400);
    assert.equal("V2." + btoa(code.qr.slice(2)), code.text);
    assert.equal((await decode(code.text, type, sid)).desc.sdp, clean(full));
    await assert.rejects(decode(code.text, type, id()));
    await assert.rejects(decode(code.text.slice(0, -5), type, sid));
  }
  await assert.rejects(decode(answer.text, "offer", sid));
  assert.match(await comparison(offer.text, answer.text), /^\d{5}$/);
});
test("QR never negotiates media directly", async () => {
  const injected = clean(sdp) + "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
  await assert.rejects(encode(id(), { type: "offer", sdp: injected }));
  assert.ok(clean(injected, true).includes("m=video"));
});
import { Peer } from "../peer.mjs";
test("media is gated by heartbeat and pinned pair", async () => {
  const stats = new Map([
    ["t", { type: "transport", selectedCandidatePairId: "p" }],
    [
      "p",
      {
        type: "candidate-pair",
        state: "succeeded",
        localCandidateId: "l",
        remoteCandidateId: "r",
      },
    ],
    [
      "l",
      {
        id: "l",
        type: "local-candidate",
        candidateType: "host",
        protocol: "udp",
        address: "192.168.1.2",
      },
    ],
    [
      "r",
      {
        id: "r",
        type: "remote-candidate",
        candidateType: "host",
        protocol: "udp",
        address: "192.168.1.3",
      },
    ],
  ]);
  let attached = 0,
    stopped = false;
  const peer = Object.assign(Object.create(Peer.prototype), {
    camera: true,
    negotiated: true,
    channel: { readyState: "open", send() {} },
    pc: {
      iceConnectionState: "connected",
      getStats: async () => stats,
      getTransceivers: () => [{ sender: {} }],
      close() {
        stopped = true;
      },
    },
    sender: {
      replaceTrack() {
        attached++;
      },
    },
    events: {
      stats() {},
      live() {},
      source() {
        return {};
      },
      error() {},
    },
  });
  await peer.poll();
  assert.equal(attached, 0);
  peer.lastAck = performance.now();
  await peer.poll();
  assert.equal(attached, 1);
  stats.get("r").address = "192.168.1.4";
  await peer.poll();
  assert.ok(stopped);
});
