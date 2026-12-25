// M-04 tests ke liye fake WebSocket, RTCPeerConnection, media tracks aur streams (jsdom mein WebRTC nahi hota).
// Koi asli network, camera ya mic istemal nahi hota.

/** Fake media track: enabled/stop/onended jaisa browser ka MediaStreamTrack. */
export class FakeTrack {
  constructor(kind, label = kind) {
    this.kind = kind;
    this.label = label;
    this.enabled = true;
    this.stopped = false;
    this.onended = null;
  }

  /** Track band (device chhor deta hai). */
  stop() {
    this.stopped = true;
  }

  /** Browser ki apni "Stop sharing" bar jaisa: track khatam hota hai. */
  endFromBrowser() {
    this.stopped = true;
    this.onended?.();
  }
}

/** Fake MediaStream. */
export class FakeStream {
  constructor(tracks = []) {
    this.tracks = [...tracks];
  }

  /** Saare tracks. */
  getTracks() {
    return [...this.tracks];
  }

  /** Audio tracks. */
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }

  /** Video tracks. */
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }

  /** Track jodta hai. */
  addTrack(track) {
    this.tracks.push(track);
  }
}

/** Camera + mic wali fake local stream. */
export function cameraStream() {
  return new FakeStream([
    new FakeTrack("audio", "mic"),
    new FakeTrack("video", "camera"),
  ]);
}

/** Fake data channel; `peer` doosra sira hai (pair() se juDta hai). */
export class FakeChannel {
  constructor(label) {
    this.label = label;
    this.readyState = "open";
    this.sent = [];
    this.onmessage = null;
    this.closed = false;
  }

  /** Message bhejta hai (aur doosre sire tak pohnchata hai agar juDa ho). */
  send(data) {
    this.sent.push(data);
    this.peer?.onmessage?.({ data });
  }

  /** Channel band. */
  close() {
    this.closed = true;
    this.readyState = "closed";
  }
}

/** Fake transceiver: sender ka track aur receiver ka kind. */
class FakeTransceiver {
  constructor(trackOrKind, direction = "sendrecv", mid = null) {
    this.mid = mid;
    const kind =
      typeof trackOrKind === "string" ? trackOrKind : trackOrKind.kind;
    this.direction = direction;
    this.receiver = {
      track: new FakeTrack(kind, `remote-${kind}`),
      audioLevel: 0,
      // Speaking detection: browser ki tarah SSRC audioLevel (0..1)
      getSynchronizationSources() {
        return [{ audioLevel: this.audioLevel }];
      },
    };
    this.sender = {
      track: typeof trackOrKind === "string" ? null : trackOrKind,
      replaced: [],
      replaceTrack(track) {
        this.track = track;
        this.replaced.push(track);
        return Promise.resolve();
      },
    };
  }
}

/** Fake RTCPeerConnection: offer/answer/ICE calls record karta hai. */
export class FakePeerConnection {
  constructor(config) {
    this.config = config;
    this.transceivers = [];
    this.channels = [];
    this.localDescription = null;
    this.remoteDescription = null;
    this.addedCandidates = [];
    this.connectionState = "new";
    this.closed = false;
    this.onicecandidate = null;
    this.ontrack = null;
    this.onconnectionstatechange = null;
    this.ondatachannel = null;
  }

  /** Transceiver jodta hai (track ya kind). */
  addTransceiver(trackOrKind, init = {}) {
    const t = new FakeTransceiver(
      trackOrKind,
      init.direction,
      String(this.transceivers.length),
    );
    this.transceivers.push(t);
    return t;
  }

  /** Saare transceivers. */
  getTransceivers() {
    return this.transceivers;
  }

  /** Chat data channel. */
  createDataChannel(label) {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }

  /** Fake offer. */
  async createOffer() {
    return { type: "offer", sdp: "v=0 fake-offer" };
  }

  /** Fake answer. */
  async createAnswer() {
    return { type: "answer", sdp: "v=0 fake-answer" };
  }

  /** Local description save. */
  async setLocalDescription(description) {
    this.localDescription = description;
  }

  /** Remote description save; offer aaye to answerer ke transceivers ban jate hain (jaise browser). */
  async setRemoteDescription(description) {
    this.remoteDescription = description;
    if (description.type === "offer" && this.transceivers.length === 0) {
      // Offer ki m-lines: audio, camera video, screen video (mids 0, 1, 2)
      this.transceivers.push(new FakeTransceiver("audio", "recvonly", "0"));
      this.transceivers.push(new FakeTransceiver("video", "recvonly", "1"));
      this.transceivers.push(new FakeTransceiver("video", "recvonly", "2"));
    }
  }

  /** ICE candidate record. */
  async addIceCandidate(candidate) {
    this.addedCandidates.push(candidate);
  }

  /** Connection band. */
  close() {
    this.closed = true;
    this.connectionState = "closed";
  }

  /** Test helper: connection state badalna. */
  setState(state) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }

  /** Test helper: remote track aana (transceiver diya ho to us m-line par, browser jaisa). */
  receiveTrack(track, transceiver) {
    this.ontrack?.({ track, streams: [], transceiver });
  }
}

/** Fake WebSocket: bheje gaye messages record; server ki taraf se message/close test chalata hai. */
export class FakeSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closedWith = null;
  }

  /** Socket khulna (server ne accept kiya). */
  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  /** Client ka bheja message. */
  send(data) {
    this.sent.push(JSON.parse(data));
  }

  /** Server se message aana. */
  receive(message) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  /** Client socket band karta hai. */
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
    this.onclose?.({ code });
  }

  /** Server socket band karta hai (jaise 4410 ya network drop 1006). */
  serverClose(code) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

/** Client factories jo banaye gaye fakes ko yaad rakhti hain. */
export function fakeFactories() {
  const created = { sockets: [], pcs: [], streams: [] };
  return {
    created,
    createSocket: (url) => {
      const s = new FakeSocket(url);
      created.sockets.push(s);
      return s;
    },
    createPeerConnection: (config) => {
      const pc = new FakePeerConnection(config);
      created.pcs.push(pc);
      return pc;
    },
    createMediaStream: () => {
      const s = new FakeStream();
      created.streams.push(s);
      return s;
    },
  };
}

/** Microtasks (async offer/answer) khatam hone ka intezar. */
export async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}
