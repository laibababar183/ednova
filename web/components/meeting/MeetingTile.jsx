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
 * `presentingStream`: apni tile par "You're presenting" aur shared screen ka chhota preview.
 */
export default function MeetingTile({
  name,
  label = name,
  stream,
  muted = false,
  cameraOff = false,
  micOff = false,
  speaking = false,
  presentingStream = null,
  connecting = false,
}) {
  const showAvatar = !presentingStream && (cameraOff || !stream);
  const classes = ["meet-tile"];
  if (speaking) classes.push("speaking");
  if (showAvatar) classes.push("camera-off");
  return (
    <figure className={classes.join(" ")} data-speaking={speaking || undefined}>
      {stream && (
        <StreamVideo
          stream={stream}
          muted={muted}
          className={
            cameraOff || presentingStream ? "meet-video hidden" : "meet-video"
          }
          label={`Video of ${label}`}
        />
      )}
      {showAvatar && (
        <div className="meet-avatar">
          <span aria-hidden="true">{initialOf(name)}</span>
          {connecting && <p className="meet-tile-note">Connecting…</p>}
        </div>
      )}
      {presentingStream && (
        <div className="meet-presenting">
          <StreamVideo
            stream={presentingStream}
            muted
            className="meet-preview"
            label="Preview of your shared screen"
          />
          <p>You&apos;re presenting</p>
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

/** Bade stage par presenter ki shared screen (FR-015). */
export function ScreenStage({ stream, name }) {
  return (
    <figure className="meet-screen">
      <StreamVideo
        stream={stream}
        muted
        className="meet-screen-video"
        label={`${name}'s shared screen`}
      />
      <figcaption className="meet-name">{name} is presenting</figcaption>
    </figure>
  );
}
