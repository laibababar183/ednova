// M-04 meeting client (TBD-04): FastAPI WebSocket signaling + mesh WebRTC (max 6 participants).
// FR-014 join, FR-015 camera/mic/screen share, FR-016 participant list, chat over data channels, errors.
// Waiting room (SRS se addition, user ki manzoori se): host admit kare tab tak sirf "waiting" halat; ICE
// servers admit ke baad hi laaye jate hain (server us se pehle 403 deta hai).
// WebSocket aur RTCPeerConnection factories inject hoti hain takay tests mein fakes chal sakein.
import { API_URL } from "./config";

export const MAX_CHAT_CHARS = 1000;
// Bolne wale ki highlight: remote SSRC audioLevel (0..1) aur local analyser RMS ki hadd
export const SPEAKING_LEVEL = 0.04;
export const SCREEN_UNSUPPORTED =
  "Screen sharing is not supported on this device.";
const CONNECTION_LOST =
  "Connection to the meeting was lost. Check your internet and rejoin.";
const ADMIT_FAILED = "Could not join the meeting. Please try again.";

// Server ke close codes (backend app/services/signaling.py CLOSE_CODES) ke saaf messages (FR-014, UC-10)
const CLOSE_MESSAGES = {
  4401: "Your session expired. Please sign in again.",
  4403: "You were removed from this meeting.",
  4404: "This meeting link is not valid. Check the link and try again.",
  4406: "The host didn't let you in.",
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
    createMediaStream: (tracks = []) => new MediaStream(tracks),
    createAudioContext:
      typeof AudioContext !== "undefined" ? () => new AudioContext() : null,
    now: () => Date.now(),
  };
}

/**
 * Ek meeting session. `onUpdate(snapshot)` har tabdeeli par call hota hai:
 * { status: connecting|joined|closed, selfId, participants, remoteStreams, remoteScreens, peerMedia,
 *   speaking, messages, error, peerErrors, micOn, cameraOn, sharing, screenStream, selfCapture }
 * `selfCapture`: presenter isi meeting tab ko share kar raha hai (preview ki jagah card, FR-015).
 * `mutedByHostCount`: host ne kitni dafa mera mic band karwaya (har nayi dafa room notice dikhata hai, FR-017).
 * Kai log ek saath share kar sakte hain; stage par sab se nayi share aati hai. Is liye har share ka shuru
 * hone ka waqt rakha jata hai: apna `screenStartedAt`, aur remote ka `peerMedia[id].screenStartedAt`.
 * Message mein `screen.age` (share kitni der se chal rahi, ms) jata hai; lene wala apni ghari par
 * `abhi - age` nikalta hai, takay alag devices ki ghariyon ka farq aur late join tarteeb na bigaaden.
 * Har connection mein teen transceivers (m-line order): audio, camera video, screen video. Screen ka apna
 * transceiver hai takay present karte waqt camera bhi chalta rahe aur dobara negotiation na ho.
 * Mic/camera aur screen share ki halat maujooda `signal` relay se jati hai: data.media =
 * { mic, camera, screen: { on, mid, age } } (server sender ka peer_id khud lagata hai; backend nahi badla).
 */
/**
 * Kya ye screen-share track isi meeting tab ka hai? (FR-015: mirror-in-mirror se bachao.) Room khulte
 * waqt tab apna random capture handle set karta hai (Capture Handle API); shared track ka handle wahi ho
 * to presenter isi tab ko share kar raha hai. API na ho to false (preview dikhta hai).
 */
export function isSelfCapture(track, handle) {
  if (!handle || typeof track?.getCaptureHandle !== "function") return false;
  return track.getCaptureHandle()?.handle === handle;
}

export class MeetingClient {
  constructor({
    link,
    token,
    rtcConfig = { iceServers: [] },
    loadRtcConfig = null,
    localStream = null,
    captureHandle = null,
    onUpdate = () => {},
    apiUrl = API_URL,
    ...factories
  }) {
    this.link = link;
    this.token = token;
    // null = abhi ICE servers nahi (waiting room); admit ke baad loadRtcConfig() se aate hain
    this.rtcConfig = rtcConfig;
    this.loadRtcConfig = loadRtcConfig;
    this.held = null; // ICE aane tak server ke messages yahan rukte hain
    this.localStream = localStream;
    this.captureHandle = captureHandle;
    this.onUpdate = onUpdate;
    this.apiUrl = apiUrl;
    this.f = { ...browserFactories(), ...factories };
    this.peers = new Map(); // peer_id -> { info, pc, channel, pendingCandidates, stream, screen }
    this.screenStream = null;
    this.leaving = false;
    this.state = {
      status: "connecting",
      selfId: null,
      self: null,
      participants: [],
      remoteStreams: {},
      remoteScreens: {},
      peerMedia: {},
      speaking: {},
      messages: [],
      error: null,
      peerErrors: {},
      micOn: this.trackEnabled("audio"),
      cameraOn: this.trackEnabled("video"),
      sharing: false,
      screenStream: null,
      selfCapture: false,
      screenStartedAt: null,
      mutedByHostCount: 0,
      waiting: [], // sirf host ko: waiting room mein kaun hai [{ user_id, name }]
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

  /** Transceiver ka kaam m-line order se: "audio", pehla video "camera", doosra video "screen". */
  slotOf(pc, transceiver) {
    const kind = transceiver?.receiver?.track?.kind;
    if (kind === "audio") return "audio";
    const videos = pc
      .getTransceivers()
      .filter((t) => t.receiver?.track?.kind === "video");
    return videos.indexOf(transceiver) >= 1 ? "screen" : "camera";
  }

  /** Us slot par bhejne wala local track (na ho to null). */
  slotTrack(slot) {
    if (slot === "screen")
      return this.screenStream?.getVideoTracks()[0] || null;
    return this.localTracks(slot === "audio" ? "audio" : "video")[0] || null;
  }

  /** Is connection mein screen wale transceiver ka mid (signaling message mein jata hai). */
  screenMid(pc) {
    const t = pc.getTransceivers().find((x) => this.slotOf(pc, x) === "screen");
    return t?.mid ?? null;
  }

  /** Apni mic/camera/screen halat (FR-015) ek peer ke liye. */
  mediaState(pc) {
    return {
      mic: this.state.micOn,
      camera: this.state.cameraOn,
      screen: {
        on: Boolean(this.screenStream),
        mid: this.screenMid(pc),
        // kitni der se share chal rahi (stage par sab se nayi share chunne ke liye)
        age: this.screenStream
          ? Math.max(0, this.f.now() - this.state.screenStartedAt)
          : null,
      },
    };
  }

  /** Ek peer ko apni media halat bhejta hai (signal relay ke zariye). */
  sendMediaState(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.send({
      type: "signal",
      to: peerId,
      data: { media: this.mediaState(peer.pc) },
    });
  }

  /** Sab peers ko apni media halat. */
  broadcastMediaState() {
    for (const peerId of this.peers.keys()) this.sendMediaState(peerId);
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

  /** Server ka har message (ICE servers aa rahe hon to tarteeb se rok kar baad mein). */
  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (this.held) {
      this.held.push(message);
      return;
    }
    if (message.type === "welcome" && !this.rtcConfig) {
      // Waiting room beech mein band hua: andar aa gaye lekin ICE servers abhi nahi, pehle laao
      this.held = [message];
      this.ensureRtcConfig().then((ok) => {
        const held = this.held || [];
        this.held = null;
        if (ok) held.forEach((m) => this.dispatch(m));
      });
      return;
    }
    this.dispatch(message);
  }

  /** Ek server message ka kaam. */
  dispatch(message) {
    if (message.type === "waiting") {
      this.update({ status: "waiting" });
    } else if (message.type === "admitted") {
      this.handleAdmitted();
    } else if (message.type === "waiting_list") {
      this.update({ waiting: message.waiting || [] });
    } else if (message.type === "welcome") {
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
    } else if (message.type === "muted_by_host") {
      this.handleMutedByHost();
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

  /**
   * ICE servers laata hai agar abhi nahi (waiting room). Na mil saken to saaf error ke saath socket band;
   * true jab RTCPeerConnection ke liye config tayyar ho.
   */
  async ensureRtcConfig() {
    if (this.rtcConfig) return true;
    try {
      this.rtcConfig = await this.loadRtcConfig();
      return true;
    } catch (err) {
      this.serverError = {
        code: err?.status === 401 ? "unauthorized" : "connection_lost",
        message: err?.status === 401 ? CLOSE_MESSAGES[4401] : ADMIT_FAILED,
      };
      if (this.ws && this.ws.readyState <= 1) this.ws.close(1000);
      return false;
    }
  }

  /** Host ne andar bulaya: ab ICE servers milte hain; laa kar server ko "ready" (phir welcome aata hai). */
  async handleAdmitted() {
    this.update({ status: "connecting" });
    if (await this.ensureRtcConfig()) this.send({ type: "ready" });
  }

  /**
   * Host ne mera mic band karwaya (FR-017, BR-06: server sirf host ki request par bhejta hai). Mic band, sab
   * ko nayi halat, aur room notice dikhata hai. User baad mein khud unmute kar sakta hai (user ka faisla).
   */
  handleMutedByHost() {
    this.setMicEnabled(false);
    this.update({ mutedByHostCount: this.state.mutedByHostCount + 1 });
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
      screen: null,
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
      // Teen transceivers (audio, camera, screen): camera/mic na ho (listen-only, UC-10 3a) tab bhi slot
      // bante hain, aur screen share replaceTrack se chalta hai, dobara negotiation ke baghair
      for (const [slot, kind] of [
        ["audio", "audio"],
        ["camera", "video"],
        ["screen", "video"],
      ]) {
        pc.addTransceiver(this.slotTrack(slot) || kind, {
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
      this.sendMediaState(info.peer_id);
    } catch {
      this.markPeerError(info.peer_id);
    }
  }

  /** Offer/answer/ICE candidate jo doosre peer ne bheja. */
  async handleSignal(fromId, data) {
    if (!data || typeof data !== "object") return;
    if (data.media && typeof data.media === "object") {
      this.applyPeerMedia(fromId, data.media);
      return;
    }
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
        // Baad mein aane wale ko bhi foran pata chale ke koi present kar raha hai
        this.sendMediaState(fromId);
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

  /** Answer dene wala offer ke transceivers (audio, camera, screen) par apne tracks lagata hai. */
  attachLocalTracks(pc) {
    for (const transceiver of pc.getTransceivers()) {
      const track = this.slotTrack(this.slotOf(pc, transceiver));
      if (track) transceiver.sender.replaceTrack(track);
      transceiver.direction = "sendrecv";
    }
  }

  /** Doosre participant ki mic/camera/screen halat (signal relay se aayi). */
  applyPeerMedia(peerId, media) {
    if (!this.state.participants.some((p) => p.peer_id === peerId)) return;
    const screen =
      media.screen && typeof media.screen === "object" ? media.screen : {};
    const on = screen.on === true;
    const before = this.state.peerMedia[peerId];
    let screenStartedAt = null;
    if (on && before?.screen && before.screenStartedAt != null) {
      // wahi share chal rahi (sirf mic/camera badla): tarteeb na badle
      screenStartedAt = before.screenStartedAt;
    } else if (on) {
      const age = Number.isFinite(screen.age) ? Math.max(0, screen.age) : 0;
      screenStartedAt = this.f.now() - age;
    }
    this.update({
      peerMedia: {
        ...this.state.peerMedia,
        [peerId]: {
          mic: media.mic !== false,
          camera: media.camera !== false,
          screen: on,
          screenMid: typeof screen.mid === "string" ? screen.mid : null,
          screenStartedAt,
        },
      },
    });
  }

  /** Remote description aane se pehle aaye ICE candidates ab lagata hai. */
  async flushCandidates(peer) {
    const pending = peer.pendingCandidates.splice(0);
    for (const candidate of pending) {
      await peer.pc.addIceCandidate(candidate);
    }
  }

  /**
   * Remote track: screen wale transceiver ka track alag "screen" stream mein (stage ke liye), baqi
   * (audio + camera) participant ki tile wali stream mein.
   */
  handleTrack(peerId, event) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const transceiver =
      event.transceiver ||
      peer.pc.getTransceivers().find((t) => t.receiver?.track === event.track);
    const announcedMid = this.state.peerMedia[peerId]?.screenMid;
    const isScreen =
      event.track.kind === "video" &&
      transceiver &&
      ((announcedMid && transceiver.mid === announcedMid) ||
        this.slotOf(peer.pc, transceiver) === "screen");
    const key = isScreen ? "screen" : "stream";
    if (!peer[key]) peer[key] = this.f.createMediaStream();
    if (!peer[key].getTracks().includes(event.track))
      peer[key].addTrack(event.track);
    if (isScreen) {
      this.update({
        remoteScreens: { ...this.state.remoteScreens, [peerId]: peer.screen },
      });
    } else {
      this.update({
        remoteStreams: { ...this.state.remoteStreams, [peerId]: peer.stream },
      });
    }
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
    this.broadcastMediaState();
  }

  /** Camera on/off (FR-015). */
  setCameraEnabled(on) {
    this.localTracks("video").forEach((t) => {
      t.enabled = on;
    });
    this.update({ cameraOn: this.trackEnabled("video") });
    this.broadcastMediaState();
  }

  /** Har peer ke screen transceiver par track lagata/hatata hai (camera wala nahi chhoota). */
  replaceScreenTrack(track) {
    for (const { pc } of this.peers.values()) {
      for (const transceiver of pc.getTransceivers()) {
        if (this.slotOf(pc, transceiver) === "screen") {
          transceiver.sender.replaceTrack(track);
        }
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
    // Share ke dauran "share this tab instead" se surface badle to dobara check
    track.oncapturehandlechange = () =>
      this.update({ selfCapture: isSelfCapture(track, this.captureHandle) });
    this.replaceScreenTrack(track);
    this.update({
      sharing: true,
      screenStream: displayStream,
      screenStartedAt: this.f.now(),
      selfCapture: isSelfCapture(track, this.captureHandle),
    });
    this.broadcastMediaState();
  }

  /** Screen share band: screen ke tracks stop, stream chhod di jati hai, sab ko "stop" ka message (FR-015). */
  stopScreenShare() {
    if (!this.screenStream) return;
    const stream = this.screenStream;
    this.screenStream = null;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.oncapturehandlechange = null;
      t.stop();
    });
    this.replaceScreenTrack(null);
    this.update({
      sharing: false,
      screenStream: null,
      selfCapture: false,
      screenStartedAt: null,
    });
    this.broadcastMediaState();
  }

  /**
   * Bolne wale ki pehchaan (tile highlight): remote audio receivers ka SSRC audioLevel, aur apni awaz ke
   * liye Web Audio analyser (dono na milein to highlight nahi). Room har ~300ms par chalata hai.
   */
  pollSpeaking() {
    const speaking = {};
    for (const [peerId, peer] of this.peers) {
      if (this.state.peerMedia[peerId]?.mic === false) continue;
      for (const t of peer.pc.getTransceivers()) {
        const receiver = t.receiver;
        if (
          receiver?.track?.kind !== "audio" ||
          typeof receiver.getSynchronizationSources !== "function"
        ) {
          continue;
        }
        const levels = receiver
          .getSynchronizationSources()
          .map((src) => src.audioLevel || 0);
        if (Math.max(0, ...levels) > SPEAKING_LEVEL) speaking[peerId] = true;
      }
    }
    if (this.state.micOn && this.localAudioLevel() > SPEAKING_LEVEL) {
      speaking.self = true;
    }
    const same =
      Object.keys(speaking).sort().join() ===
      Object.keys(this.state.speaking).sort().join();
    if (!same) this.update({ speaking });
  }

  /** Apne mic ki awaz (RMS 0..1) analyser se; analyser na ban sake to 0. */
  localAudioLevel() {
    const track = this.localTracks("audio")[0];
    if (!track || !this.f.createAudioContext) return 0;
    try {
      if (!this.analyser) {
        this.audioContext = this.f.createAudioContext();
        const source = this.audioContext.createMediaStreamSource(
          this.f.createMediaStream([track]),
        );
        this.analyser = this.audioContext.createAnalyser();
        this.analyser.fftSize = 512;
        source.connect(this.analyser);
        this.levelBuffer = new Uint8Array(this.analyser.fftSize);
      }
      this.analyser.getByteTimeDomainData(this.levelBuffer);
      let sum = 0;
      for (const v of this.levelBuffer) sum += ((v - 128) / 128) ** 2;
      return Math.sqrt(sum / this.levelBuffer.length);
    } catch {
      this.f.createAudioContext = null; // dobara koshish nahi
      return 0;
    }
  }

  /** Speaking detection shuru (room join ke baad). */
  startSpeakingDetection(intervalMs = 300) {
    this.stopSpeakingDetection();
    this.speakingTimer = setInterval(() => this.pollSpeaking(), intervalMs);
  }

  /** Speaking detection aur audio context band. */
  stopSpeakingDetection() {
    if (this.speakingTimer) clearInterval(this.speakingTimer);
    this.speakingTimer = null;
    if (this.audioContext) {
      this.audioContext.close?.();
      this.audioContext = null;
      this.analyser = null;
    }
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
    const without = (map) => {
      const copy = { ...map };
      delete copy[peerId];
      return copy;
    };
    this.update({
      participants: this.state.participants.filter((p) => p.peer_id !== peerId),
      remoteStreams: without(this.state.remoteStreams),
      remoteScreens: without(this.state.remoteScreens),
      peerMedia: without(this.state.peerMedia),
      speaking: without(this.state.speaking),
      peerErrors: without(this.state.peerErrors),
    });
  }

  /** Saare peer connections band. */
  closeAllPeers() {
    for (const peerId of [...this.peers.keys()]) this.closePeer(peerId);
  }

  /** Camera, mic aur screen ke saare local tracks stop (device ki light band ho jaye). */
  stopLocalTracks() {
    this.stopSpeakingDetection();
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
    admission_denied: 4406,
    replaced: 4409,
    meeting_ended: 4410,
    meeting_full: 4429,
  }[code];
}

/** RTCSessionDescription ko saada {type, sdp} object banata hai. */
function descriptionJson(description) {
  return { type: description.type, sdp: description.sdp };
}
