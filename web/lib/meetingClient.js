// M-04 meeting client (TBD-04): FastAPI WebSocket signaling + mesh WebRTC (max 6 participants).
// FR-014 join, FR-015 camera/mic/screen share, FR-016 participant list, chat over data channels, errors.
// WebSocket aur RTCPeerConnection factories inject hoti hain takay tests mein fakes chal sakein.
import { API_URL } from "./config";

export const MAX_CHAT_CHARS = 1000;
const CONNECTION_LOST =
  "Connection to the meeting was lost. Check your internet and rejoin.";

// Server ke close codes (backend app/services/signaling.py CLOSE_CODES) ke saaf messages (FR-014, UC-10)
const CLOSE_MESSAGES = {
  4401: "Your session expired. Please sign in again.",
  4403: "You were removed from this meeting.",
  4404: "This meeting link is not valid. Check the link and try again.",
  4409: "You joined this meeting from another tab.",
  4410: "This meeting has ended.",
  4429: "This meeting is full. Please try again later.",
};

/** API_URL (http/https) se signaling WebSocket ka URL (ws/wss). */
export function signalingUrl(link, apiUrl = API_URL) {
  return `${apiUrl.replace(/^http/, "ws")}/ws/meetings/${encodeURIComponent(link)}`;
}

/** Backend ke ice-servers jawab ko RTCPeerConnection config mein badalta hai (null fields hata kar). */
export function toRtcConfig(iceResponse) {
  const iceServers = (iceResponse?.ice_servers || []).map((s) => {
    const server = { urls: s.urls };
    if (s.username) server.username = s.username;
    if (s.credential) server.credential = s.credential;
    return server;
  });
  return { iceServers };
}

/** Browser ke asli factories (jsdom/tests mein inject hote hain). */
function browserFactories() {
  return {
    createSocket: (url) => new WebSocket(url),
    createPeerConnection: (config) => new RTCPeerConnection(config),
    createMediaStream: () => new MediaStream(),
  };
}

/**
 * Ek meeting session. `onUpdate(snapshot)` har tabdeeli par call hota hai:
 * { status: connecting|joined|closed, selfId, participants, remoteStreams, messages, error, peerErrors,
 *   micOn, cameraOn, sharing }
 */
export class MeetingClient {
  constructor({
    link,
    token,
    rtcConfig = { iceServers: [] },
    localStream = null,
    onUpdate = () => {},
    apiUrl = API_URL,
    ...factories
  }) {
    this.link = link;
    this.token = token;
    this.rtcConfig = rtcConfig;
    this.localStream = localStream;
    this.onUpdate = onUpdate;
    this.apiUrl = apiUrl;
    this.f = { ...browserFactories(), ...factories };
    this.peers = new Map(); // peer_id -> { info, pc, channel, pendingCandidates, stream }
    this.screenStream = null;
    this.leaving = false;
    this.state = {
      status: "connecting",
      selfId: null,
      self: null,
      participants: [],
      remoteStreams: {},
      messages: [],
      error: null,
      peerErrors: {},
      micOn: this.trackEnabled("audio"),
      cameraOn: this.trackEnabled("video"),
      sharing: false,
    };
  }

  /** Local stream mein us kind ka track on hai ya nahi (controls asli state dikhate hain, FR-015). */
  trackEnabled(kind) {
    const tracks = this.localTracks(kind);
    return tracks.length > 0 && tracks.every((t) => t.enabled);
  }

  /** Local stream ke us kind ke tracks. */
  localTracks(kind) {
    if (!this.localStream) return [];
    return kind === "audio"
      ? this.localStream.getAudioTracks()
      : this.localStream.getVideoTracks();
  }

  /** Is waqt bhejne wala track: video ke liye screen share chal raha ho to screen track. */
  outgoingTrack(kind) {
    if (kind === "video" && this.screenStream) {
      return this.screenStream.getVideoTracks()[0] || null;
    }
    return this.localTracks(kind)[0] || null;
  }

  /** State badal kar UI ko naya snapshot deta hai. */
  update(patch) {
    this.state = { ...this.state, ...patch };
    this.onUpdate(this.state);
  }

  /** Signaling se judta hai; pehla message JWT hota hai (URL mein token nahi, logs se bachao). */
  connect() {
    const ws = this.f.createSocket(signalingUrl(this.link, this.apiUrl));
    this.ws = ws;
    ws.onopen = () => this.send({ type: "auth", token: this.token });
    ws.onmessage = (event) => this.handleMessage(event.data);
    ws.onclose = (event) => this.handleClose(event);
    ws.onerror = () => {};
    this.update({ status: "connecting" });
  }

  /** Signaling message bhejta hai (socket khula ho to). */
  send(message) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(message));
    }
  }

  /** Server ka har message. */
  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.type === "welcome") {
      this.update({
        status: "joined",
        selfId: message.peer_id,
        self: message.you,
        participants: [message.you, ...message.peers],
      });
      // Naya aane wala har maujooda peer ko offer bhejta hai (glare se bachao, TBD-04)
      message.peers.forEach((peer) => this.startCall(peer));
    } else if (message.type === "peer_joined") {
      this.addPeer(message.peer, false);
      this.update({
        participants: [
          ...this.state.participants.filter(
            (p) => p.peer_id !== message.peer.peer_id,
          ),
          message.peer,
        ],
      });
    } else if (message.type === "peer_left") {
      this.closePeer(message.peer_id);
    } else if (message.type === "peer_removed") {
      this.handleRemoved(message.peer_id);
    } else if (message.type === "signal") {
      this.handleSignal(message.from, message.data);
    } else if (message.type === "error") {
      // Fatal error ke baad server socket band karta hai; close handler yahi message dikhata hai.
      // Baqi (jaise peer_not_found jab koi beech mein chala gaya) chhote, khud theek hone wale hain.
      if (closeCodeFor(message.code)) {
        this.serverError = { code: message.code, message: message.message };
      }
    }
  }

  /**
   * Host ne kisi ko remove kiya (FR-017, BR-06; server `{"type": "peer_removed", "peer_id"}` bhejta hai).
   * Baqi sab: us user ka RTCPeerConnection, chat channel aur tile band (mesh teardown).
   * Removed user khud: saare peer connections band, camera/mic/screen tracks stop, socket band.
   */
  handleRemoved(peerId) {
    if (!peerId) return;
    if (peerId !== this.state.selfId) {
      this.closePeer(peerId);
      return;
    }
    this.removed = true;
    this.closeAllPeers();
    this.stopLocalTracks();
    if (this.ws && this.ws.readyState <= 1) this.ws.close(1000);
    this.update({
      status: "closed",
      error: { code: "meeting_removed", message: CLOSE_MESSAGES[4403] },
    });
  }

  /** Socket band: apni marzi (leave) ke ilawa har band hona saaf error dikhata hai (FR-016). */
  handleClose(event) {
    this.closeAllPeers();
    if (this.removed) return; // removal ka message pehle hi dikh chuka
    if (this.leaving) {
      this.update({ status: "closed" });
      return;
    }
    const message =
      this.serverError?.message ||
      CLOSE_MESSAGES[event?.code] ||
      CONNECTION_LOST;
    const code = this.serverError?.code || "connection_lost";
    this.stopLocalTracks();
    this.update({ status: "closed", error: { code, message } });
  }

  /** Ek peer ke liye RTCPeerConnection banata hai (initiator = offer bhejne wala). */
  addPeer(info, initiator) {
    const existing = this.peers.get(info.peer_id);
    if (existing) return existing;
    const pc = this.f.createPeerConnection(this.rtcConfig);
    const peer = {
      info,
      pc,
      channel: null,
      pendingCandidates: [],
      stream: null,
    };
    this.peers.set(info.peer_id, peer);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const candidate =
          typeof event.candidate.toJSON === "function"
            ? event.candidate.toJSON()
            : event.candidate;
        this.send({ type: "signal", to: info.peer_id, data: { candidate } });
      }
    };
    pc.ontrack = (event) => this.handleTrack(info.peer_id, event);
    pc.onconnectionstatechange = () => this.handleConnectionState(info.peer_id);
    pc.ondatachannel = (event) =>
      this.attachChannel(info.peer_id, event.channel);

    if (initiator) {
      // Har kind ka transceiver: camera/mic na ho (listen-only, UC-10 3a) tab bhi baad mein screen share
      // replaceTrack se chal jaye, dobara negotiation ke baghair
      for (const kind of ["audio", "video"]) {
        pc.addTransceiver(this.outgoingTrack(kind) || kind, {
          direction: "sendrecv",
        });
      }
      this.attachChannel(info.peer_id, pc.createDataChannel("chat"));
    }
    return peer;
  }

  /** Naye peer ko offer bhejta hai. */
  async startCall(info) {
    const peer = this.addPeer(info, true);
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      this.send({
        type: "signal",
        to: info.peer_id,
        data: { sdp: descriptionJson(peer.pc.localDescription || offer) },
      });
    } catch {
      this.markPeerError(info.peer_id);
    }
  }

  /** Offer/answer/ICE candidate jo doosre peer ne bheja. */
  async handleSignal(fromId, data) {
    if (!data || typeof data !== "object") return;
    let peer = this.peers.get(fromId);
    if (!peer) {
      const info = this.state.participants.find((p) => p.peer_id === fromId);
      if (!info) return;
      peer = this.addPeer(info, false);
    }
    const { pc } = peer;
    try {
      if (data.sdp?.type === "offer") {
        await pc.setRemoteDescription(data.sdp);
        this.attachLocalTracks(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.send({
          type: "signal",
          to: fromId,
          data: { sdp: descriptionJson(pc.localDescription || answer) },
        });
        await this.flushCandidates(peer);
      } else if (data.sdp?.type === "answer") {
        await pc.setRemoteDescription(data.sdp);
        await this.flushCandidates(peer);
      } else if (data.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate);
        } else {
          peer.pendingCandidates.push(data.candidate);
        }
      }
    } catch {
      this.markPeerError(fromId);
    }
  }

  /** Answer dene wala offer ke transceivers par apne tracks lagata hai. */
  attachLocalTracks(pc) {
    for (const transceiver of pc.getTransceivers()) {
      const kind = transceiver.receiver?.track?.kind;
      const track = kind ? this.outgoingTrack(kind) : null;
      if (track) transceiver.sender.replaceTrack(track);
      transceiver.direction = "sendrecv";
    }
  }

  /** Remote description aane se pehle aaye ICE candidates ab lagata hai. */
  async flushCandidates(peer) {
    const pending = peer.pendingCandidates.splice(0);
    for (const candidate of pending) {
      await peer.pc.addIceCandidate(candidate);
    }
  }

  /** Remote track ko peer ki stream mein jodta hai (tile dikhane ke liye). */
  handleTrack(peerId, event) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (!peer.stream) peer.stream = this.f.createMediaStream();
    if (!peer.stream.getTracks().includes(event.track)) {
      peer.stream.addTrack(event.track);
    }
    this.update({
      remoteStreams: { ...this.state.remoteStreams, [peerId]: peer.stream },
    });
  }

  /** Peer connection fail ho to us participant par error (FR-016: peer connection failed). */
  handleConnectionState(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const state = peer.pc.connectionState;
    if (state === "failed") {
      this.markPeerError(peerId);
    } else if (state === "connected" && this.state.peerErrors[peerId]) {
      const peerErrors = { ...this.state.peerErrors };
      delete peerErrors[peerId];
      this.update({ peerErrors });
    }
  }

  /** Participant ke saath media connection nahi ban saka. */
  markPeerError(peerId) {
    const name = this.peers.get(peerId)?.info?.name || "a participant";
    this.update({
      peerErrors: {
        ...this.state.peerErrors,
        [peerId]: `Could not connect audio/video with ${name}. Their network may block direct connections.`,
      },
    });
  }

  /** Chat data channel (FR-016): sirf maujooda participants ke darmiyan, server se nahi guzarta. */
  attachChannel(peerId, channel) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.channel = channel;
    channel.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data?.type !== "chat" || typeof data.text !== "string") return;
      const text = data.text.trim().slice(0, MAX_CHAT_CHARS);
      if (!text) return;
      this.update({
        messages: [
          ...this.state.messages,
          {
            id: `${peerId}-${Date.now()}-${this.state.messages.length}`,
            from: peerId,
            name: peer.info.name,
            text,
            mine: false,
          },
        ],
      });
    };
  }

  /** Chat message sab khule channels par bhejta hai; kitne logon tak pohncha wo wapas deta hai. */
  sendChat(rawText) {
    const text = String(rawText || "")
      .trim()
      .slice(0, MAX_CHAT_CHARS);
    if (!text) return 0;
    let delivered = 0;
    for (const peer of this.peers.values()) {
      if (peer.channel && peer.channel.readyState === "open") {
        peer.channel.send(JSON.stringify({ type: "chat", text }));
        delivered += 1;
      }
    }
    this.update({
      messages: [
        ...this.state.messages,
        {
          id: `me-${Date.now()}-${this.state.messages.length}`,
          from: this.state.selfId,
          name: "You",
          text,
          mine: true,
        },
      ],
    });
    return delivered;
  }

  /** Mic mute/unmute (FR-015); track na ho to kuch nahi. */
  setMicEnabled(on) {
    this.localTracks("audio").forEach((t) => {
      t.enabled = on;
    });
    this.update({ micOn: this.trackEnabled("audio") });
  }

  /** Camera on/off (FR-015). */
  setCameraEnabled(on) {
    this.localTracks("video").forEach((t) => {
      t.enabled = on;
    });
    this.update({ cameraOn: this.trackEnabled("video") });
  }

  /** Har peer ke video sender par track badalta hai (screen share shuru/khatam). */
  replaceVideoTrack(track) {
    for (const { pc } of this.peers.values()) {
      for (const transceiver of pc.getTransceivers()) {
        const kind =
          transceiver.receiver?.track?.kind || transceiver.sender?.track?.kind;
        if (kind === "video") transceiver.sender.replaceTrack(track);
      }
    }
  }

  /** Screen share shuru (FR-015); browser ka apna "Stop sharing" bhi stopScreenShare chalata hai. */
  startScreenShare(displayStream) {
    const track = displayStream.getVideoTracks()[0];
    if (!track) return;
    if (this.screenStream) this.stopScreenShare();
    this.screenStream = displayStream;
    track.onended = () => this.stopScreenShare();
    this.replaceVideoTrack(track);
    this.update({ sharing: true });
  }

  /** Screen share band: screen ke tracks stop aur stream chhod di jati hai, camera wapas (FR-015). */
  stopScreenShare() {
    if (!this.screenStream) return;
    const stream = this.screenStream;
    this.screenStream = null;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.replaceVideoTrack(this.localTracks("video")[0] || null);
    this.update({ sharing: false });
  }

  /** Ek peer ka connection, channel aur stream band (peer_left; host removal mein bhi yahi, FR-017). */
  closePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (peer) {
      this.peers.delete(peerId);
      try {
        peer.channel?.close();
      } catch {
        // pehle hi band
      }
      peer.pc.close();
    }
    const remoteStreams = { ...this.state.remoteStreams };
    delete remoteStreams[peerId];
    const peerErrors = { ...this.state.peerErrors };
    delete peerErrors[peerId];
    this.update({
      participants: this.state.participants.filter((p) => p.peer_id !== peerId),
      remoteStreams,
      peerErrors,
    });
  }

  /** Saare peer connections band. */
  closeAllPeers() {
    for (const peerId of [...this.peers.keys()]) this.closePeer(peerId);
  }

  /** Camera, mic aur screen ke saare local tracks stop (device ki light band ho jaye). */
  stopLocalTracks() {
    this.stopScreenShare();
    this.localStream?.getTracks().forEach((t) => t.stop());
  }

  /** Meeting chhodna: peers, socket aur local media sab band. */
  leave() {
    this.leaving = true;
    this.closeAllPeers();
    this.stopLocalTracks();
    if (this.ws && this.ws.readyState <= 1) this.ws.close(1000);
    this.update({ status: "closed" });
  }
}

/** Server error code ka close code (CLOSE_MESSAGES mein dekhne ke liye). */
function closeCodeFor(code) {
  return {
    unauthorized: 4401,
    meeting_removed: 4403,
    meeting_not_found: 4404,
    replaced: 4409,
    meeting_ended: 4410,
    meeting_full: 4429,
  }[code];
}

/** RTCSessionDescription ko saada {type, sdp} object banata hai. */
function descriptionJson(description) {
  return { type: description.type, sdp: description.sdp };
}
