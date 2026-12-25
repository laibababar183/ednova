"use client";

import { useEffect, useRef } from "react";
import Icon from "./Icon";
import { initialOf } from "./layout";

/** Video element jis ka srcObject ref se lagta hai. */
function StreamVideo({ stream, muted, className, label }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream || null;
  }, [stream]);
  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      playsInline
      muted={muted}
      aria-label={label}
    />
  );
}

/**
 * Participant tile (FR-015, FR-016): rounded, naam neeche left, mic band ho to chhota icon, camera band ho
 * to naam ke pehle harf wala avatar (kaali tile nahi), bolne wale par highlight border.
 * Camera band ho tab bhi remote video element rehta hai (chhupa) takay awaz chalti rahe.
 */
export default function MeetingTile({
  name,
  label = name,
  stream,
  muted = false,
  cameraOff = false,
  micOff = false,
  speaking = false,
  connecting = false,
}) {
  const showAvatar = cameraOff || !stream;
  const classes = ["meet-tile"];
  if (speaking) classes.push("speaking");
  if (showAvatar) classes.push("camera-off");
  return (
    <figure className={classes.join(" ")} data-speaking={speaking || undefined}>
      {stream && (
        <StreamVideo
          stream={stream}
          muted={muted}
          className={cameraOff ? "meet-video hidden" : "meet-video"}
          label={`Video of ${label}`}
        />
      )}
      {showAvatar && (
        <div className="meet-avatar">
          <span aria-hidden="true">{initialOf(name)}</span>
          {connecting && <p className="meet-tile-note">Connecting…</p>}
        </div>
      )}
      <figcaption className="meet-name">
        {micOff && (
          <span className="meet-muted" role="img" aria-label="Microphone off">
            <Icon name="micOff" size={14} />
          </span>
        )}
        <span>{label}</span>
      </figcaption>
    </figure>
  );
}

/**
 * Share ke waqt bara stage (FR-015), presenter aur baqi sab dono ke liye. Upar right: presenter ko
 * "<naam> (You, presenting)" aur "Stop presenting", dusron ko "<naam> is presenting".
 * Presenter isi meeting tab ko share kare (`selfCapture`) to mirror-in-mirror se bachne ke liye preview ki
 * jagah "You're presenting" card.
 */
export function ScreenStage({
  stream,
  name,
  self = false,
  selfCapture = false,
  onStop,
}) {
  const showCard = self && selfCapture;
  return (
    <figure className="meet-screen">
      {showCard ? (
        <div className="meet-self-capture" role="status">
          <span className="meet-self-capture-icon" aria-hidden="true">
            <Icon name="present" size={32} />
          </span>
          <p className="meet-self-capture-title">You&apos;re presenting</p>
          <p className="meet-tile-note">
            You are sharing this tab, so the preview is hidden to avoid a mirror
            effect. Everyone else sees your screen.
          </p>
        </div>
      ) : (
        <StreamVideo
          stream={stream}
          muted
          className="meet-screen-video"
          label={
            self ? "Preview of your shared screen" : `${name}'s shared screen`
          }
        />
      )}
      <figcaption className="meet-stage-head">
        <span className="meet-stage-label">
          {self ? `${name} (You, presenting)` : `${name} is presenting`}
        </span>
        {self && (
          <button type="button" className="meet-stop-present" onClick={onStop}>
            <Icon name="stopPresent" size={18} />
            Stop presenting
          </button>
        )}
      </figcaption>
    </figure>
  );
}

/**
 * Column mein chhoti share tile (participant tile ke size ki), naam ke saath (FR-015). Click karne par ye
 * share sirf meri screen par bade stage par aa jati hai. Apni share isi tab ki ho (`selfCapture`) to
 * yahan bhi preview ki jagah chhota card (mirror-in-mirror nahi).
 */
export function ShareTile({ share, selfCapture = false, onSelect }) {
  const label = share.self ? "Your screen" : `${share.name}'s screen`;
  const whose = share.self ? "your" : `${share.name}'s`;
  return (
    <button
      type="button"
      className="meet-tile meet-share-tile"
      aria-label={`Show ${whose} screen on the stage`}
      onClick={onSelect}
    >
      {share.self && selfCapture ? (
        <span className="meet-share-card">
          <Icon name="present" size={24} />
          <span>You&apos;re presenting</span>
        </span>
      ) : (
        <StreamVideo
          stream={share.stream}
          muted
          className="meet-screen-video"
          label={label}
        />
      )}
      <span className="meet-name">
        <Icon name="present" size={14} />
        <span>{label}</span>
      </span>
    </button>
  );
}
