"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api";
import { getToken } from "@/lib/auth";
import {
  MAX_CHAT_CHARS,
  MeetingClient,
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

/** Ek video tile; srcObject ref se lagta hai. Apni tile muted hoti hai (echo se bachao). */
function VideoTile({ stream, label, muted = false, placeholder }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream || null;
  }, [stream]);
  return (
    <figure className="video-tile">
      {stream ? (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted={muted}
          aria-label={`Video of ${label}`}
        />
      ) : (
        <div className="video-placeholder">{placeholder}</div>
      )}
      <figcaption className="video-label">{label}</figcaption>
    </figure>
  );
}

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
    <p className="chip" aria-label="Meeting time">
      {formatDuration(seconds)}
    </p>
  );
}

/**
 * Meeting room page (M-04 PoC): link check (FR-014), lobby, join with camera/mic or listen-only,
 * controls (FR-015), participant list, timer and chat (FR-016). Host controls (FR-017) come after the PoC.
 * `deps` tests ke liye: { getUserMedia, getDisplayMedia, createSocket, createPeerConnection, createMediaStream }.
 */
export default function MeetingRoom({ link, onSignedOut, deps }) {
  const [phase, setPhase] = useState({ name: "loading" });
  const [meeting, setMeeting] = useState(null);
  const [room, setRoom] = useState(null);
  const [mediaNotice, setMediaNotice] = useState(null);
  const [shareNotice, setShareNotice] = useState(null);
  const [copied, setCopied] = useState(false);
  const [chatText, setChatText] = useState("");
  const [localStream, setLocalStream] = useState(null);
  const clientRef = useRef(null);
  const env = { ...browserDeps(), ...deps };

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

  // Page chhorne par meeting se nikal jao (peer connections aur camera band)
  useEffect(() => () => clientRef.current?.leave(), []);

  /** Join: media, ICE servers (sirf members ko), phir signaling (FR-014, UC-10). */
  const join = async () => {
    setPhase({ name: "joining" });
    setMediaNotice(null);
    let rtcConfig;
    try {
      rtcConfig = toRtcConfig(
        await apiRequest(
          `/api/meetings/${encodeURIComponent(link)}/ice-servers`,
        ),
      );
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setPhase({ name: "error", code: err.code, message: err.message });
      return;
    }
    const { stream, notice } = await getLocalMedia(env.getUserMedia);
    setLocalStream(stream);
    setMediaNotice(notice);
    const client = new MeetingClient({
      link,
      token: getToken(),
      rtcConfig,
      localStream: stream,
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

  // Join hone ke baad server se started_at (timer) dobara laao
  const joined = room?.status === "joined";
  useEffect(() => {
    if (joined) load();
  }, [joined, load]);

  /** Meeting chhorna. */
  const leave = () => {
    clientRef.current?.leave();
    clientRef.current = null;
    setLocalStream(null);
    setPhase({ name: "left" });
  };

  /** Screen share shuru/band (FR-015); user cancel kare to sirf chhota notice. */
  const toggleShare = async () => {
    const client = clientRef.current;
    if (!client) return;
    setShareNotice(null);
    if (room?.sharing) {
      client.stopScreenShare();
      return;
    }
    try {
      client.startScreenShare(
        await env.getDisplayMedia({ video: true, audio: false }),
      );
    } catch (err) {
      setShareNotice(
        err?.name === "NotAllowedError"
          ? "Screen sharing was cancelled."
          : "Screen sharing could not be started.",
      );
    }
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

  if (phase.name === "loading") {
    return (
      <p className="loading" role="status">
        Opening meeting…
      </p>
    );
  }
  if (phase.name === "signin") {
    return (
      <div className="stack">
        <h1>Sign in to join this meeting</h1>
        <p className="muted">
          EDNOVA meetings need a signed-in account so the host knows who joined.
        </p>
        <div className="row">
          <Link className="button" href="/login">
            Sign in
          </Link>
          <Link href="/register">Create an account</Link>
        </div>
      </div>
    );
  }
  if (phase.name === "error") {
    return (
      <div className="stack">
        <p className="alert" role="alert">
          {phase.message}
        </p>
        <Link href="/dashboard">Back to dashboard</Link>
      </div>
    );
  }

  const header = (
    <div className="row spread page-header">
      <div>
        <h1>{meeting.title}</h1>
        <p className="muted">{meeting.course_name}</p>
      </div>
      <div className="row">
        <button type="button" className="secondary" onClick={copyLink}>
          {copied ? "Link copied" : "Copy meeting link"}
        </button>
      </div>
    </div>
  );

  if (phase.name === "lobby" || phase.name === "joining") {
    const count = meeting.active_participants.length;
    const full = count >= meeting.max_participants;
    return (
      <div className="stack">
        {header}
        <div className="card stack">
          <p>
            {count === 0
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
                  : "Join meeting"}
            </button>
            <Link href="/dashboard">Back to dashboard</Link>
          </div>
        </div>
      </div>
    );
  }

  if (phase.name === "left") {
    return (
      <div className="stack">
        {header}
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
      </div>
    );
  }

  // phase "room"
  const closed = room?.status === "closed";
  const others = (room?.participants || []).filter(
    (p) => p.peer_id !== room.selfId,
  );
  return (
    <div className="stack">
      {header}
      {closed && room.error && (
        <div className="notice error" role="alert">
          <p>{room.error.message}</p>
          <div className="row">
            {room.error.code === "connection_lost" && (
              <button type="button" onClick={join}>
                Rejoin
              </button>
            )}
            <Link href="/dashboard">Back to dashboard</Link>
          </div>
        </div>
      )}
      {room?.status === "connecting" && (
        <p className="loading" role="status">
          Connecting to the meeting…
        </p>
      )}
      {mediaNotice && (
        <p className="notice warning" role="status">
          {mediaNotice}
        </p>
      )}
      {Object.values(room?.peerErrors || {}).map((message) => (
        <p key={message} className="notice error" role="alert">
          {message}
        </p>
      ))}

      {!closed && (
        <div className="meeting-layout">
          <div className="stack">
            <div className="video-grid">
              <VideoTile
                stream={localStream}
                label="You"
                muted
                placeholder="Listen-only"
              />
              {others.map((p) => (
                <VideoTile
                  key={p.peer_id}
                  stream={room.remoteStreams[p.peer_id]}
                  label={p.is_host ? `${p.name} (host)` : p.name}
                  placeholder="Connecting…"
                />
              ))}
            </div>
            <div
              className="row meeting-controls"
              role="toolbar"
              aria-label="Meeting controls"
            >
              <button
                type="button"
                className="secondary"
                aria-pressed={!room.micOn}
                disabled={!localStream?.getAudioTracks().length}
                onClick={() => clientRef.current.setMicEnabled(!room.micOn)}
              >
                {!localStream?.getAudioTracks().length
                  ? "No microphone"
                  : room.micOn
                    ? "Mute mic"
                    : "Unmute mic"}
              </button>
              <button
                type="button"
                className="secondary"
                aria-pressed={!room.cameraOn}
                disabled={!localStream?.getVideoTracks().length}
                onClick={() =>
                  clientRef.current.setCameraEnabled(!room.cameraOn)
                }
              >
                {!localStream?.getVideoTracks().length
                  ? "No camera"
                  : room.cameraOn
                    ? "Turn camera off"
                    : "Turn camera on"}
              </button>
              <button
                type="button"
                className="secondary"
                aria-pressed={room.sharing}
                disabled={!env.getDisplayMedia || !joined}
                onClick={toggleShare}
              >
                {room.sharing ? "Stop sharing" : "Share screen"}
              </button>
              <button type="button" className="danger" onClick={leave}>
                Leave
              </button>
            </div>
            {shareNotice && (
              <p className="hint" role="status">
                {shareNotice}
              </p>
            )}
          </div>

          <aside className="stack meeting-side">
            <section className="card stack">
              <div className="row spread">
                <h2>
                  Participants ({room.participants.length}/
                  {meeting.max_participants})
                </h2>
                <MeetingTimer startedAt={meeting.started_at} />
              </div>
              <ul className="plain-list" aria-label="Participants">
                {room.participants.map((p) => (
                  <li key={p.peer_id}>
                    {p.name}
                    {p.is_host && " · host"}
                    {p.peer_id === room.selfId && " · you"}
                  </li>
                ))}
              </ul>
            </section>
            <section className="card stack">
              <h2>Chat</h2>
              <p className="hint">
                Only people in the meeting right now see these messages.
              </p>
              <ul
                className="plain-list meeting-chat"
                aria-label="Chat messages"
              >
                {room.messages.map((m) => (
                  <li key={m.id}>
                    <strong>{m.name}:</strong> {m.text}
                  </li>
                ))}
              </ul>
              <form className="row" onSubmit={sendChat}>
                <label className="field meeting-chat-input">
                  <input
                    aria-label="Chat message"
                    value={chatText}
                    maxLength={MAX_CHAT_CHARS}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder="Message everyone"
                    disabled={!joined}
                  />
                </label>
                <button type="submit" disabled={!joined || !chatText.trim()}>
                  Send
                </button>
              </form>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
