import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { takeReturnTo } from "@/lib/returnTo";
import {
  FakeStream,
  FakeTrack,
  cameraStream,
  fakeFactories,
  flush,
} from "@/test-utils/fakeRtc";
import { mockFetch } from "@/test-utils/fetchMock";
import MeetingRoom, { formatDuration, getLocalMedia } from "./MeetingRoom";

const LINK = "Ab3_x-9QkLm2";
const MEETING = {
  id: LINK,
  course_id: "c1",
  course_name: "CS-401 Parallel Computing",
  title: "Lab 3 discussion",
  status: "active",
  share_url: `http://localhost:3000/meetings/${LINK}`,
  is_host: false,
  max_participants: 6,
  active_participants: [],
  created_at: "2026-12-24T10:00:00Z",
  started_at: null,
  ended_at: null,
};
const ME = { peer_id: "p-me", user_id: "u2", name: "Sara", is_host: false };
const HOST = {
  peer_id: "p-host",
  user_id: "u1",
  name: "Host Ali",
  is_host: true,
};

/** Meeting aur ICE servers ke fake jawab. */
function routes(overrides = {}) {
  return {
    [`GET /api/meetings/${LINK}`]: { body: MEETING },
    [`GET /api/meetings/${LINK}/ice-servers`]: {
      body: {
        ice_servers: [
          { urls: ["stun:stun.example.com"], username: null, credential: null },
        ],
        turn_configured: false,
      },
    },
    ...overrides,
  };
}

/** Error jaisa getUserMedia ke DOMException deta hai. */
function mediaError(name) {
  const err = new Error(name);
  err.name = name;
  return err;
}

/** Room render + fakes; `getUserMedia` default camera deta hai. */
function renderRoom({ getUserMedia, getDisplayMedia } = {}) {
  const factories = fakeFactories();
  const deps = {
    getUserMedia: getUserMedia || vi.fn(async () => cameraStream()),
    getDisplayMedia: getDisplayMedia ?? vi.fn(),
    createSocket: factories.createSocket,
    createPeerConnection: factories.createPeerConnection,
    createMediaStream: factories.createMediaStream,
  };
  const onSignedOut = vi.fn();
  render(<MeetingRoom link={LINK} onSignedOut={onSignedOut} deps={deps} />);
  return { ...factories, deps, onSignedOut };
}

/** Lobby se join karke server ka welcome deta hai. */
async function joinWith(created, peers = [HOST]) {
  fireEvent.click(await screen.findByRole("button", { name: "Join meeting" }));
  await waitFor(() => expect(created.sockets).toHaveLength(1));
  const socket = created.sockets[0];
  await act(async () => {
    socket.open();
    socket.receive({ type: "welcome", peer_id: ME.peer_id, you: ME, peers });
    await flush();
  });
  return socket;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MeetingRoom link checks (FR-014, API-11)", () => {
  it("asks to sign in and remembers the meeting to come back to", async () => {
    window.localStorage.clear();
    mockFetch(routes());
    renderRoom();
    expect(
      await screen.findByRole("heading", {
        name: "Sign in to join this meeting",
      }),
    ).toBeTruthy();
    expect(takeReturnTo()).toBe(`/meetings/${LINK}`);
  });

  it("shows different clear messages for an invalid and an ended link", async () => {
    mockFetch(
      routes({
        [`GET /api/meetings/${LINK}`]: {
          status: 404,
          body: {
            error: "meeting_not_found",
            message:
              "This meeting link is not valid. Check the link and try again.",
          },
        },
      }),
    );
    renderRoom();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This meeting link is not valid. Check the link and try again.",
    );
    cleanup();

    mockFetch(
      routes({
        [`GET /api/meetings/${LINK}`]: {
          status: 410,
          body: { error: "meeting_ended", message: "This meeting has ended." },
        },
      }),
    );
    renderRoom();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This meeting has ended.",
    );
    expect(screen.queryByRole("button", { name: "Join meeting" })).toBeNull();
  });

  it("warns when the room is full before joining", async () => {
    const six = Array.from({ length: 6 }, (_, i) => ({
      user_id: `u${i}`,
      name: `S${i}`,
      is_host: i === 0,
    }));
    mockFetch(
      routes({
        [`GET /api/meetings/${LINK}`]: {
          body: { ...MEETING, active_participants: six },
        },
      }),
    );
    renderRoom();
    expect(
      await screen.findByText(/This meeting is full \(6 people\)/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the server's 'meeting is full' reason if the room fills while joining", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    fireEvent.click(
      await screen.findByRole("button", { name: "Join meeting" }),
    );
    await waitFor(() => expect(created.sockets).toHaveLength(1));
    await act(async () => {
      created.sockets[0].open();
      created.sockets[0].receive({
        type: "error",
        code: "meeting_full",
        message: "This meeting is full. Please try again later.",
      });
      created.sockets[0].serverClose(4429);
    });
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /This meeting is full. Please try again later./,
    );
  });
});

describe("MeetingRoom in the meeting (FR-015, FR-016)", () => {
  it("joins with camera and mic, lists participants, sends chat and shows the timer", async () => {
    let fetches = 0;
    mockFetch(
      routes({
        [`GET /api/meetings/${LINK}`]: () => {
          fetches += 1;
          return {
            body: {
              ...MEETING,
              started_at:
                fetches > 1
                  ? new Date(Date.now() - 65_000).toISOString()
                  : null,
            },
          };
        },
      }),
    );
    const { created, deps } = renderRoom();
    const socket = await joinWith(created);
    expect(deps.getUserMedia).toHaveBeenCalledWith({
      audio: true,
      video: true,
    });
    expect(socket.sent[0]).toEqual({ type: "auth", token: "jwt-abc" });
    expect(created.pcs[0].config).toEqual({
      iceServers: [{ urls: ["stun:stun.example.com"] }],
    });

    const list = screen.getByRole("list", { name: "Participants" });
    expect(list.textContent).toMatch(/Sara · you/);
    expect(list.textContent).toMatch(/Host Ali · host/);
    expect(
      screen.getByRole("heading", { name: "Participants (2/6)" }),
    ).toBeTruthy();
    expect((await screen.findByLabelText("Meeting time")).textContent).toMatch(
      /^1:0\d$/,
    );

    fireEvent.change(screen.getByLabelText("Chat message"), {
      target: { value: "Salam sab" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(JSON.parse(created.pcs[0].channels[0].sent[0]).text).toBe(
      "Salam sab",
    );
    expect(
      screen.getByRole("list", { name: "Chat messages" }).textContent,
    ).toMatch(/You: Salam sab/);
    expect(screen.getByLabelText("Chat message").value).toBe("");
  });

  it("explains a denied camera/mic and joins with chat and listen-only audio (UC-10 3a)", async () => {
    mockFetch(routes());
    const getUserMedia = vi.fn(async () => {
      throw mediaError("NotAllowedError");
    });
    const { created } = renderRoom({ getUserMedia });
    await joinWith(created);
    expect(
      screen.getByText(/Camera and microphone access was blocked/),
    ).toBeTruthy();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "No microphone" }).disabled).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "No camera" }).disabled).toBe(
      true,
    );
    expect(screen.getByText("Listen-only")).toBeTruthy();
    expect(screen.getByLabelText("Chat message").disabled).toBe(false);
  });

  it("mic and camera buttons show the real track state", async () => {
    mockFetch(routes());
    const stream = cameraStream();
    const { created } = renderRoom({ getUserMedia: vi.fn(async () => stream) });
    await joinWith(created);
    fireEvent.click(screen.getByRole("button", { name: "Mute mic" }));
    expect(stream.getAudioTracks()[0].enabled).toBe(false);
    expect(
      screen
        .getByRole("button", { name: "Unmute mic" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Turn camera off" }));
    expect(stream.getVideoTracks()[0].enabled).toBe(false);
    expect(screen.getByRole("button", { name: "Turn camera on" })).toBeTruthy();
  });

  it("shares the screen and stopping it releases the screen stream", async () => {
    mockFetch(routes());
    const screenTrack = new FakeTrack("video", "screen");
    const getDisplayMedia = vi.fn(async () => new FakeStream([screenTrack]));
    const { created } = renderRoom({ getDisplayMedia });
    await joinWith(created);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share screen" }));
    });
    expect(created.pcs[0].transceivers[1].sender.track).toBe(screenTrack);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    });
    expect(screenTrack.stopped).toBe(true);
    expect(created.pcs[0].transceivers[1].sender.track.label).toBe("camera");
    expect(screen.getByRole("button", { name: "Share screen" })).toBeTruthy();
  });

  it("a cancelled screen share only shows a short note", async () => {
    mockFetch(routes());
    const getDisplayMedia = vi.fn(async () => {
      throw mediaError("NotAllowedError");
    });
    const { created } = renderRoom({ getDisplayMedia });
    await joinWith(created);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share screen" }));
    });
    expect(screen.getByText("Screen sharing was cancelled.")).toBeTruthy();
  });

  it("drops the removed participant's tile and connection (FR-017 teardown)", async () => {
    mockFetch(routes());
    const OTHER = {
      peer_id: "p-other",
      user_id: "u3",
      name: "Bilal",
      is_host: false,
    };
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    expect(screen.getAllByText("Bilal")).toHaveLength(2); // tile + participant list
    await act(async () =>
      socket.receive({ type: "peer_removed", peer_id: "p-other" }),
    );
    expect(created.pcs[1].closed).toBe(true);
    expect(created.pcs[0].closed).toBe(false);
    expect(screen.queryAllByText("Bilal")).toHaveLength(0);
    expect(screen.getByText("Host Ali (host)")).toBeTruthy();
  });

  it("the removed user sees why, and their camera and connections are closed", async () => {
    mockFetch(routes());
    const stream = cameraStream();
    const { created } = renderRoom({ getUserMedia: vi.fn(async () => stream) });
    const socket = await joinWith(created);
    await act(async () =>
      socket.receive({ type: "peer_removed", peer_id: "p-me" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /You were removed from this meeting/,
    );
    expect(screen.queryByRole("button", { name: "Rejoin" })).toBeNull();
    expect(created.pcs[0].closed).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(document.querySelectorAll("video")).toHaveLength(0);
  });

  it("drops the tile and closes the connection when a participant leaves", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created);
    expect(screen.getByText("Host Ali (host)")).toBeTruthy();
    await act(async () =>
      socket.receive({ type: "peer_left", peer_id: "p-host" }),
    );
    expect(created.pcs[0].closed).toBe(true);
    expect(screen.queryByText("Host Ali (host)")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Participants (1/6)" }),
    ).toBeTruthy();
  });

  it("shows a signaling drop with a rejoin button (FR-016)", async () => {
    mockFetch(routes());
    const stream = cameraStream();
    const { created } = renderRoom({ getUserMedia: vi.fn(async () => stream) });
    const socket = await joinWith(created);
    await act(async () => socket.serverClose(1006));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Connection to the meeting was lost/,
    );
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(screen.getByRole("button", { name: "Rejoin" })).toBeTruthy();
  });

  it("leaving stops the camera and closes every connection", async () => {
    mockFetch(routes());
    const stream = cameraStream();
    const { created } = renderRoom({ getUserMedia: vi.fn(async () => stream) });
    const socket = await joinWith(created);
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(screen.getByText("You left the meeting.")).toBeTruthy();
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(created.pcs[0].closed).toBe(true);
    expect(socket.closedWith).toBe(1000);
  });

  it("copies the share link (FR-013)", async () => {
    mockFetch(routes());
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderRoom();
    fireEvent.click(
      await screen.findByRole("button", { name: "Copy meeting link" }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(MEETING.share_url),
    );
    expect(
      await screen.findByRole("button", { name: "Link copied" }),
    ).toBeTruthy();
  });
});

describe("MeetingRoom helpers", () => {
  it("falls back to microphone only when there is no camera", async () => {
    const mic = new FakeStream([new FakeTrack("audio")]);
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(mediaError("NotFoundError"))
      .mockResolvedValueOnce(mic);
    const result = await getLocalMedia(getUserMedia);
    expect(result.stream).toBe(mic);
    expect(result.notice).toMatch(/microphone only/);
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: true,
      video: false,
    });
  });

  it("explains busy devices and a page that is not HTTPS", async () => {
    const busy = vi.fn().mockRejectedValue(mediaError("NotReadableError"));
    expect((await getLocalMedia(busy)).notice).toMatch(
      /being used by another app/,
    );
    expect((await getLocalMedia(null)).notice).toMatch(/secure \(HTTPS\) page/);
  });

  it("formats the session timer", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(-3)).toBe("0:00");
  });
});
