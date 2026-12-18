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
    sid: id(),
    camera: true,
    negotiated: true,
    remoteReady: true,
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
  peer.remoteProof = await makeProof(
    inspectRoute(safari("192.168.1.3", "192.168.1.2")),
    peer.sid,
  );
  peer.lastAck = performance.now();
  await peer.poll();
  assert.equal(attached, 1);
  stats.get("r").address = "192.168.1.4";
  await peer.poll();
  assert.ok(stopped);
});

import { inspectRoute, makeProof, checkProof, addressKind } from "../link.mjs";
function safari(local, remote, ports = [50400, 50401]) {
  const make = (type, address, port) => ({
    type: type + "-candidate",
    address,
    port,
    candidateType: "host",
    protocol: "udp",
  });
  return new Map([
    ["t", { type: "transport", selectedCandidatePairId: "p" }],
    [
      "p",
      {
        id: "p",
        type: "candidate-pair",
        state: "succeeded",
        localCandidateId: "l",
        remoteCandidateId: "r",
      },
    ],
    ["l", make("local", local, ports[0])],
    ["r", make("remote", remote, ports[1])],
  ]);
}
test("Safari: exact UDP port from original description or selected transport", () => {
  const stats = safari("172.20.10.1", "phone.local");
  const address = "172.20.10.2";
  const row = host.replace("5555", "50401");
  assert.equal(verify(stats, { remote: row }).remote.source, "SDP");
  assert.throws(() => verify(stats, { remote: host }));
  assert.throws(() =>
    verify(stats, {
      remote: row + "\r\n" + row.replace(address, "172.20.10.3"),
    }),
  );
  const remote = { type: "host", protocol: "udp", port: 50401, address };
  assert.equal(verify(stats, { selected: { remote } }).remote.source, "ICE");
  assert.throws(() =>
    verify(stats, { selected: { remote: { ...remote, port: 50400 } } }),
  );
  assert.throws(() =>
    verify(safari("172.20.10.1", "8.8.8.8"), { remote: row }),
  );
  assert.equal(addressKind("name.local"), "mDNS");
  assert.equal(addressKind("::ffff:192.168.1.1"), "Локальный IPv4");
});
test("Safari: both peers see only their own IP; require reciprocal ports and subnet", async () => {
  const sid = id();
  const proof = (a, b, ports) =>
    makeProof(inspectRoute(safari(a, b, ports)), sid);
  const a = await proof("172.20.10.1", "b.local");
  const b = await proof("172.20.10.2", null, [50401, 50400]);
  assert.match(checkProof(a, b), /двум/);
  assert.match(checkProof(b, a), /двум/);
  assert.ok(!JSON.stringify(a).includes("172.20"));
  for (const bad of [
    await proof("a.local", null, [50401, 50400]),
    await proof("172.20.10.2", null),
    await proof("172.20.11.2", null, [50401, 50400]),
    await proof(null, "172.20.10.1", [50401, 50400]),
    await proof("172.20.10.2", null, [0, 0]),
  ])
    assert.throws(() => checkProof(a, bad));
  const c = await proof("172.20.10.1", "172.20.10.3");
  assert.throws(() => checkProof(c, b));
});

import { RELEASE } from "../link.mjs";
test("QR version mismatch fails before ICE", async () => {
  const session = id();
  const qr = await encode(session, { type: "offer", sdp });
  const binary = atob(qr.text.slice(3));
  const versionTag = "a=x-vizir:" + RELEASE;
  assert.ok(binary.endsWith(versionTag));
  // Rebuild a valid old-format message without the extension, with its own checksum.
  const raw = binary.slice(8, -versionTag.length - 1);
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      Uint8Array.from(raw, (x) => x.charCodeAt(0)),
    ),
  );
  const old = "V2." + btoa(String.fromCharCode(...digest.slice(0, 8)) + raw);
  await assert.rejects(decode(old, "offer"), (e) => e.code === "version");
  assert.equal((await decode(qr.text, "offer")).release, RELEASE);
});
test("both stats IPs hidden can be matched, insufficient evidence stays blocked", async () => {
  const a = safari(null, null);
  const local = host.replace("5555", "50400");
  const remote = host.replace("5555", "50401").replace("10.2", "10.3");
  assert.equal(verify(a, { local, remote }).remote.source, "SDP");
  for (const [key, port] of [
    ["l", 50400],
    ["r", 50401],
  ]) {
    const row = a.get(key);
    row.port = 0;
    row.priority = 12345;
    row.foundation = "1";
  }
  assert.equal(verify(a, { local, remote }).local.port, 50400);
  assert.throws(() => verify(a, { local: local + "\r\n" + remote, remote }));
  assert.throws(() =>
    verify(a, { local, remote: remote.replace("172.20.10.3", "other.local") }),
  );
  a.get("r").foundation = undefined;
  assert.throws(() => verify(a, { local, remote }));
});
test("messages are typed, session-bound, queued until route proof and idempotent", async () => {
  const sid = id();
  const p = Object.assign(Object.create(Peer.prototype), {
    camera: true,
    sid,
    events: {},
  });
  const packet = (kind, data = null) =>
    JSON.stringify([RELEASE, sid, kind, data]);
  await assert.rejects(p.receive("P21|[0,0]"), /версии/);
  await assert.rejects(
    p.receive(JSON.stringify([RELEASE, id(), "beat", null])),
    /другого сеанса/,
  );
  await assert.rejects(p.receive(packet("offer", "v=0\r\n")), /Роли/);
  await assert.rejects(p.receive(packet("random", "v=0\r\n")), /тип сообщения/);
  assert.equal(p.received, undefined);
  const answer = "v=0\r\ns=-\r\n";
  await p.receive(new Blob([packet("answer", answer)]));
  await p.receive(packet("answer", answer));
  assert.equal(p.pendingVideo, answer);
  assert.equal(p.received, undefined);
  await assert.rejects(
    p.receive(packet("answer", answer + "a=x\r\n")),
    /разные описания/,
  );
  await p.receive(new TextEncoder().encode(packet("beat")).buffer);
  assert.ok(p.lastAck);
  const proof = [5000, 5001, "", "", ""];
  await p.receive(packet("proof", proof));
  await p.receive(packet("proof", proof));
  assert.deepEqual(p.remoteProof, proof);
  assert.throws(() => checkProof(proof, proof));
  await assert.rejects(p.negotiate(answer), /локального маршрута/);
});
