"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api";
import { getToken } from "@/lib/auth";
import ConfirmDialog from "@/components/ConfirmDialog";
import Icon from "@/components/meeting/Icon";
import MeetingTile, {
  ScreenStage,
  ShareTile,
} from "@/components/meeting/MeetingTile";
import {
  activeShares,
  gridClass,
  initialOf,
  pickStage,
  pinFor,
} from "@/components/meeting/layout";
import {
  MAX_CHAT_CHARS,
  MeetingClient,
  SCREEN_UNSUPPORTED,
  toRtcConfig,
} from "@/lib/meetingClient";
import { rememberReturnTo } from "@/lib/returnTo";

// UC-10 3a: camera/mic na milne ki wajah ke saath listen-only join
const MEDIA_NOTICES = {
  blocked:
    "Camera and microphone access was blocked, so you joined with chat and listen-only audio. To talk, allow the camera and microphone for this site in the browser's address bar, then rejoin.",
  missing:
    "No camera or microphone was found, so you joined with chat and listen-only audio.",
  busy: "Your camera or microphone is being used by another app, so you joined with chat and listen-only audio.",
  insecure:
    "Camera and microphone need a secure (HTTPS) page, so you joined with chat and listen-only audio.",
  failed:
    "Your camera and microphone could not be started, so you joined with chat and listen-only audio.",
  audioOnly:
    "No camera was available, so you joined with your microphone only.",
};

/** Browser ke asli media/WebRTC functions (tests apne fakes dete hain). */
function browserDeps() {
  const devices =
    typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  return {
    getUserMedia: devices?.getUserMedia ? (c) => devices.getUserMedia(c) : null,
    getDisplayMedia: devices?.getDisplayMedia
      ? (c) => devices.getDisplayMedia(c)
      : null,
    // Capture Handle API (Chrome): isi tab ka share pehchanne ke liye; na ho to null
    setCaptureHandleConfig: devices?.setCaptureHandleConfig
      ? (c) => devices.setCaptureHandleConfig(c)
      : null,
  };
}

/** getUserMedia ki error ko notice ki qism mein badalta hai. */
function mediaProblem(err) {
  if (err?.name === "NotAllowedError" || err?.name === "SecurityError")
    return "blocked";
  if (err?.name === "NotFoundError" || err?.name === "OverconstrainedError")
    return "missing";
  if (err?.name === "NotReadableError") return "busy";
  return "failed";
}

/**
 * Camera + mic maangta hai; camera na ho to sirf mic; kuch na mile to listen-only (UC-10 3a).
 * Returns { stream, notice }.
 */
export async function getLocalMedia(getUserMedia) {
  if (!getUserMedia) return { stream: null, notice: MEDIA_NOTICES.insecure };
  try {
    return {
      stream: await getUserMedia({ audio: true, video: true }),
      notice: null,
    };
  } catch (err) {
    const problem = mediaProblem(err);
    if (problem === "blocked")
      return { stream: null, notice: MEDIA_NOTICES.blocked };
    try {
      const stream = await getUserMedia({ audio: true, video: false });
      return { stream, notice: MEDIA_NOTICES.audioOnly };
    } catch (audioErr) {
      return { stream: null, notice: MEDIA_NOTICES[mediaProblem(audioErr)] };
    }
  }
}

/** Seconds ko m:ss ya h:mm:ss banata hai (session timer, FR-016). */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// Screen share (FR-015): mobile par API nahi hoti; deny/cancel par wajah
const SHARE_DENIED =
  "Screen sharing was blocked or cancelled. To present, choose what to share and allow it when the browser asks.";
const SHARE_FAILED = "Screen sharing could not be started. Please try again.";

// Host controls (FR-017, BR-06): server check karta hai; yahan sirf saaf messages
const MUTED_BY_HOST =
  "The host muted your microphone. You can unmute when you need to speak.";
const HOST_ACTION_FAILED = "That didn't work. Please try again.";

/** Server ke started_at se chalta hua timer (FR-016). */
function MeetingTimer({ startedAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!startedAt) return null;
  const seconds = (now - new Date(startedAt).getTime()) / 1000;
  return (
    <span className="meet-timer" aria-label="Meeting time">
      {formatDuration(seconds)}
    </span>
  );
}

/**
 * Gol icon button (bottom bar): tooltip, aria-label, toggle ho to aria-pressed; focus ring ui.css se
 * (NFR-12). `variant`: "off" (laal, jaise mic band), "active" (khula panel / present).
 */
function IconButton({
  label,
  tooltip = label,
  icon,
  onClick,
  pressed,
  disabled = false,
  variant = "",
  badge,
  className = "",
  children,
}) {
  return (
    <button
      type="button"
      className={`meet-btn ${variant} ${className}`.trim()}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
      {children}
      {badge !== undefined && (
        <span className="meet-badge" aria-hidden="true">
          {badge}
        </span>
      )}
      <span className="meet-tooltip" aria-hidden="true">
        {tooltip}
      </span>
    </button>
  );
}

/** Dark room ke beech mein ek card (lobby, sign in, errors, left). */
function CenterCard({ children }) {
  return (
    <div className="meet-center">
      <div className="card meet-card stack">{children}</div>
    </div>
  );
}

/**
 * Meeting room (M-04): link check (FR-014), lobby, join with camera/mic or listen-only (UC-10 3a),
 * Google Meet jaisa stage (adaptive grid, presenter stage), bottom bar controls (FR-015), side panel
 * mein participants aur chat (FR-016), info popover mein share link (FR-013). Website ka chuna hua theme (default light, Settings se dark),
 * site header ke baghair. Share ke waqt bara stage (presenter ko bhi) aur right mein tiles ka column.
 * Kai log ek saath share kar sakte hain: stage par sab se nayi share, baqi shares column mein chhoti tiles
 * (click se sirf apni screen par swap); share karne walon ke camera tiles bhi column mein rehte hain.
 * Host controls (FR-017, BR-06): host ko people panel mein Mute/Remove aur Leave menu mein "End meeting for
 * everyone"; har action server par host check ke saath (API-12 aur remove/mute endpoints).
 * `deps` tests ke liye: { getUserMedia, getDisplayMedia, createSocket, createPeerConnection, createMediaStream }.
 */
export default function MeetingRoom({ link, onSignedOut, deps }) {
  const [phase, setPhase] = useState({ name: "loading" });
  const [meeting, setMeeting] = useState(null);
  const [room, setRoom] = useState(null);
  const [mediaNotice, setMediaNotice] = useState(null);
  const [shareNotice, setShareNotice] = useState(null);
  const [unsupportedDismissed, setUnsupportedDismissed] = useState(false);
  const [panel, setPanel] = useState(null); // null | "chat" | "people"
  // Click se stage par rakhi share (sirf meri screen par; signaling nahi jati)
  const [pin, setPin] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chatText, setChatText] = useState("");
  const [localStream, setLocalStream] = useState(null);
  // FR-017 host controls: confirm dialog ({ kind: "remove", participant } | { kind: "end" }), Leave menu
  const [confirm, setConfirm] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [leaveMenuOpen, setLeaveMenuOpen] = useState(false);
  const [hostNotice, setHostNotice] = useState(null);
  const [mutedSeen, setMutedSeen] = useState(0);
  const clientRef = useRef(null);
  const captureHandleRef = useRef(null);
  const env = { ...browserDeps(), ...deps };
  const canShare = Boolean(env.getDisplayMedia);

  /** Meeting ki maloomat (API-11): 404, 410 aur 403 ke alag saaf messages. */
  const load = useCallback(async () => {
    if (!getToken()) {
      rememberReturnTo(`/meetings/${link}`);
      setPhase({ name: "signin" });
      return null;
    }
    try {
      const data = await apiRequest(
        `/api/meetings/${encodeURIComponent(link)}`,
      );
      setMeeting(data);
      return data;
    } catch (err) {
      if (err.status === 401) {
        rememberReturnTo(`/meetings/${link}`);
        setPhase({ name: "signin" });
        return null;
      }
      setPhase({ name: "error", code: err.code, message: err.message });
      return null;
    }
  }, [link]);

  useEffect(() => {
    load().then((data) => {
      if (data) setPhase({ name: "lobby" });
    });
  }, [load]);

  // Is tab ka random capture handle (FR-015): presenter isi tab ko share kare to preview ki jagah card
  useEffect(() => {
    if (!env.setCaptureHandleConfig) return;
    const handle =
      globalThis.crypto?.randomUUID?.() ||
      `ednova-${Math.random().toString(36).slice(2)}`;
    try {
      env.setCaptureHandleConfig({
        handle,
        exposeOrigin: false,
        permittedOrigins: [window.location.origin],
      });
      captureHandleRef.current = handle;
    } catch {
      captureHandleRef.current = null;
    }
    // sirf pehli dafa (handle poori page zindagi ke liye)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Page chhorne par meeting se nikal jao (peer connections aur camera band)
  useEffect(() => () => clientRef.current?.leave(), []);

  /** ICE servers (TBD-04): server sirf members ko deta hai; waiting room mein admit se pehle 403. */
  const fetchRtcConfig = async () =>
    toRtcConfig(
      await apiRequest(`/api/meetings/${encodeURIComponent(link)}/ice-servers`),
    );

  /**
   * Join: media, ICE servers (sirf members ko), phir signaling (FR-014, UC-10). Waiting room mein ICE
   * servers abhi nahi milte (waiting_for_host): client intezar karta hai aur admit ke baad laata hai.
   */
  const join = async () => {
    setPhase({ name: "joining" });
    setMediaNotice(null);
    setShareNotice(null);
    let rtcConfig;
    try {
      rtcConfig = await fetchRtcConfig();
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      if (err.code === "waiting_for_host") {
        rtcConfig = null;
      } else {
        setPhase({ name: "error", code: err.code, message: err.message });
        return;
      }
    }
    const { stream, notice } = await getLocalMedia(env.getUserMedia);
    setLocalStream(stream);
    setMediaNotice(notice);
    const client = new MeetingClient({
      link,
      token: getToken(),
      rtcConfig,
      loadRtcConfig: fetchRtcConfig,
      localStream: stream,
      captureHandle: captureHandleRef.current,
      onUpdate: (state) => setRoom(state),
      ...(env.createSocket && { createSocket: env.createSocket }),
      ...(env.createPeerConnection && {
        createPeerConnection: env.createPeerConnection,
      }),
      ...(env.createMediaStream && {
        createMediaStream: env.createMediaStream,
      }),
    });
    clientRef.current = client;
    setRoom(client.state);
    setPhase({ name: "room" });
    client.connect();
  };

  // Join hone ke baad server se started_at (timer) dobara laao, aur bolne wale ki pehchaan shuru
  const joined = room?.status === "joined";
  useEffect(() => {
    if (!joined) return undefined;
    load();
    const client = clientRef.current;
    client?.startSpeakingDetection();
    return () => client?.stopSpeakingDetection();
  }, [joined, load]);

  /** Meeting chhorna. */
  const leave = () => {
    clientRef.current?.leave();
    clientRef.current = null;
    setLocalStream(null);
    setPanel(null);
    setInfoOpen(false);
    setPhase({ name: "left" });
  };

  /** Intezar chhod kar lobby par wapas (waiting room). */
  const cancelWaiting = () => {
    clientRef.current?.leave();
    clientRef.current = null;
    setLocalStream(null);
    setRoom(null);
    setPhase({ name: "lobby" });
  };

  /** Host action ka REST call (FR-017, API-12, waiting room); server host check karta hai (BR-06). */
  const hostRequest = async (path, body) => {
    try {
      await apiRequest(`/api/meetings/${encodeURIComponent(link)}${path}`, {
        method: "POST",
        ...(body && { body }),
      });
      return true;
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return false;
      }
      setHostNotice(err.message || HOST_ACTION_FAILED);
      return false;
    }
  };

  /** Host kisi participant ka mic band karwata hai (FR-017). */
  const muteParticipant = (participant) => {
    setHostNotice(null);
    hostRequest(
      `/participants/${encodeURIComponent(participant.user_id)}/mute`,
    );
  };

  /** Host intezar wale ko andar bulata ya mana karta hai (waiting room; server host check, BR-06). */
  const decideWaiting = (person, action) => {
    setHostNotice(null);
    hostRequest(`/waiting/${encodeURIComponent(person.user_id)}/${action}`);
  };

  /** Host meeting ke dauran waiting room on/off karta hai (off par intezar wale andar aa jate hain). */
  const toggleWaitingRoom = async () => {
    setHostNotice(null);
    const enabled = !meeting.waiting_room;
    if (await hostRequest("/waiting-room", { enabled })) {
      setMeeting((current) => ({ ...current, waiting_room: enabled }));
    }
  };

  /** Confirm dialog ka "haan": participant remove ya meeting sab ke liye khatam (FR-017, API-12). */
  const confirmHostAction = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    setHostNotice(null);
    const done =
      confirm.kind === "end"
        ? await hostRequest("/end")
        : await hostRequest(
            `/participants/${encodeURIComponent(confirm.participant.user_id)}/remove`,
          );
    setConfirmBusy(false);
    setConfirm(null);
    if (done && confirm.kind === "end") {
      clientRef.current?.leave();
      clientRef.current = null;
      setLocalStream(null);
      setPanel(null);
      setPhase({ name: "ended" });
    }
  };

  /** Present shuru/band (FR-015); deny ya cancel par wajah, API na ho to button disabled. */
  const toggleShare = async () => {
    const client = clientRef.current;
    if (!client || !canShare) return;
    setShareNotice(null);
    if (room?.sharing) {
      client.stopScreenShare();
      return;
    }
    try {
      client.startScreenShare(
        await env.getDisplayMedia({
          video: true,
          audio: false,
          // isi tab ka share bhi mumkin (card dikhta hai), share ke dauran surface badalna bhi
          selfBrowserSurface: "include",
          surfaceSwitching: "include",
        }),
      );
    } catch (err) {
      setShareNotice(
        err?.name === "NotAllowedError" || err?.name === "SecurityError"
          ? SHARE_DENIED
          : SHARE_FAILED,
      );
    }
  };

  /** Side panel kholna/band (dobara dabane par band). */
  const togglePanel = (name) => {
    setPanel((current) => (current === name ? null : name));
    setInfoOpen(false);
  };

  /** Chat bhejna (FR-016). */
  const sendChat = (event) => {
    event.preventDefault();
    if (clientRef.current?.sendChat(chatText) !== undefined) setChatText("");
  };

  /** Share link copy (FR-013). */
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(meeting.share_url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  /** Escape: popover/Leave menu, phir panel band (confirm dialog apna Escape khud sambhalta hai). */
  const onKeyDown = (event) => {
    if (event.key !== "Escape" || confirm) return;
    if (infoOpen) setInfoOpen(false);
    else if (leaveMenuOpen) setLeaveMenuOpen(false);
    else if (panel) setPanel(null);
  };

  return (
    <div className="meeting-room" onKeyDown={onKeyDown}>
      {renderPhase()}
    </div>
  );

  /** Har phase ka content. */
  function renderPhase() {
    if (phase.name === "loading") {
      return (
        <div className="meet-center">
          <p className="loading" role="status">
            Opening meeting…
          </p>
        </div>
      );
    }
    if (phase.name === "signin") {
      return (
        <CenterCard>
          <h1>Sign in to join this meeting</h1>
          <p className="muted">
            EDNOVA meetings need a signed-in account so the host knows who
            joined.
          </p>
          <div className="row">
            <Link className="button" href="/login">
              Sign in
            </Link>
            <Link href="/register">Create an account</Link>
          </div>
        </CenterCard>
      );
    }
    if (phase.name === "error") {
      return (
        <CenterCard>
          <div className="notice error" role="alert">
            <p>{phase.message}</p>
          </div>
          <Link href="/dashboard">Back to dashboard</Link>
        </CenterCard>
      );
    }
    if (phase.name === "lobby" || phase.name === "joining") {
      const count = meeting.active_participants.length;
      const full = count >= meeting.max_participants;
      return (
        <CenterCard>
          <div>
            <h1>{meeting.title}</h1>
            <p className="muted">{meeting.course_name}</p>
          </div>
          <p>
            {meeting.needs_admission
              ? "This meeting has a waiting room. The host will let you in."
              : count === 0
                ? "No one is in the meeting yet."
                : `In the meeting: ${meeting.active_participants.map((p) => p.name).join(", ")}`}
          </p>
          {full && (
            <p className="notice warning" role="status">
              This meeting is full ({meeting.max_participants} people). You can
              try again when someone leaves.
            </p>
          )}
          <p className="hint">
            Your browser will ask for the camera and microphone. You can still
            join with chat and listen-only audio if you say no.
          </p>
          <div className="row">
            <button
              type="button"
              onClick={join}
              disabled={phase.name === "joining"}
            >
              {phase.name === "joining"
                ? "Joining…"
                : full
                  ? "Try again"
                  : meeting.needs_admission
                    ? "Ask to join"
                    : "Join meeting"}
            </button>
            <Link href="/dashboard">Back to dashboard</Link>
          </div>
        </CenterCard>
      );
    }
    if (phase.name === "ended") {
      return (
        <CenterCard>
          <h1>{meeting.title}</h1>
          <p role="status">You ended the meeting for everyone.</p>
          <Link href="/dashboard">Back to dashboard</Link>
        </CenterCard>
      );
    }
    if (phase.name === "left") {
      return (
        <CenterCard>
          <h1>{meeting.title}</h1>
          <p role="status">You left the meeting.</p>
          <div className="row">
            <button
              type="button"
              onClick={() => {
                setRoom(null);
                load().then((data) => data && setPhase({ name: "lobby" }));
              }}
            >
              Rejoin
            </button>
            <Link href="/dashboard">Back to dashboard</Link>
          </div>
        </CenterCard>
      );
    }
    return renderRoom();
  }

  /** Meeting ke andar: stage, side panel aur bottom bar. */
  function renderRoom() {
    if (room?.status === "closed" && room.error) {
      return (
        <CenterCard>
          <div className="notice error" role="alert">
            <p>{room.error.message}</p>
          </div>
          <div className="row">
            {room.error.code === "connection_lost" && (
              <button type="button" onClick={join}>
                Rejoin
              </button>
            )}
            {room.error.code === "admission_denied" && (
              <button type="button" onClick={join}>
                Ask again
              </button>
            )}
            <Link href="/dashboard">Back to dashboard</Link>
          </div>
        </CenterCard>
      );
    }
    if (room?.status === "waiting") {
      return (
        <CenterCard>
          <div>
            <h1>{meeting.title}</h1>
            <p className="muted">{meeting.course_name}</p>
          </div>
          <p className="loading" role="status">
            Asking to be let in…
          </p>
          <p className="hint">
            You&apos;ll join as soon as the host lets you in. Nobody in the
            meeting can see or hear you yet.
          </p>
          <div className="row">
            <button type="button" className="secondary" onClick={cancelWaiting}>
              Cancel
            </button>
          </div>
        </CenterCard>
      );
    }

    const participants = room?.participants || [];
    const others = participants.filter((p) => p.peer_id !== room.selfId);
    // Kai shares ek saath: stage par sab se nayi (ya meri click ki hui), baqi column mein, nayi pehle
    const shares = activeShares(room);
    const presenter = pickStage(shares, pin);
    const sideShares = shares.filter((sh) => sh !== presenter).reverse();
    const isHost = Boolean(room?.self?.is_host);
    const waiting = isHost ? room?.waiting || [] : [];
    const hasMic = Boolean(localStream?.getAudioTracks().length);
    const hasCamera = Boolean(localStream?.getVideoTracks().length);

    const selfTile = (
      <MeetingTile
        key="self"
        name={room.self?.name || "You"}
        label="You"
        stream={localStream}
        muted
        cameraOff={!room.cameraOn}
        micOff={!room.micOn}
        speaking={Boolean(room.speaking?.self)}
      />
    );
    const otherTiles = others.map((p) => {
      const media = room.peerMedia?.[p.peer_id];
      const stream = room.remoteStreams[p.peer_id];
      return (
        <MeetingTile
          key={p.peer_id}
          name={p.name}
          stream={stream}
          cameraOff={media?.camera === false}
          micOff={media?.mic === false}
          speaking={Boolean(room.speaking?.[p.peer_id])}
          connecting={!stream}
        />
      );
    });

    const notices = [];
    if (mediaNotice) {
      notices.push({
        id: "media",
        kind: "warning",
        text: mediaNotice,
        dismiss: () => setMediaNotice(null),
      });
    }
    if (!canShare && !unsupportedDismissed && joined) {
      notices.push({
        id: "share-unsupported",
        kind: "warning",
        text: SCREEN_UNSUPPORTED,
        dismiss: () => setUnsupportedDismissed(true),
      });
    }
    if (room?.mutedByHostCount > mutedSeen) {
      notices.push({
        id: "muted-by-host",
        kind: "warning",
        text: MUTED_BY_HOST,
        dismiss: () => setMutedSeen(room.mutedByHostCount),
      });
    }
    if (hostNotice) {
      notices.push({
        id: "host-action",
        kind: "error",
        text: hostNotice,
        dismiss: () => setHostNotice(null),
      });
    }
    if (shareNotice) {
      notices.push({
        id: "share",
        kind: "error",
        text: shareNotice,
        dismiss: () => setShareNotice(null),
      });
    }
    // Waiting room: host ko "X wants to join" aur Admit/Deny (People panel khula ho to wahi kaafi)
    if (waiting.length > 0 && panel !== "people") {
      const [first] = waiting;
      notices.push({
        id: "waiting",
        kind: "warning",
        text:
          waiting.length === 1
            ? `${first.name} wants to join`
            : `${first.name} and ${waiting.length - 1} more want to join`,
        actions:
          waiting.length === 1
            ? [
                {
                  label: "Admit",
                  aria: `Admit ${first.name}`,
                  onClick: () => decideWaiting(first, "admit"),
                },
                {
                  label: "Deny",
                  aria: `Deny ${first.name}`,
                  onClick: () => decideWaiting(first, "deny"),
                },
              ]
            : [
                {
                  label: "View",
                  aria: "View people waiting",
                  onClick: () => setPanel("people"),
                },
              ],
      });
    }
    Object.entries(room?.peerErrors || {}).forEach(([peerId, text]) =>
      notices.push({ id: `peer-${peerId}`, kind: "error", text }),
    );

    return (
      <div className={panel ? "meet-shell with-panel" : "meet-shell"}>
        <section className="meet-main" aria-label="Meeting stage">
          {notices.length > 0 && (
            <div className="meet-toasts">
              {notices.map((n) => (
                <div
                  key={n.id}
                  className={`notice ${n.kind} meet-toast`}
                  role={n.kind === "error" ? "alert" : "status"}
                >
                  <p>{n.text}</p>
                  {n.actions && (
                    <span className="meet-toast-actions">
                      {n.actions.map((a) => (
                        <button
                          key={a.label}
                          type="button"
                          className="secondary"
                          aria-label={a.aria}
                          onClick={a.onClick}
                        >
                          {a.label}
                        </button>
                      ))}
                    </span>
                  )}
                  {n.dismiss && (
                    <button
                      type="button"
                      className="link-button"
                      aria-label="Dismiss"
                      onClick={n.dismiss}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {room?.status === "connecting" && (
            <p className="loading meet-connecting" role="status">
              Connecting to the meeting…
            </p>
          )}
          {presenter ? (
            <div className="meet-stage presenting" data-testid="meet-stage">
              <ScreenStage
                stream={presenter.stream}
                name={presenter.name}
                self={presenter.self}
                selfCapture={presenter.self && room.selfCapture}
                onStop={() => clientRef.current?.stopScreenShare()}
              />
              <div className="meet-strip" aria-label="Participants video">
                {sideShares.map((sh) => (
                  <ShareTile
                    key={`share-${sh.key}`}
                    share={sh}
                    selfCapture={sh.self && room.selfCapture}
                    onSelect={() => setPin(pinFor(shares, sh.key))}
                  />
                ))}
                {selfTile}
                {otherTiles}
              </div>
            </div>
          ) : (
            <div
              className={`meet-stage meet-grid ${gridClass(others.length + 1)}`}
              data-testid="meet-stage"
            >
              {selfTile}
              {otherTiles}
            </div>
          )}
        </section>

        {panel && (
          <aside
            className="meet-panel"
            aria-label={panel === "chat" ? "In-call messages" : "People"}
          >
            <div className="row spread meet-panel-head">
              <h2>
                {panel === "chat"
                  ? "In-call messages"
                  : `Participants (${participants.length}/${meeting.max_participants})`}
              </h2>
              <button
                type="button"
                className="meet-btn small"
                aria-label="Close panel"
                onClick={() => setPanel(null)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            {panel === "people" ? (
              <div className="stack meet-people-wrap">
                {waiting.length > 0 && (
                  <section aria-label="Waiting to join">
                    <h3 className="meet-section-title">
                      Waiting to join ({waiting.length})
                    </h3>
                    <ul className="plain-list meet-people">
                      {waiting.map((w) => (
                        <li key={w.user_id} className="row">
                          <span className="meet-avatar-sm" aria-hidden="true">
                            {initialOf(w.name)}
                          </span>
                          <span className="meet-person">{w.name}</span>
                          <span className="meet-person-actions">
                            <button
                              type="button"
                              aria-label={`Admit ${w.name}`}
                              onClick={() => decideWaiting(w, "admit")}
                            >
                              Admit
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              aria-label={`Deny ${w.name}`}
                              onClick={() => decideWaiting(w, "deny")}
                            >
                              Deny
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <ul
                  className="plain-list meet-people"
                  aria-label="Participants"
                >
                  {participants.map((p) => {
                    const self = p.peer_id === room.selfId;
                    const micOff = self
                      ? !room.micOn
                      : room.peerMedia?.[p.peer_id]?.mic === false;
                    return (
                      <li key={p.peer_id} className="row">
                        <span className="meet-avatar-sm" aria-hidden="true">
                          {initialOf(p.name)}
                        </span>
                        <span className="meet-person">
                          {p.name}
                          {self && " (You)"}
                          {p.is_host && (
                            <span className="muted meet-role"> · Host</span>
                          )}
                        </span>
                        {micOff && (
                          <span
                            className="meet-muted"
                            role="img"
                            aria-label={`${p.name} microphone off`}
                          >
                            <Icon name="micOff" size={14} />
                          </span>
                        )}
                        {isHost && !self && (
                          <span className="meet-person-actions">
                            <button
                              type="button"
                              className="secondary"
                              aria-label={`Mute ${p.name}`}
                              disabled={micOff}
                              onClick={() => muteParticipant(p)}
                            >
                              Mute
                            </button>
                            <button
                              type="button"
                              className="danger"
                              aria-label={`Remove ${p.name}`}
                              onClick={() =>
                                setConfirm({ kind: "remove", participant: p })
                              }
                            >
                              Remove
                            </button>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="meet-chat">
                <p className="hint">
                  Only people in the meeting right now see these messages.
                </p>
                <ul
                  className="plain-list meet-messages"
                  aria-label="Chat messages"
                >
                  {room.messages.map((m) => (
                    <li key={m.id}>
                      <strong>{m.name}</strong>
                      <p>{m.text}</p>
                    </li>
                  ))}
                </ul>
                <form className="row meet-chat-form" onSubmit={sendChat}>
                  <input
                    aria-label="Chat message"
                    value={chatText}
                    maxLength={MAX_CHAT_CHARS}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder="Send a message"
                    disabled={!joined}
                  />
                  <button type="submit" disabled={!joined || !chatText.trim()}>
                    Send
                  </button>
                </form>
              </div>
            )}
          </aside>
        )}

        <footer className="meet-bar">
          <div className="meet-bar-left">
            <span className="meet-title">{meeting.title}</span>
            <MeetingTimer startedAt={meeting.started_at} />
          </div>
          <div
            className="meet-bar-center"
            role="toolbar"
            aria-label="Meeting controls"
          >
            <IconButton
              icon={hasMic && room.micOn ? "mic" : "micOff"}
              label={
                !hasMic
                  ? "No microphone"
                  : room.micOn
                    ? "Mute mic"
                    : "Unmute mic"
              }
              pressed={hasMic ? !room.micOn : undefined}
              variant={room.micOn ? "" : "off"}
              disabled={!hasMic}
              onClick={() => clientRef.current.setMicEnabled(!room.micOn)}
            />
            <IconButton
              icon={hasCamera && room.cameraOn ? "camera" : "cameraOff"}
              label={
                !hasCamera
                  ? "No camera"
                  : room.cameraOn
                    ? "Turn camera off"
                    : "Turn camera on"
              }
              pressed={hasCamera ? !room.cameraOn : undefined}
              variant={room.cameraOn ? "" : "off"}
              disabled={!hasCamera}
              onClick={() => clientRef.current.setCameraEnabled(!room.cameraOn)}
            />
            <IconButton
              icon={room.sharing ? "stopPresent" : "present"}
              label={room.sharing ? "Stop sharing" : "Share screen"}
              tooltip={
                !canShare
                  ? SCREEN_UNSUPPORTED
                  : room.sharing
                    ? "Stop presenting"
                    : "Present now"
              }
              pressed={canShare ? Boolean(room.sharing) : undefined}
              variant={room.sharing ? "active" : ""}
              disabled={!canShare || !joined}
              onClick={toggleShare}
            />
            <IconButton
              icon="chat"
              label="Chat"
              tooltip="Chat with everyone"
              pressed={panel === "chat"}
              variant={panel === "chat" ? "active" : ""}
              onClick={() => togglePanel("chat")}
            />
            <IconButton
              icon="people"
              label="Participants"
              tooltip="Show everyone"
              pressed={panel === "people"}
              variant={panel === "people" ? "active" : ""}
              badge={
                waiting.length
                  ? `${participants.length}+${waiting.length}`
                  : participants.length
              }
              onClick={() => togglePanel("people")}
            />
            {isHost ? (
              <div className="meet-popover-anchor">
                <IconButton
                  icon="leave"
                  label="Leave"
                  tooltip="Leave or end call"
                  className="meet-leave"
                  pressed={leaveMenuOpen}
                  onClick={() => {
                    setLeaveMenuOpen((open) => !open);
                    setInfoOpen(false);
                  }}
                />
                {leaveMenuOpen && (
                  <div
                    className="meet-popover meet-leave-menu stack"
                    role="group"
                    aria-label="Leave options"
                  >
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setLeaveMenuOpen(false);
                        leave();
                      }}
                    >
                      Leave meeting
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        setLeaveMenuOpen(false);
                        setConfirm({ kind: "end" });
                      }}
                    >
                      End meeting for everyone
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <IconButton
                icon="leave"
                label="Leave"
                tooltip="Leave call"
                className="meet-leave"
                onClick={leave}
              />
            )}
          </div>
          <div className="meet-bar-right">
            <div className="meet-popover-anchor">
              <IconButton
                icon="info"
                label="Meeting details"
                pressed={infoOpen}
                variant={infoOpen ? "active" : ""}
                onClick={() => {
                  setInfoOpen((open) => !open);
                  setCopied(false);
                }}
              />
              {infoOpen && (
                <div
                  className="meet-popover stack"
                  role="dialog"
                  aria-label="Meeting info"
                >
                  <div>
                    <h2>{meeting.title}</h2>
                    <p className="muted">{meeting.course_name}</p>
                  </div>
                  <p className="meet-link">{meeting.share_url}</p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={copyLink}
                  >
                    <Icon name="copy" size={16} />
                    {copied ? "Link copied" : "Copy meeting link"}
                  </button>
                  {isHost && (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={Boolean(meeting.waiting_room)}
                        onChange={toggleWaitingRoom}
                      />
                      Waiting room
                    </label>
                  )}
                  {isHost && (
                    <p className="hint">
                      {meeting.waiting_room
                        ? "People wait until you let them in."
                        : "Anyone with the link joins straight away."}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </footer>
        <ConfirmDialog
          open={Boolean(confirm)}
          title={
            confirm?.kind === "end"
              ? "End the meeting for everyone?"
              : `Remove ${confirm?.participant?.name}?`
          }
          description={
            confirm?.kind === "end"
              ? "Everyone will be disconnected and this meeting link will stop working."
              : "They will be disconnected and won't be able to rejoin with this link."
          }
          confirmLabel={confirm?.kind === "end" ? "End meeting" : "Remove"}
          busy={confirmBusy}
          onConfirm={confirmHostAction}
          onCancel={() => setConfirm(null)}
        />
      </div>
    );
  }
}
