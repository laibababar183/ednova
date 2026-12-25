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
import {
  activeShares,
  gridClass,
  initialOf,
  pickStage,
  pinFor,
} from "./meeting/layout";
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
    setCaptureHandleConfig: options.setCaptureHandleConfig ?? null,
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

const SHARE_CONSTRAINTS = {
  video: true,
  audio: false,
  selfBrowserSurface: "include",
  surfaceSwitching: "include",
};

/** Lobby se join karke "Share screen" dabata hai; display stream mein ek screen track. */
async function joinAndShare({ handleOfShared, peers = [HOST] } = {}) {
  const screenTrack = new FakeTrack("video", "screen");
  if (handleOfShared !== undefined) {
    screenTrack.getCaptureHandle = () =>
      handleOfShared ? { handle: handleOfShared, origin: "" } : null;
  }
  const display = new FakeStream([screenTrack]);
  const getDisplayMedia = vi.fn(async () => display);
  const setCaptureHandleConfig = vi.fn();
  const stream = cameraStream();
  const rendered = renderRoom({
    getDisplayMedia,
    setCaptureHandleConfig,
    getUserMedia: vi.fn(async () => stream),
  });
  const socket = await joinWith(rendered.created, peers);
  await act(async () => {
    fireEvent.click(btn("Share screen"));
  });
  return {
    ...rendered,
    socket,
    screenTrack,
    display,
    stream,
    getDisplayMedia,
    setCaptureHandleConfig,
  };
}

/** Host ki camera aur screen aati hai aur signaling se "screen on" (viewer ki halat). */
async function hostPresents(created, socket, age = 0) {
  await peerPresents(created, socket, 0, "p-host", "host", age);
}

/**
 * Peer (pcs[index]) ki camera aur screen aati hai, phir signaling se "screen on". `age` = share kitni der
 * se chal rahi (ms), takay tests mein tarteeb pakki ho.
 */
async function peerPresents(created, socket, index, peerId, prefix, age = 0) {
  const pc = created.pcs[index];
  await act(async () => {
    pc.receiveTrack(
      new FakeTrack("video", `${prefix}-cam`),
      pc.transceivers[1],
    );
    pc.receiveTrack(
      new FakeTrack("video", `${prefix}-screen`),
      pc.transceivers[2],
    );
  });
  await peerMedia(socket, peerId, {
    mic: true,
    camera: true,
    screen: { on: true, mid: "2", age },
  });
}

/** Stage par kis ki screen (label se). */
const stageLabel = () =>
  document.querySelector(".meet-stage-label")?.textContent || null;

/** Column ki chhoti share tiles ke button labels. */
const shareTiles = () =>
  [...document.querySelectorAll("button.meet-share-tile")].map((b) =>
    b.getAttribute("aria-label"),
  );

describe("MeetingRoom presenting (FR-015)", () => {
  it("the presenter also gets the big stage, '(You, presenting)' and Stop presenting, with tiles in the column", async () => {
    mockFetch(routes());
    const { created, socket, screenTrack, display, getDisplayMedia } =
      await joinAndShare();
    expect(getDisplayMedia).toHaveBeenCalledWith(SHARE_CONSTRAINTS);
    expect(stage().classList.contains("presenting")).toBe(true);
    expect(screen.getByText("Sara (You, presenting)")).toBeTruthy();
    expect(screen.queryByText(/is presenting/)).toBeNull();
    expect(
      screen.getByLabelText("Preview of your shared screen").srcObject,
    ).toBe(display);
    // right column: apni camera tile (preview nahi) aur host
    const strip = screen.getByLabelText("Participants video");
    const tiles = strip.querySelectorAll("figure");
    expect(tiles).toHaveLength(2);
    expect(tiles[0].textContent).toBe("You");
    expect(tiles[0].classList.contains("camera-off")).toBe(false);
    expect(tiles[0].querySelector("video").className).toBe("meet-video");
    // screen apne slot par, camera bhi jata rehta hai, sab ko "on"
    expect(created.pcs[0].transceivers[2].sender.track).toBe(screenTrack);
    expect(created.pcs[0].transceivers[1].sender.track.label).toBe("camera");
    expect(
      socket.sent.filter((m) => m.data?.media).at(-1).data.media.screen,
    ).toMatchObject({ on: true, mid: "2" });
    expect(btn("Stop sharing").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Stop presenting" }));
    expect(screenTrack.stopped).toBe(true);
    expect(stage().classList.contains("grid-2")).toBe(true);
    expect(screen.queryByText("Sara (You, presenting)")).toBeNull();
    expect(btn("Share screen").getAttribute("aria-pressed")).toBe("false");
    expect(
      socket.sent.filter((m) => m.data?.media).at(-1).data.media.screen.on,
    ).toBe(false);
  });

  it("the bottom-bar button and the browser's own Stop sharing both bring back the grid", async () => {
    mockFetch(routes());
    const first = await joinAndShare();
    await act(async () => {
      fireEvent.click(btn("Stop sharing"));
    });
    expect(first.screenTrack.stopped).toBe(true);
    expect(stage().classList.contains("grid-2")).toBe(true);
    cleanup();

    mockFetch(routes());
    const second = await joinAndShare();
    expect(stage().classList.contains("presenting")).toBe(true);
    await act(async () => second.screenTrack.endFromBrowser());
    expect(stage().classList.contains("grid-2")).toBe(true);
    expect(btn("Share screen")).toBeTruthy();
  });

  it("shows a 'You're presenting' card instead of a mirror preview when this same tab is shared", async () => {
    mockFetch(routes());
    // doosre tab ka share: is tab ka handle set hua, lekin track ka handle mukhtalif, to preview
    const { setCaptureHandleConfig } = await joinAndShare({
      handleOfShared: "another-tab",
    });
    const config = setCaptureHandleConfig.mock.calls[0][0];
    expect(config.exposeOrigin).toBe(false);
    expect(config.permittedOrigins).toEqual([window.location.origin]);
    expect(config.handle).toBeTruthy();
    expect(screen.getByLabelText("Preview of your shared screen")).toBeTruthy();
    expect(screen.queryByText("You're presenting")).toBeNull();
    cleanup();

    // ab shared track wahi handle lauta raha hai jo is tab ne set kiya
    mockFetch(routes());
    const screenTrack = new FakeTrack("video", "screen");
    const setConfig = vi.fn((c) => {
      screenTrack.getCaptureHandle = () => ({ handle: c.handle, origin: "" });
    });
    const { created } = renderRoom({
      getDisplayMedia: vi.fn(async () => new FakeStream([screenTrack])),
      setCaptureHandleConfig: setConfig,
    });
    await joinWith(created);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(screen.getByText("You're presenting")).toBeTruthy();
    expect(screen.getByText(/so the preview is hidden/)).toBeTruthy();
    expect(screen.queryByLabelText("Preview of your shared screen")).toBeNull();
    expect(screen.getByText("Sara (You, presenting)")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Stop presenting" }),
    ).toBeTruthy();
    // doosron ko screen phir bhi jati hai
    expect(created.pcs[0].transceivers[2].sender.track).toBe(screenTrack);
  });

  it("viewers see '<name> is presenting' on the big stage, tiles in the right column, no Stop button", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    const pc = created.pcs[0];
    // sirf screen track aane se stage nahi badalta; signaling ka "on" chahiye
    await act(async () => {
      pc.receiveTrack(
        new FakeTrack("video", "host-screen"),
        pc.transceivers[2],
      );
    });
    expect(stage().classList.contains("presenting")).toBe(false);

    await hostPresents(created, socket);
    expect(stage().classList.contains("presenting")).toBe(true);
    expect(screen.getByText("Host Ali is presenting")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Stop presenting" }),
    ).toBeNull();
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
    expect(stage().classList.contains("grid-4")).toBe(true);
    expect(screen.queryByText("Host Ali is presenting")).toBeNull();
  });

  it("opening the chat panel while presenting keeps the stage and column, panel on the far right", async () => {
    mockFetch(routes());
    await joinAndShare();
    fireEvent.click(btn("Chat"));
    const shell = document.querySelector(".meet-shell");
    expect(shell.classList.contains("with-panel")).toBe(true);
    // DOM order: stage section pehle, phir panel, phir bar (CSS grid columns: stage | panel)
    const kids = [...shell.children].map((el) => el.tagName.toLowerCase());
    expect(kids).toEqual(["section", "aside", "footer"]);
    expect(stage().classList.contains("presenting")).toBe(true);
    expect(screen.getByLabelText("Participants video")).toBeTruthy();
    expect(
      screen.getByRole("complementary", { name: "In-call messages" }),
    ).toBeTruthy();
  });

  it("goes back to the normal layout when the presenter leaves", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created);
    await hostPresents(created, socket);
    expect(stage().classList.contains("presenting")).toBe(true);
    await act(async () =>
      socket.receive({ type: "peer_left", peer_id: "p-host" }),
    );
    expect(stage().classList.contains("grid-1")).toBe(true);
  });
});

describe("MeetingRoom several people sharing at once (FR-015)", () => {
  it("two people share one after the other: the newest is on the stage, the first moves to the column with a name", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    await hostPresents(created, socket, 5_000);
    expect(stageLabel()).toBe("Host Ali is presenting");
    expect(shareTiles()).toEqual([]);

    await peerPresents(created, socket, 1, "p-other", "bilal", 0);
    expect(stageLabel()).toBe("Bilal is presenting");
    expect(
      screen.getByLabelText("Bilal's shared screen").srcObject.getTracks()[0]
        .label,
    ).toBe("bilal-screen");
    expect(shareTiles()).toEqual(["Show Host Ali's screen on the stage"]);
    expect(screen.getByLabelText("Host Ali's screen")).toBeTruthy();
    // share karne walon ke camera tiles bhi column mein apni jagah
    const strip = screen.getByLabelText("Participants video");
    expect(
      [...strip.querySelectorAll("figure .meet-name")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["You", "Host Ali", "Bilal"]);
  });

  it("when I share after someone else, my share takes the stage for me and theirs goes to the column", async () => {
    mockFetch(routes());
    const display = new FakeStream([new FakeTrack("video", "screen")]);
    const rendered = renderRoom({
      getDisplayMedia: vi.fn(async () => display),
    });
    const sock = await joinWith(rendered.created, [HOST]);
    await hostPresents(rendered.created, sock, 5_000);
    expect(stageLabel()).toBe("Host Ali is presenting");
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(stageLabel()).toBe("Sara (You, presenting)");
    expect(
      screen.getByLabelText("Preview of your shared screen").srcObject,
    ).toBe(display);
    expect(shareTiles()).toEqual(["Show Host Ali's screen on the stage"]);
    // dono shares ek saath: host ki screen meri taraf bhi aa rahi hai, aur meri screen host ko ja rahi hai
    expect(screen.getByLabelText("Host Ali's screen").srcObject).toBeTruthy();
    expect(rendered.created.pcs[0].transceivers[2].sender.track.label).toBe(
      "screen",
    );
  });

  it("clicking a small share swaps it with the stage only on my screen, and a newer share takes the stage again", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    await hostPresents(created, socket, 9_000);
    await peerPresents(created, socket, 1, "p-other", "bilal", 4_000);
    expect(stageLabel()).toBe("Bilal is presenting");

    const sentBefore = socket.sent.length;
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show Host Ali's screen on the stage",
      }),
    );
    expect(stageLabel()).toBe("Host Ali is presenting");
    expect(shareTiles()).toEqual(["Show Bilal's screen on the stage"]);
    // swap sirf local: kisi ko koi message nahi gaya
    expect(socket.sent.length).toBe(sentBefore);

    fireEvent.click(
      screen.getByRole("button", { name: "Show Bilal's screen on the stage" }),
    );
    expect(stageLabel()).toBe("Bilal is presenting");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show Host Ali's screen on the stage",
      }),
    );
    expect(stageLabel()).toBe("Host Ali is presenting");

    // Bilal ne share band karke dobara shuru ki: nayi share, pin toot jata hai
    await peerMedia(socket, "p-other", {
      mic: true,
      camera: true,
      screen: { on: false, mid: "2", age: null },
    });
    await peerMedia(socket, "p-other", {
      mic: true,
      camera: true,
      screen: { on: true, mid: "2", age: 0 },
    });
    expect(stageLabel()).toBe("Bilal is presenting");
  });

  it("when the stage share stops the other share takes the stage, and the grid returns when all stop", async () => {
    mockFetch(routes());
    const display = new FakeStream([new FakeTrack("video", "screen")]);
    const { created } = renderRoom({
      getDisplayMedia: vi.fn(async () => display),
    });
    const socket = await joinWith(created, [HOST]);
    await hostPresents(created, socket, 5_000);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    expect(stageLabel()).toBe("Sara (You, presenting)");

    // meri (stage wali) share band: host ki share stage par
    fireEvent.click(screen.getByRole("button", { name: "Stop presenting" }));
    expect(stageLabel()).toBe("Host Ali is presenting");
    expect(shareTiles()).toEqual([]);
    expect(stage().classList.contains("presenting")).toBe(true);

    await peerMedia(socket, "p-host", {
      mic: true,
      camera: true,
      screen: { on: false, mid: "2", age: null },
    });
    expect(stage().classList.contains("grid-2")).toBe(true);
    expect(stageLabel()).toBeNull();
  });

  it("when a column share stops, the stage stays and the tile disappears", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    await hostPresents(created, socket, 8_000);
    await peerPresents(created, socket, 1, "p-other", "bilal", 0);
    expect(shareTiles()).toEqual(["Show Host Ali's screen on the stage"]);
    await peerMedia(socket, "p-host", {
      mic: true,
      camera: true,
      screen: { on: false, mid: "2", age: null },
    });
    expect(stageLabel()).toBe("Bilal is presenting");
    expect(shareTiles()).toEqual([]);
  });

  it("a late joiner gets the shares in the right order from their age", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    // dono ki halat join ke foran baad aati hai; host ki share nayi (2s), Bilal ki purani (60s)
    await hostPresents(created, socket, 2_000);
    await peerPresents(created, socket, 1, "p-other", "bilal", 60_000);
    expect(stageLabel()).toBe("Host Ali is presenting");
    expect(shareTiles()).toEqual(["Show Bilal's screen on the stage"]);
  });

  it("my own share in the column shows a card instead of a mirror when I share this tab", async () => {
    mockFetch(routes());
    const screenTrack = new FakeTrack("video", "screen");
    const setConfig = vi.fn((c) => {
      screenTrack.getCaptureHandle = () => ({ handle: c.handle, origin: "" });
    });
    const { created } = renderRoom({
      getDisplayMedia: vi.fn(async () => new FakeStream([screenTrack])),
      setCaptureHandleConfig: setConfig,
    });
    const socket = await joinWith(created, [HOST]);
    await act(async () => {
      fireEvent.click(btn("Share screen"));
    });
    // host baad mein share karta hai: meri share column mein
    await hostPresents(created, socket, 0);
    expect(stageLabel()).toBe("Host Ali is presenting");
    const mine = screen.getByRole("button", {
      name: "Show your screen on the stage",
    });
    expect(mine.textContent).toMatch(/You're presenting/);
    expect(mine.querySelector("video")).toBeNull();
    fireEvent.click(mine);
    expect(stageLabel()).toBe("Sara (You, presenting)");
  });
});

describe("MeetingRoom host controls while presenting still work (FR-017, BR-06)", () => {
  it("a removed presenter's screen and connection are torn down and the grid returns", async () => {
    mockFetch(routes());
    const { created } = renderRoom();
    const socket = await joinWith(created, [HOST, OTHER]);
    await hostPresents(created, socket);
    expect(stage().classList.contains("presenting")).toBe(true);
    await act(async () =>
      socket.receive({ type: "peer_removed", peer_id: "p-host" }),
    );
    expect(created.pcs[0].closed).toBe(true);
    expect(created.pcs[1].closed).toBe(false);
    expect(stage().classList.contains("grid-2")).toBe(true);
    expect(screen.queryByText("Host Ali is presenting")).toBeNull();
  });

  it("if I am removed while presenting, my screen, camera and connections all stop", async () => {
    mockFetch(routes());
    const { created, socket, screenTrack, stream } = await joinAndShare();
    await act(async () =>
      socket.receive({ type: "peer_removed", peer_id: "p-me" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /You were removed from this meeting/,
    );
    expect(screenTrack.stopped).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(created.pcs[0].closed).toBe(true);
    expect(screen.queryByRole("button", { name: "Rejoin" })).toBeNull();
  });

  it("when the host ends the meeting during a share everyone sees it ended and media stops", async () => {
    mockFetch(routes());
    const { created, socket, screenTrack, stream } = await joinAndShare();
    await act(async () => {
      socket.receive({
        type: "error",
        code: "meeting_ended",
        message: "This meeting has ended.",
      });
      socket.serverClose(4410);
    });
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /This meeting has ended./,
    );
    expect(screenTrack.stopped).toBe(true);
    expect(stream.getTracks().every((t) => t.stopped)).toBe(true);
    expect(created.pcs[0].closed).toBe(true);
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

  it("picks grid classes, the shares in start order, the stage share and avatar initials", () => {
    expect([1, 2, 3, 4, 5, 6].map(gridClass)).toEqual([
      "grid-1",
      "grid-2",
      "grid-4",
      "grid-4",
      "grid-6",
      "grid-6",
    ]);
    const hostScreen = { id: "host" };
    const otherScreen = { id: "other" };
    const mine = { id: "mine" };
    const room = {
      selfId: "p-me",
      self: ME,
      participants: [ME, HOST, OTHER],
      peerMedia: {
        "p-host": { screen: true, screenStartedAt: 300 },
        "p-other": { screen: true, screenStartedAt: 100 },
      },
      remoteScreens: { "p-host": hostScreen, "p-other": otherScreen },
      sharing: true,
      screenStream: mine,
      screenStartedAt: 200,
    };
    const shares = activeShares(room);
    // purani pehle, nayi aakhir mein (apni share bhi)
    expect(shares.map((sh) => [sh.key, sh.name, sh.self])).toEqual([
      ["p-other", "Bilal", false],
      ["self", "Sara", true],
      ["p-host", "Host Ali", false],
    ]);
    expect(shares[2].stream).toBe(hostScreen);
    // jis ki screen stream abhi nahi aayi ya signaling "off" ho wo shamil nahi
    expect(
      activeShares({ ...room, remoteScreens: {}, sharing: false }).length,
    ).toBe(0);
    expect(activeShares(null)).toEqual([]);

    // stage: sab se nayi; click (pin) ke baad wo, jab tak nayi share na aaye
    expect(pickStage(shares, null).key).toBe("p-host");
    const pin = pinFor(shares, "p-other");
    expect(pin).toEqual({ key: "p-other", since: 300 });
    expect(pickStage(shares, pin).key).toBe("p-other");
    const newer = [...shares, { key: "p-x", startedAt: 400 }];
    expect(pickStage(newer, pin).key).toBe("p-x");
    // pinned share band ho gayi to sab se nayi
    expect(pickStage(shares.slice(1), pin).key).toBe("p-host");
    expect(pickStage([], null)).toBeNull();

    expect(initialOf("  sara")).toBe("S");
    expect(initialOf("")).toBe("?");
  });
});
