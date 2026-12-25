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
import { SCREEN_UNSUPPORTED } from "@/lib/meetingClient";
import { findPresenter, gridClass, initialOf } from "./meeting/layout";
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
const OTHER = {
  peer_id: "p-other",
  user_id: "u3",
  name: "Bilal",
  is_host: false,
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
function renderRoom(options = {}) {
  const factories = fakeFactories();
  const deps = {
    getUserMedia: options.getUserMedia || vi.fn(async () => cameraStream()),
    // `getDisplayMedia: null` = device par screen sharing API nahi (mobile)
    getDisplayMedia:
      "getDisplayMedia" in options ? options.getDisplayMedia : vi.fn(),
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

/** Toolbar button by its aria-label. */
const btn = (name) => screen.getByRole("button", { name });

/** Stage element (grid ya presenting). */
const stage = () => screen.getByTestId("meet-stage");

/** Server ki taraf se kisi peer ka media-state message (signal relay). */
async function peerMedia(socket, peerId, media) {
  await act(async () => {
    socket.receive({ type: "signal", from: peerId, data: { media } });
    await flush();
  });
}

describe("MeetingRoom in the meeting (FR-015, FR-016)", () => {
  it("is a full-screen dark room without the site header (M-04 UI)", async () => {
    mockFetch(routes());
    renderRoom();
    await screen.findByRole("button", { name: "Join meeting" });
    const roomEl = document.querySelector(".meeting-room");
    expect(roomEl.classList.contains("theme-dark")).toBe(true);
    expect(screen.queryByRole("link", { name: "EDNOVA home" })).toBeNull();
  });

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
    expect((await screen.findByLabelText("Meeting time")).textContent).toMatch(
      /^1:0\d$/,
    );
    expect(screen.getByText("Lab 3 discussion")).toBeTruthy();

    fireEvent.click(btn("Participants"));
    expect(
      screen.getByRole("heading", { name: "Participants (2/6)" }),
    ).toBeTruthy();
    const list = screen.getByRole("list", { name: "Participants" });
    expect(list.textContent).toMatch(/Sara \(You\)/);
    expect(list.textContent).toMatch(/Host Ali · Host/);

    fireEvent.click(btn("Chat"));
    fireEvent.change(screen.getByLabelText("Chat message"), {
      target: { value: "Salam sab" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(JSON.parse(created.pcs[0].channels[0].sent[0]).text).toBe(
      "Salam sab",
    );
    expect(
      screen.getByRole("list", { name: "Chat messages" }).textContent,
    ).toMatch(/YouSalam sab/);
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
    expect(btn("No microphone").disabled).toBe(true);
    expect(btn("No camera").disabled).toBe(true);
    // apni tile kaali nahi: naam ke pehle harf wala avatar
    const selfTile = screen.getByText("You").closest("figure");
    expect(selfTile.classList.contains("camera-off")).toBe(true);
    expect(selfTile.querySelector(".meet-avatar").textContent).toBe("S");
    fireEvent.click(btn("Chat"));
    expect(screen.getByLabelText("Chat message").disabled).toBe(false);
  });

  it("mic and camera buttons show the real state, with a mute icon and avatar on my tile", async () => {
    mockFetch(routes());
    const stream = cameraStream();
    const { created } = renderRoom({
      getUserMedia: vi.fn(async () => stream),
    });
    const socket = await joinWith(created);
    socket.sent.length = 0;
    fireEvent.click(btn("Mute mic"));
    expect(stream.getAudioTracks()[0].enabled).toBe(false);
    expect(btn("Unmute mic").getAttribute("aria-pressed")).toBe("true");
    expect(btn("Unmute mic").classList.contains("off")).toBe(true);
    const selfTile = screen.getByText("You").closest("figure");
    expect(
      selfTile.querySelector('[aria-label="Microphone off"]'),
    ).toBeTruthy();

    fireEvent.click(btn("Turn camera off"));
    expect(stream.getVideoTracks()[0].enabled).toBe(false);
    expect(btn("Turn camera on")).toBeTruthy();
    expect(selfTile.classList.contains("camera-off")).toBe(true);
    // doosron ko bhi signaling se pata chala
    const media = socket.sent
      .filter((m) => m.data?.media)
      .map((m) => m.data.media);
    expect(media.at(-1)).toMatchObject({ mic: false, camera: false });
  });

  it("shows another participant's mute icon and avatar from their media state", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created);
    created.pcs[0].receiveTrack(
      new FakeTrack("video", "host-cam"),
      created.pcs[0].transceivers[1],
    );
    await peerMedia(socket, "p-host", {
      mic: false,
      camera: false,
      screen: { on: false, mid: "2" },
    });
    const hostTile = screen
      .getAllByText("Host Ali")
      .find((el) => el.closest("figure"))
      .closest("figure");
    expect(hostTile.classList.contains("camera-off")).toBe(true);
    expect(hostTile.querySelector(".meet-avatar").textContent).toBe("H");
    expect(
      hostTile.querySelector('[aria-label="Microphone off"]'),
    ).toBeTruthy();
    // camera band par bhi video element rehta hai takay awaz chalti rahe
    expect(hostTile.querySelector("video")).toBeTruthy();
  });

  it("highlights the tile of the person who is speaking", async () => {
    mockFetch(routes());
    const { created } = renderRoom({ getUserMedia: vi.fn(async () => null) });
    await joinWith(created);
    created.pcs[0].transceivers[0].receiver.audioLevel = 0.5;
    await waitFor(
      () =>
        expect(
          screen
            .getAllByText("Host Ali")
            .find((el) => el.closest("figure"))
            .closest("figure")
            .classList.contains("speaking"),
        ).toBe(true),
      { timeout: 2000 },
    );
  });

  it.each([
    [1, [], "grid-1"],
    [2, [HOST], "grid-2"],
    [4, [HOST, OTHER, { ...OTHER, peer_id: "p-4", name: "Dua" }], "grid-4"],
    [
      6,
      [1, 2, 3, 4, 5].map((i) => ({
        ...OTHER,
        peer_id: `p-${i}`,
        name: `S${i}`,
      })),
      "grid-6",
    ],
  ])(
    "uses an adaptive grid for %i participant(s)",
    async (_count, peers, cls) => {
      mockFetch(routes());
      const { created } = renderRoom();
      await joinWith(created, peers);
      expect(stage().classList.contains(cls)).toBe(true);
    },
  );
});

describe("MeetingRoom presenting (FR-015)", () => {
  it("my own tile shows 'You're presenting' with a preview, and stopping restores the camera tile", async () => {
    mockFetch(routes());
    const screenTrack = new FakeTrack("video", "screen");
    const display = new FakeStream([screenTrack]);
    const getDisplayMedia = vi.fn(async () => display);
    const { created } = renderRoom({ getDisplayMedia });
    const socket = await joinWith(created);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    expect(screen.getByText("You're presenting")).toBeTruthy();
    expect(
      screen.getByLabelText("Preview of your shared screen").srcObject,
    ).toBe(display);
    expect(btn("Stop sharing").getAttribute("aria-pressed")).toBe("true");
    // screen apne slot par; camera bhi jata rehta hai
    expect(created.pcs[0].transceivers[2].sender.track).toBe(screenTrack);
    expect(created.pcs[0].transceivers[1].sender.track.label).toBe("camera");
    const started = socket.sent.filter((m) => m.data?.media).at(-1);
    expect(started.data.media.screen).toEqual({ on: true, mid: "2" });

    await act(async () => {
      fireEvent.click(btn("Stop sharing"));
    });
    expect(screenTrack.stopped).toBe(true);
    expect(screen.queryByText("You're presenting")).toBeNull();
    expect(btn("Share screen")).toBeTruthy();
    expect(
      socket.sent.filter((m) => m.data?.media).at(-1).data.media.screen.on,
    ).toBe(false);
  });

  it("puts another participant's shared screen on the big stage with camera tiles in a side strip", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    const pc = created.pcs[0];
    pc.receiveTrack(new FakeTrack("video", "host-cam"), pc.transceivers[1]);
    // sirf screen track aane se stage nahi badalta; signaling ka "on" chahiye
    await act(async () => {
      pc.receiveTrack(
        new FakeTrack("video", "host-screen"),
        pc.transceivers[2],
      );
    });
    expect(stage().classList.contains("presenting")).toBe(false);

    await peerMedia(socket, "p-host", {
      mic: true,
      camera: true,
      screen: { on: true, mid: "2" },
    });
    expect(stage().classList.contains("presenting")).toBe(true);
    expect(screen.getByText("Host Ali is presenting")).toBeTruthy();
    expect(
      screen.getByLabelText("Host Ali's shared screen").srcObject.getTracks()[0]
        .label,
    ).toBe("host-screen");
    const strip = screen.getByLabelText("Participants video");
    expect(strip.querySelectorAll("figure")).toHaveLength(3);

    await peerMedia(socket, "p-host", {
      mic: true,
      camera: true,
      screen: { on: false, mid: "2" },
    });
    expect(stage().classList.contains("presenting")).toBe(false);
    expect(stage().classList.contains("grid-4")).toBe(true);
    expect(screen.queryByText("Host Ali is presenting")).toBeNull();
  });

  it("goes back to the normal layout when the presenter leaves", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created);
    const pc = created.pcs[0];
    await act(async () =>
      pc.receiveTrack(new FakeTrack("video", "s"), pc.transceivers[2]),
    );
    await peerMedia(socket, "p-host", { screen: { on: true, mid: "2" } });
    expect(stage().classList.contains("presenting")).toBe(true);
    await act(async () =>
      socket.receive({ type: "peer_left", peer_id: "p-host" }),
    );
    expect(stage().classList.contains("grid-1")).toBe(true);
  });
});

describe("MeetingRoom screen sharing on devices without it (FR-015)", () => {
  it("disables Share screen and says why when getDisplayMedia is missing (mobile)", async () => {
    mockFetch(routes());
    const { created } = renderRoom({ getDisplayMedia: null });
    await joinWith(created);
    const share = btn("Share screen");
    expect(share.disabled).toBe(true);
    expect(share.querySelector(".meet-tooltip").textContent).toBe(
      SCREEN_UNSUPPORTED,
    );
    expect(
      screen.getByText("Screen sharing is not supported on this device.", {
        selector: "p",
      }),
    ).toBeTruthy();
    // message hataya ja sakta hai
    fireEvent.click(
      screen
        .getByText("Screen sharing is not supported on this device.", {
          selector: "p",
        })
        .closest(".meet-toast")
        .querySelector('button[aria-label="Dismiss"]'),
    );
    expect(
      screen.queryByText("Screen sharing is not supported on this device.", {
        selector: "p",
      }),
    ).toBeNull();
    expect(btn("Share screen").disabled).toBe(true);
  });

  it("explains a denied screen-share permission", async () => {
    mockFetch(routes());
    const getDisplayMedia = vi.fn(async () => {
      throw mediaError("NotAllowedError");
    });
    const { created } = renderRoom({ getDisplayMedia });
    await joinWith(created);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /Screen sharing was blocked or cancelled. To present, choose what to share and allow it/,
    );
    expect(btn("Share screen").getAttribute("aria-pressed")).toBe("false");
  });

  it("shows a generic reason when sharing fails for another reason", async () => {
    mockFetch(routes());
    const getDisplayMedia = vi.fn(async () => {
      throw mediaError("NotReadableError");
    });
    const { created } = renderRoom({ getDisplayMedia });
    await joinWith(created);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /Screen sharing could not be started/,
    );
  });
});

describe("MeetingRoom bottom bar, panels and popover (NFR-12)", () => {
  it("every control has an aria-label and a tooltip", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    await joinWith(created);
    const toolbar = screen.getByRole("toolbar", { name: "Meeting controls" });
    const buttons = [
      ...toolbar.querySelectorAll("button"),
      btn("Meeting details"),
    ];
    expect(buttons).toHaveLength(7);
    for (const b of buttons) {
      expect(b.getAttribute("aria-label")).toBeTruthy();
      expect(b.querySelector(".meet-tooltip").textContent).toBeTruthy();
      expect(b.querySelector("svg").getAttribute("aria-hidden")).toBe("true");
    }
    expect(btn("Leave").querySelector(".meet-tooltip").textContent).toBe(
      "Leave call",
    );
  });

  it("opens and closes the chat and participants panel from the buttons, close button and Escape", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    await joinWith(created);
    expect(screen.queryByRole("complementary")).toBeNull();

    fireEvent.click(btn("Chat"));
    expect(
      screen.getByRole("complementary", { name: "In-call messages" }),
    ).toBeTruthy();
    expect(btn("Chat").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn("Participants"));
    expect(screen.getByRole("complementary", { name: "People" })).toBeTruthy();
    expect(btn("Chat").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn("Participants"));
    expect(screen.queryByRole("complementary")).toBeNull();

    fireEvent.click(btn("Chat"));
    fireEvent.click(btn("Close panel"));
    expect(screen.queryByRole("complementary")).toBeNull();

    fireEvent.click(btn("Participants"));
    fireEvent.keyDown(btn("Participants"), { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(btn("Participants").querySelector(".meet-badge").textContent).toBe(
      "2",
    );
  });

  it("copies the share link from the meeting details popover (FR-013)", async () => {
    mockFetch(routes());
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { created } = renderRoom();
    await joinWith(created);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(btn("Meeting details"));
    const popover = screen.getByRole("dialog", { name: "Meeting info" });
    expect(popover.textContent).toMatch(MEETING.share_url);
    expect(popover.textContent).toMatch("CS-401 Parallel Computing");
    fireEvent.click(screen.getByRole("button", { name: "Copy meeting link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(MEETING.share_url),
    );
    expect(
      await screen.findByRole("button", { name: "Link copied" }),
    ).toBeTruthy();
    fireEvent.keyDown(popover, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("MeetingRoom leaving, removal and errors (FR-016, FR-017)", () => {
  it("drops the removed participant's tile and connection (FR-017 teardown)", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    expect(screen.getAllByText("Bilal")).toHaveLength(1);
    await act(async () =>
      socket.receive({ type: "peer_removed", peer_id: "p-other" }),
    );
    expect(created.pcs[1].closed).toBe(true);
    expect(created.pcs[0].closed).toBe(false);
    expect(screen.queryAllByText("Bilal")).toHaveLength(0);
    expect(screen.getAllByText("Host Ali").length).toBeGreaterThan(0);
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
    expect(screen.getAllByText("Host Ali")).toHaveLength(1);
    await act(async () =>
      socket.receive({ type: "peer_left", peer_id: "p-host" }),
    );
    expect(created.pcs[0].closed).toBe(true);
    expect(screen.queryAllByText("Host Ali")).toHaveLength(0);
    expect(btn("Participants").querySelector(".meet-badge").textContent).toBe(
      "1",
    );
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
    fireEvent.click(btn("Leave"));
    expect(screen.getByText("You left the meeting.")).toBeTruthy();
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(created.pcs[0].closed).toBe(true);
    expect(socket.closedWith).toBe(1000);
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

  it("picks grid classes, the presenter and avatar initials", () => {
    expect([1, 2, 3, 4, 5, 6].map(gridClass)).toEqual([
      "grid-1",
      "grid-2",
      "grid-4",
      "grid-4",
      "grid-6",
      "grid-6",
    ]);
    const room = {
      selfId: "p-me",
      participants: [ME, HOST, OTHER],
      peerMedia: { "p-host": { screen: true }, "p-other": { screen: true } },
      remoteScreens: { "p-other": {} },
    };
    // jis ki screen stream abhi nahi aayi wo stage par nahi
    expect(findPresenter(room)).toBe(OTHER);
    expect(findPresenter({ ...room, peerMedia: {} })).toBeNull();
    expect(initialOf("  sara")).toBe("S");
    expect(initialOf("")).toBe("?");
  });
});
