import { describe, expect, it } from "vitest";
import {
  FakeStream,
  FakeTrack,
  cameraStream,
  fakeFactories,
  flush,
} from "@/test-utils/fakeRtc";
import {
  MAX_CHAT_CHARS,
  MeetingClient,
  isSelfCapture,
  signalingUrl,
  toRtcConfig,
} from "./meetingClient";

const HOST = {
  peer_id: "p-host",
  user_id: "u1",
  name: "Host Ali",
  is_host: true,
};
const ME = { peer_id: "p-me", user_id: "u2", name: "Sara", is_host: false };
const OTHER = {
  peer_id: "p-other",
  user_id: "u3",
  name: "Bilal",
  is_host: false,
};

/** Test ki ghari (ms): share ka `age` aur shuru hone ka waqt isi se. */
const clock = { t: 1_000_000 };

/** Client + fakes; `welcome` diya ho to joined state tak le jata hai. */
async function setup({
  localStream = cameraStream(),
  peers,
  rtcConfig = { iceServers: [{ urls: ["stun:stun.example.com"] }] },
  loadRtcConfig = null,
} = {}) {
  clock.t = 1_000_000;
  const factories = fakeFactories();
  const updates = [];
  const client = new MeetingClient({
    link: "abc_DEF-123",
    token: "jwt-abc",
    apiUrl: "https://api.example.com",
    rtcConfig,
    loadRtcConfig,
    localStream,
    onUpdate: (s) => updates.push(s),
    now: () => clock.t,
    ...factories,
  });
  client.connect();
  const socket = factories.created.sockets[0];
  socket.open();
  if (peers) {
    socket.receive({ type: "welcome", peer_id: ME.peer_id, you: ME, peers });
    await flush();
  }
  return { client, socket, factories, updates, pcs: factories.created.pcs };
}

describe("meetingClient helpers (TBD-04)", () => {
  it("builds a wss URL from an https API and keeps TURN fields only when set", () => {
    expect(signalingUrl("a b", "https://api.example.com")).toBe(
      "wss://api.example.com/ws/meetings/a%20b",
    );
    expect(signalingUrl("x", "http://localhost:8000")).toBe(
      "ws://localhost:8000/ws/meetings/x",
    );
    expect(
      toRtcConfig({
        ice_servers: [
          { urls: ["stun:s"], username: null, credential: null },
          { urls: ["turn:t"], username: "u", credential: "c" },
        ],
      }),
    ).toEqual({
      iceServers: [
        { urls: ["stun:s"] },
        { urls: ["turn:t"], username: "u", credential: "c" },
      ],
    });
  });
});

describe("MeetingClient signaling and mesh (FR-014, FR-016)", () => {
  it("sends the JWT as the first message, not in the URL", async () => {
    const { socket } = await setup();
    expect(socket.url).toBe("wss://api.example.com/ws/meetings/abc_DEF-123");
    expect(socket.url).not.toContain("jwt");
    expect(socket.sent[0]).toEqual({ type: "auth", token: "jwt-abc" });
  });

  it("offers to every existing peer on welcome with audio, camera, screen slots and a chat channel", async () => {
    const { client, socket, pcs } = await setup({ peers: [HOST, OTHER] });
    expect(client.state.status).toBe("joined");
    expect(client.state.participants.map((p) => p.name)).toEqual([
      "Sara",
      "Host Ali",
      "Bilal",
    ]);
    expect(pcs).toHaveLength(2);
    expect(pcs[0].config.iceServers[0].urls).toEqual(["stun:stun.example.com"]);
    expect(pcs[0].transceivers.map((t) => t.sender.track?.label)).toEqual([
      "mic",
      "camera",
      undefined,
    ]);
    expect(pcs[0].channels[0].label).toBe("chat");
    const offers = socket.sent.filter((m) => m.data?.sdp);
    expect(offers.map((m) => m.to)).toEqual(["p-host", "p-other"]);
    expect(offers[0].data.sdp).toEqual({
      type: "offer",
      sdp: "v=0 fake-offer",
    });
  });

  it("applies the answer and ICE candidates queued before it", async () => {
    const { socket, pcs } = await setup({ peers: [HOST] });
    const candidate = {
      candidate: "candidate:1 1 udp 1 10.0.0.1 5000 typ host",
    };
    socket.receive({ type: "signal", from: "p-host", data: { candidate } });
    await flush();
    expect(pcs[0].addedCandidates).toEqual([]);
    socket.receive({
      type: "signal",
      from: "p-host",
      data: { sdp: { type: "answer", sdp: "v=0 answer" } },
    });
    await flush();
    expect(pcs[0].remoteDescription.type).toBe("answer");
    expect(pcs[0].addedCandidates).toEqual([candidate]);
  });

  it("answers an offer from a peer who joined later and sends its own ICE candidates", async () => {
    const { socket, pcs } = await setup({ peers: [] });
    socket.receive({ type: "peer_joined", peer: OTHER });
    socket.receive({
      type: "signal",
      from: "p-other",
      data: { sdp: { type: "offer", sdp: "v=0 offer" } },
    });
    await flush();
    const pc = pcs[0];
    expect(pc.transceivers.map((t) => t.sender.track?.label)).toEqual([
      "mic",
      "camera",
      undefined,
    ]);
    const answer = socket.sent.find((m) => m.data?.sdp?.type === "answer");
    expect(answer.to).toBe("p-other");
    pc.onicecandidate({ candidate: { toJSON: () => ({ candidate: "c1" }) } });
    expect(socket.sent.at(-1)).toEqual({
      type: "signal",
      to: "p-other",
      data: { candidate: { candidate: "c1" } },
    });
  });

  it("shows remote media as a stream per participant", async () => {
    const { client, pcs } = await setup({ peers: [HOST] });
    const track = new FakeTrack("video", "host-cam");
    pcs[0].receiveTrack(track);
    expect(client.state.remoteStreams["p-host"].getTracks()).toEqual([track]);
  });

  it("closes the peer connection and drops the tile when a participant leaves", async () => {
    const { client, socket, pcs } = await setup({ peers: [HOST, OTHER] });
    pcs[1].receiveTrack(new FakeTrack("video"));
    socket.receive({ type: "peer_left", peer_id: "p-other" });
    expect(pcs[1].closed).toBe(true);
    expect(pcs[1].channels[0].closed).toBe(true);
    expect(pcs[0].closed).toBe(false);
    expect(client.state.participants.map((p) => p.name)).toEqual([
      "Sara",
      "Host Ali",
    ]);
    expect(client.state.remoteStreams["p-other"]).toBeUndefined();
  });

  it("shows a peer connection failure for that participant (FR-016)", async () => {
    const { client, pcs } = await setup({ peers: [HOST] });
    pcs[0].setState("failed");
    expect(client.state.peerErrors["p-host"]).toMatch(
      /Could not connect audio\/video with Host Ali/,
    );
    pcs[0].setState("connected");
    expect(client.state.peerErrors["p-host"]).toBeUndefined();
  });

  it.each([
    ["meeting_ended", 4410, "This meeting has ended."],
    ["meeting_full", 4429, "This meeting is full. Please try again later."],
    ["meeting_removed", 4403, "You were removed from this meeting."],
  ])(
    "shows the server reason when it closes the socket (%s)",
    async (code, closeCode, message) => {
      const { client, socket } = await setup();
      socket.receive({ type: "error", code, message });
      socket.serverClose(closeCode);
      expect(client.state.status).toBe("closed");
      expect(client.state.error).toEqual({ code, message });
    },
  );

  it("explains a dropped signaling connection and releases the camera", async () => {
    const stream = cameraStream();
    const { client, socket, pcs } = await setup({
      localStream: stream,
      peers: [HOST],
    });
    socket.serverClose(1006);
    expect(client.state.error.code).toBe("connection_lost");
    expect(client.state.error.message).toMatch(
      /Connection to the meeting was lost/,
    );
    expect(pcs[0].closed).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
  });

  it("ignores harmless relay errors (a peer left mid-signal)", async () => {
    const { client, socket } = await setup({ peers: [] });
    socket.receive({
      type: "error",
      code: "peer_not_found",
      message: "That participant left.",
    });
    expect(client.state.error).toBeNull();
    expect(client.state.status).toBe("joined");
  });

  it("leave() closes every peer connection, stops local tracks and closes the socket", async () => {
    const stream = cameraStream();
    const { client, socket, pcs } = await setup({
      localStream: stream,
      peers: [HOST, OTHER],
    });
    client.leave();
    expect(pcs.every((pc) => pc.closed)).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(socket.closedWith).toBe(1000);
    expect(client.state.status).toBe("closed");
    expect(client.state.error).toBeNull();
  });
});

describe("MeetingClient media controls (FR-015, UC-10 3a)", () => {
  it("mutes the mic and turns the camera off with the real track state", async () => {
    const stream = cameraStream();
    const { client } = await setup({ localStream: stream });
    expect(client.state.micOn).toBe(true);
    client.setMicEnabled(false);
    expect(stream.getAudioTracks()[0].enabled).toBe(false);
    expect(client.state.micOn).toBe(false);
    client.setCameraEnabled(false);
    expect(stream.getVideoTracks()[0].enabled).toBe(false);
    expect(client.state.cameraOn).toBe(false);
  });

  it("joins listen-only without media and still negotiates audio/video slots", async () => {
    const { client, pcs } = await setup({ localStream: null, peers: [HOST] });
    expect(client.state.micOn).toBe(false);
    expect(client.state.cameraOn).toBe(false);
    expect(pcs[0].transceivers.map((t) => t.receiver.track.kind)).toEqual([
      "audio",
      "video",
      "video",
    ]);
    expect(pcs[0].transceivers.every((t) => t.sender.track === null)).toBe(
      true,
    );
  });

  it("shares the screen to every peer and the browser's Stop sharing releases it", async () => {
    const stream = cameraStream();
    const { client, pcs } = await setup({
      localStream: stream,
      peers: [HOST, OTHER],
    });
    const screenTrack = new FakeTrack("video", "screen");
    const display = new FakeStream([screenTrack]);
    client.startScreenShare(display);
    expect(client.state.sharing).toBe(true);
    expect(client.state.screenStream).toBe(display);
    for (const pc of pcs) {
      // screen apne slot par, camera chalta rehta hai
      expect(pc.transceivers[2].sender.track).toBe(screenTrack);
      expect(pc.transceivers[1].sender.track.label).toBe("camera");
    }

    screenTrack.endFromBrowser();
    expect(client.state.sharing).toBe(false);
    expect(screenTrack.stopped).toBe(true);
    expect(client.screenStream).toBeNull();
    expect(client.state.screenStream).toBeNull();
    for (const pc of pcs) {
      expect(pc.transceivers[2].sender.track).toBeNull();
      expect(pc.transceivers[1].sender.track.label).toBe("camera");
    }
  });

  it("the Stop sharing button stops screen tracks and new peers get no screen track", async () => {
    const { client, socket, pcs } = await setup({ peers: [] });
    const screenTrack = new FakeTrack("video", "screen");
    client.startScreenShare(new FakeStream([screenTrack]));
    client.stopScreenShare();
    expect(screenTrack.stopped).toBe(true);
    socket.receive({ type: "peer_joined", peer: OTHER });
    socket.receive({
      type: "signal",
      from: "p-other",
      data: { sdp: { type: "offer", sdp: "o" } },
    });
    await flush();
    expect(pcs[0].transceivers[1].sender.track.label).toBe("camera");
    expect(pcs[0].transceivers[2].sender.track).toBeNull();
  });
});

describe("MeetingClient host actions on me (FR-017)", () => {
  it("the host's mute turns my mic off, tells everyone and can be undone by me", async () => {
    const stream = cameraStream();
    const { client, socket } = await setup({
      localStream: stream,
      peers: [HOST, OTHER],
    });
    socket.sent.length = 0;
    socket.receive({ type: "muted_by_host" });
    expect(stream.getAudioTracks()[0].enabled).toBe(false);
    expect(client.state).toMatchObject({ micOn: false, mutedByHostCount: 1 });
    expect(mediaSent(socket).map((m) => [m.to, m.data.media.mic])).toEqual([
      ["p-host", false],
      ["p-other", false],
    ]);
    client.setMicEnabled(true);
    expect(client.state.micOn).toBe(true);
    socket.receive({ type: "muted_by_host" });
    expect(client.state.mutedByHostCount).toBe(2);
  });

  it("when the host ends the meeting, everything closes with the server's reason", async () => {
    const stream = cameraStream();
    const { client, socket, pcs } = await setup({
      localStream: stream,
      peers: [HOST],
    });
    socket.receive({
      type: "error",
      code: "meeting_ended",
      message: "The host ended this meeting.",
    });
    socket.serverClose(4410);
    expect(client.state.status).toBe("closed");
    expect(client.state.error).toEqual({
      code: "meeting_ended",
      message: "The host ended this meeting.",
    });
    expect(pcs[0].closed).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
  });
});

describe("MeetingClient waiting room (user-approved addition)", () => {
  const TURN = {
    iceServers: [{ urls: ["turn:t"], username: "u", credential: "c" }],
  };

  it("waits with no ICE servers, loads them only after the host admits, then says ready", async () => {
    let loads = 0;
    const { client, socket, pcs } = await setup({
      rtcConfig: null,
      loadRtcConfig: async () => {
        loads += 1;
        return TURN;
      },
    });
    socket.receive({ type: "waiting" });
    expect(client.state.status).toBe("waiting");
    expect(loads).toBe(0);
    expect(socket.sent.map((m) => m.type)).toEqual(["auth"]);

    socket.receive({ type: "admitted" });
    await flush();
    expect(loads).toBe(1);
    expect(socket.sent.at(-1)).toEqual({ type: "ready" });
    socket.receive({
      type: "welcome",
      peer_id: ME.peer_id,
      you: ME,
      peers: [HOST],
    });
    await flush();
    expect(client.state.status).toBe("joined");
    expect(pcs[0].config).toEqual(TURN);
  });

  it("if the ICE servers can't be loaded after admit, it closes with a clear error and no ready", async () => {
    const stream = cameraStream();
    const { client, socket } = await setup({
      localStream: stream,
      rtcConfig: null,
      loadRtcConfig: async () => {
        throw Object.assign(new Error("x"), { status: 500 });
      },
    });
    socket.receive({ type: "waiting" });
    socket.receive({ type: "admitted" });
    await flush();
    expect(socket.sent.some((m) => m.type === "ready")).toBe(false);
    expect(socket.closedWith).toBe(1000);
    expect(client.state.error).toEqual({
      code: "connection_lost",
      message: "Could not join the meeting. Please try again.",
    });
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
  });

  it("a denied request closes with the host's answer", async () => {
    const { client, socket } = await setup({ rtcConfig: null });
    socket.receive({ type: "waiting" });
    socket.receive({
      type: "error",
      code: "admission_denied",
      message: "The host didn't let you in.",
    });
    socket.serverClose(4406);
    expect(client.state.error).toEqual({
      code: "admission_denied",
      message: "The host didn't let you in.",
    });
  });

  it("if the waiting room was turned off before I connected, it loads ICE first and keeps message order", async () => {
    let release;
    const { client, socket, pcs } = await setup({
      rtcConfig: null,
      loadRtcConfig: () =>
        new Promise((resolve) => {
          release = () => resolve(TURN);
        }),
    });
    socket.receive({
      type: "welcome",
      peer_id: ME.peer_id,
      you: ME,
      peers: [HOST],
    });
    socket.receive({ type: "peer_joined", peer: OTHER });
    expect(client.state.status).toBe("connecting");
    expect(pcs).toHaveLength(0);
    release();
    await flush();
    expect(client.state.participants.map((p) => p.name)).toEqual([
      "Sara",
      "Host Ali",
      "Bilal",
    ]);
    expect(pcs.map((pc) => pc.config)).toEqual([TURN, TURN]);
  });

  it("the host gets the live waiting list", async () => {
    const { client, socket } = await setup({ peers: [] });
    socket.receive({
      type: "waiting_list",
      waiting: [{ user_id: "u3", name: "Bilal" }],
    });
    expect(client.state.waiting).toEqual([{ user_id: "u3", name: "Bilal" }]);
    socket.receive({ type: "waiting_list", waiting: [] });
    expect(client.state.waiting).toEqual([]);
  });
});

describe("MeetingClient chat over data channels (FR-016)", () => {
  it("sends chat to open channels and shows incoming messages with the sender name", async () => {
    const { client, pcs } = await setup({ peers: [HOST, OTHER] });
    pcs[1].channels[0].readyState = "connecting";
    expect(client.sendChat("  Assalam o alaikum  ")).toBe(1);
    expect(JSON.parse(pcs[0].channels[0].sent[0])).toEqual({
      type: "chat",
      text: "Assalam o alaikum",
    });
    pcs[0].channels[0].onmessage({
      data: JSON.stringify({ type: "chat", text: "Walaikum assalam" }),
    });
    pcs[0].channels[0].onmessage({ data: "not json" });
    pcs[0].channels[0].onmessage({ data: JSON.stringify({ type: "other" }) });
    expect(client.state.messages.map((m) => [m.name, m.text, m.mine])).toEqual([
      ["You", "Assalam o alaikum", true],
      ["Host Ali", "Walaikum assalam", false],
    ]);
  });

  it("ignores empty chat and trims very long messages", async () => {
    const { client, pcs } = await setup({ peers: [HOST] });
    expect(client.sendChat("   ")).toBe(0);
    expect(client.state.messages).toEqual([]);
    client.sendChat("x".repeat(MAX_CHAT_CHARS + 50));
    expect(JSON.parse(pcs[0].channels[0].sent[0]).text).toHaveLength(
      MAX_CHAT_CHARS,
    );
  });
});

describe("MeetingClient host removal teardown (FR-017, BR-06)", () => {
  it("every remaining participant closes its peer connection to the removed user and drops the tile", async () => {
    const { client, socket, pcs } = await setup({ peers: [HOST, OTHER] });
    pcs[1].receiveTrack(new FakeTrack("video", "bilal-cam"));
    expect(client.state.remoteStreams["p-other"]).toBeDefined();

    socket.receive({ type: "peer_removed", peer_id: "p-other" });

    expect(pcs[1].closed).toBe(true);
    expect(pcs[1].channels[0].closed).toBe(true);
    expect(pcs[0].closed).toBe(false);
    expect(client.state.remoteStreams["p-other"]).toBeUndefined();
    expect(client.state.participants.map((p) => p.peer_id)).toEqual([
      "p-me",
      "p-host",
    ]);
    expect(client.state.status).toBe("joined");
    // chat ab sirf baqi logon tak jata hai
    expect(client.sendChat("still here")).toBe(1);
  });

  it("the removed client closes all peer connections, stops local tracks and shows why", async () => {
    const stream = cameraStream();
    const { client, socket, pcs } = await setup({
      localStream: stream,
      peers: [HOST, OTHER],
    });
    const screenTrack = new FakeTrack("video", "screen");
    client.startScreenShare(new FakeStream([screenTrack]));

    socket.receive({ type: "peer_removed", peer_id: "p-me" });

    expect(pcs.every((pc) => pc.closed)).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(screenTrack.stopped).toBe(true);
    expect(socket.closedWith).toBe(1000);
    expect(client.state.status).toBe("closed");
    expect(client.state.participants).toEqual([ME]);
    expect(client.state.error).toEqual({
      code: "meeting_removed",
      message: "You were removed from this meeting.",
    });
  });

  it("a removal closed only by the server (4403) also tears everything down", async () => {
    const stream = cameraStream();
    const { client, socket, pcs } = await setup({
      localStream: stream,
      peers: [HOST],
    });
    socket.receive({
      type: "error",
      code: "meeting_removed",
      message: "The host removed you from this meeting.",
    });
    socket.serverClose(4403);
    expect(pcs[0].closed).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(client.state.error.message).toBe(
      "The host removed you from this meeting.",
    );
  });
});

/** Socket par gaye media-state messages (signal relay). */
const mediaSent = (socket) => socket.sent.filter((m) => m.data?.media);

describe("MeetingClient screen-share and media state over signaling (FR-015, FR-016)", () => {
  it("announces start and stop of a screen share with the screen transceiver mid to every peer", async () => {
    const { client, socket } = await setup({ peers: [HOST, OTHER] });
    socket.sent.length = 0;
    const screenTrack = new FakeTrack("video", "screen");
    client.startScreenShare(new FakeStream([screenTrack]));
    expect(mediaSent(socket)).toEqual([
      {
        type: "signal",
        to: "p-host",
        data: {
          media: {
            mic: true,
            camera: true,
            screen: { on: true, mid: "2", age: 0 },
          },
        },
      },
      {
        type: "signal",
        to: "p-other",
        data: {
          media: {
            mic: true,
            camera: true,
            screen: { on: true, mid: "2", age: 0 },
          },
        },
      },
    ]);
    socket.sent.length = 0;
    client.stopScreenShare();
    expect(
      mediaSent(socket).map((m) => [m.to, m.data.media.screen.on]),
    ).toEqual([
      ["p-host", false],
      ["p-other", false],
    ]);
  });

  it("sends mic and camera changes so others can show the mute icon and avatar", async () => {
    const { client, socket } = await setup({ peers: [HOST] });
    socket.sent.length = 0;
    client.setMicEnabled(false);
    client.setCameraEnabled(false);
    expect(
      mediaSent(socket).map((m) => [m.data.media.mic, m.data.media.camera]),
    ).toEqual([
      [false, true],
      [false, false],
    ]);
  });

  it("a participant who joins while I present learns it right after the answer", async () => {
    const { client, socket } = await setup({ peers: [] });
    client.startScreenShare(new FakeStream([new FakeTrack("video", "screen")]));
    socket.receive({ type: "peer_joined", peer: OTHER });
    socket.receive({
      type: "signal",
      from: "p-other",
      data: { sdp: { type: "offer", sdp: "o" } },
    });
    await flush();
    const answerAt = socket.sent.findIndex(
      (m) => m.data?.sdp?.type === "answer",
    );
    const media = socket.sent[answerAt + 1];
    expect(media).toEqual({
      type: "signal",
      to: "p-other",
      data: {
        media: {
          mic: true,
          camera: true,
          screen: { on: true, mid: "2", age: 0 },
        },
      },
    });
  });

  it("the offerer also sends its media state after the offer", async () => {
    const { socket } = await setup({ peers: [HOST] });
    const offerAt = socket.sent.findIndex((m) => m.data?.sdp?.type === "offer");
    expect(socket.sent[offerAt + 1].data.media.screen).toEqual({
      on: false,
      mid: "2",
      age: null,
    });
  });

  it("keeps a presenter's screen separate from their camera and tracks their media state", async () => {
    const { client, socket, pcs } = await setup({ peers: [HOST] });
    const pc = pcs[0];
    const camTrack = new FakeTrack("video", "host-cam");
    const screenTrack = new FakeTrack("video", "host-screen");
    pc.receiveTrack(camTrack, pc.transceivers[1]);
    pc.receiveTrack(screenTrack, pc.transceivers[2]);
    expect(client.state.remoteStreams["p-host"].getTracks()).toEqual([
      camTrack,
    ]);
    expect(client.state.remoteScreens["p-host"].getTracks()).toEqual([
      screenTrack,
    ]);

    socket.receive({
      type: "signal",
      from: "p-host",
      data: {
        media: { mic: false, camera: false, screen: { on: true, mid: "2" } },
      },
    });
    await flush();
    expect(client.state.peerMedia["p-host"]).toEqual({
      mic: false,
      camera: false,
      screen: true,
      screenMid: "2",
      // age nahi bheja: abhi shuru hui maani jati hai
      screenStartedAt: 1_000_000,
    });
    socket.receive({
      type: "signal",
      from: "p-host",
      data: {
        media: { mic: true, camera: true, screen: { on: false, mid: "2" } },
      },
    });
    await flush();
    expect(client.state.peerMedia["p-host"].screen).toBe(false);
    // media message se koi naya peer connection nahi banta
    expect(pcs).toHaveLength(1);
  });

  it("sends how long my share has been running so late joiners can order shares", async () => {
    const { client, socket } = await setup({ peers: [] });
    client.startScreenShare(new FakeStream([new FakeTrack("video", "screen")]));
    expect(client.state.screenStartedAt).toBe(1_000_000);
    clock.t += 42_000;
    socket.receive({ type: "peer_joined", peer: OTHER });
    socket.receive({
      type: "signal",
      from: "p-other",
      data: { sdp: { type: "offer", sdp: "v=0 offer" } },
    });
    await flush();
    expect(mediaSent(socket).at(-1).data.media.screen).toEqual({
      on: true,
      mid: "2",
      age: 42_000,
    });
    client.stopScreenShare();
    expect(client.state.screenStartedAt).toBeNull();
    expect(mediaSent(socket).at(-1).data.media.screen.age).toBeNull();
  });

  it("works out when a remote share started from its age, and keeps it while only mic/camera change", async () => {
    const { client, socket } = await setup({ peers: [HOST, OTHER] });
    const media = (from, screen, extra = {}) =>
      socket.receive({
        type: "signal",
        from,
        data: { media: { mic: true, camera: true, screen, ...extra } },
      });
    clock.t = 2_000_000;
    // host 30s se share kar raha tha (meri ghari kuch bhi ho), Bilal abhi shuru kar raha hai
    media("p-host", { on: true, mid: "2", age: 30_000 });
    media("p-other", { on: true, mid: "2", age: 0 });
    await flush();
    expect(client.state.peerMedia["p-host"].screenStartedAt).toBe(1_970_000);
    expect(client.state.peerMedia["p-other"].screenStartedAt).toBe(2_000_000);

    clock.t = 2_005_000;
    media("p-host", { on: true, mid: "2", age: 35_100 }, { mic: false });
    await flush();
    expect(client.state.peerMedia["p-host"].screenStartedAt).toBe(1_970_000);

    // band, phir dobara shuru: nayi share
    media("p-host", { on: false, mid: "2", age: null });
    await flush();
    expect(client.state.peerMedia["p-host"].screenStartedAt).toBeNull();
    clock.t = 2_010_000;
    media("p-host", { on: true, mid: "2", age: 0 });
    await flush();
    expect(client.state.peerMedia["p-host"].screenStartedAt).toBe(2_010_000);
    // ghalat age (manfi ya text) par abhi ka waqt
    media("p-other", { on: false, mid: "2" });
    media("p-other", { on: true, mid: "2", age: -5 });
    await flush();
    expect(client.state.peerMedia["p-other"].screenStartedAt).toBe(2_010_000);
  });

  it("ignores media state from someone who is not in the meeting and clears it when they leave", async () => {
    const { client, socket } = await setup({ peers: [HOST] });
    socket.receive({
      type: "signal",
      from: "p-ghost",
      data: { media: { screen: { on: true } } },
    });
    await flush();
    expect(client.state.peerMedia["p-ghost"]).toBeUndefined();
    socket.receive({
      type: "signal",
      from: "p-host",
      data: { media: { screen: { on: true, mid: "2" } } },
    });
    await flush();
    socket.receive({ type: "peer_left", peer_id: "p-host" });
    expect(client.state.peerMedia["p-host"]).toBeUndefined();
    expect(client.state.remoteScreens["p-host"]).toBeUndefined();
  });
});

/** Screen track jis ka Capture Handle (Chrome) diya gaya handle lauta hai. */
function capturedTrack(handle) {
  const track = new FakeTrack("video", "screen");
  track.getCaptureHandle = () => (handle ? { handle, origin: "" } : null);
  return track;
}

describe("MeetingClient sharing this same tab (FR-015, mirror-in-mirror)", () => {
  it("recognises its own tab only by the matching capture handle", () => {
    expect(isSelfCapture(capturedTrack("h-1"), "h-1")).toBe(true);
    expect(isSelfCapture(capturedTrack("other-tab"), "h-1")).toBe(false);
    expect(isSelfCapture(capturedTrack(null), "h-1")).toBe(false);
    // API na ho ya handle set na hua ho to preview hi dikhta hai
    expect(isSelfCapture(new FakeTrack("video"), "h-1")).toBe(false);
    expect(isSelfCapture(capturedTrack("h-1"), null)).toBe(false);
  });

  it("marks selfCapture while this tab is shared, follows a surface switch and resets on stop", async () => {
    const { client, socket } = await setup({ peers: [HOST] });
    client.captureHandle = "h-1";
    const track = capturedTrack("h-1");
    client.startScreenShare(new FakeStream([track]));
    expect(client.state.selfCapture).toBe(true);
    // doosron ko screen share ka "on" phir bhi jata hai
    expect(mediaSent(socket).at(-1).data.media.screen.on).toBe(true);

    // "Share this tab instead" se doosra tab chuna
    track.getCaptureHandle = () => ({ handle: "other-tab", origin: "" });
    track.oncapturehandlechange();
    expect(client.state.selfCapture).toBe(false);

    track.endFromBrowser();
    expect(client.state).toMatchObject({ sharing: false, selfCapture: false });
    expect(track.oncapturehandlechange).toBeNull();
  });

  it("a different tab or window is not selfCapture", async () => {
    const { client } = await setup({ peers: [HOST] });
    client.captureHandle = "h-1";
    client.startScreenShare(new FakeStream([capturedTrack("other-tab")]));
    expect(client.state).toMatchObject({ sharing: true, selfCapture: false });
  });
});

describe("MeetingClient speaking detection", () => {
  it("marks a remote participant as speaking from the audio level, not when they are muted", async () => {
    const { client, socket, pcs } = await setup({
      localStream: null,
      peers: [HOST],
    });
    pcs[0].transceivers[0].receiver.audioLevel = 0.3;
    client.pollSpeaking();
    expect(client.state.speaking).toEqual({ "p-host": true });
    pcs[0].transceivers[0].receiver.audioLevel = 0.001;
    client.pollSpeaking();
    expect(client.state.speaking).toEqual({});
    pcs[0].transceivers[0].receiver.audioLevel = 0.3;
    socket.receive({
      type: "signal",
      from: "p-host",
      data: { media: { mic: false } },
    });
    await flush();
    client.pollSpeaking();
    expect(client.state.speaking).toEqual({});
  });
});
