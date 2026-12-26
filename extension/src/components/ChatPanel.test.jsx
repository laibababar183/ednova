import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHATS_KEY, setChatSessionId } from "../chatStore";
import { saveSession } from "../session";
import { SessionContext } from "../session-context";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import ChatPanel from "./ChatPanel";

const USER = { id: "u1", name: "Ali", email: "a@example.com" };
const COURSE = {
  id: "c1",
  name: "Parallel and Distributed Computing",
  sync_status: "success",
};
const BASE = "/api/courses/c1";
const SOURCE = {
  index: 1,
  title: "MPI lecture",
  source_type: "material",
  source_id: "s1",
  link: "https://classroom.google.com/c/demo/m/1/details",
  snippet: "MPI is a message passing interface",
  score: 0.5,
  cited: true,
};

/** API-06 ka fake jawab. */
function answer(overrides = {}) {
  return {
    session_id: "s-new",
    status: "answered",
    answer: "MPI ek message passing interface hai [1].",
    sources: [SOURCE],
    question_message_id: "m1",
    answer_message_id: "m2",
    sync_status: "success",
    last_synced_at: null,
    ...overrides,
  };
}

/** Signed-in context ke saath render. */
function renderChat(handleError = (err) => err.message) {
  return render(
    <SessionContext.Provider
      value={{ user: USER, signOut: vi.fn(), handleError }}
    >
      <ChatPanel course={COURSE} />
    </SessionContext.Provider>,
  );
}

/** Sawal likh kar Ask. */
function ask(text) {
  fireEvent.change(
    screen.getByRole("textbox", { name: "Ask a question about this course" }),
    {
      target: { value: text },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}

let chrome;
beforeEach(async () => {
  chrome = installFakeChrome();
  await saveSession({
    access_token: "ednova-jwt",
    expires_in: 3600,
    user: USER,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatPanel (FR-027, FR-006, UC-04)", () => {
  it("IT-03: sends the question to the selected course and shows the answer with sources", async () => {
    const { calls } = mockFetch({ [`POST ${BASE}/chat`]: { body: answer() } });
    renderChat();
    await screen.findByText(
      /Ask a question about this course\. Answers come only/,
    );
    ask("Mpi kia hota");

    expect(
      await screen.findByText("MPI ek message passing interface hai [1]."),
    ).toBeTruthy();
    expect(screen.getByText("Mpi kia hota")).toBeTruthy();
    const link = screen.getByRole("link", { name: "MPI lecture" });
    expect(link.getAttribute("href")).toBe(
      "https://classroom.google.com/c/demo/m/1/details",
    );
    expect(link.getAttribute("rel")).toContain("noopener");
    const post = calls.find((c) => c.method === "POST");
    expect(post.path).toBe(`${BASE}/chat`);
    expect(post.body).toEqual({ question: "Mpi kia hota" });
    expect(post.headers.Authorization).toBe("Bearer ednova-jwt");
    expect(chrome.data[CHATS_KEY]).toEqual({
      userId: "u1",
      byCourse: { c1: "s-new" },
    });
  });

  it("sends follow-ups in the same conversation (FR-007)", async () => {
    const { calls } = mockFetch({ [`POST ${BASE}/chat`]: { body: answer() } });
    renderChat();
    await screen.findByText(/Answers come only/);
    ask("What is MPI?");
    await screen.findByText("MPI ek message passing interface hai [1].");
    ask("iske nuqsanaat?");
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(2),
    );
    expect(calls.filter((c) => c.method === "POST")[1].body).toEqual({
      question: "iske nuqsanaat?",
      session_id: "s-new",
    });
  });

  it("restores the saved conversation when the popup opens again", async () => {
    await setChatSessionId("u1", "c1", "s-old");
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-history`]: {
        body: {
          messages: [
            {
              id: "m1",
              session_id: "s-old",
              role: "user",
              content: "Old question",
              sources: [],
              created_at: "x",
            },
            {
              id: "m2",
              session_id: "s-old",
              role: "assistant",
              content: "Old answer [1]",
              status: "answered",
              sources: [SOURCE],
              created_at: "x",
            },
          ],
          page: 1,
          limit: 100,
          total: 2,
          has_more: false,
        },
      },
    });
    renderChat();
    expect(await screen.findByText("Old answer [1]")).toBeTruthy();
    expect(calls[0].search).toContain("session_id=s-old");
  });

  it("loads the latest page of a long conversation", async () => {
    await setChatSessionId("u1", "c1", "s-long");
    const msg = (id, content) => ({
      id,
      session_id: "s-long",
      role: "user",
      content,
      sources: [],
      created_at: "x",
    });
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-history`]: () =>
        calls.length === 1
          ? {
              body: {
                messages: [msg("a", "first")],
                page: 1,
                limit: 100,
                total: 250,
                has_more: true,
              },
            }
          : {
              body: {
                messages: [msg("z", "latest")],
                page: 3,
                limit: 100,
                total: 250,
                has_more: false,
              },
            },
    });
    renderChat();
    expect(await screen.findByText("latest")).toBeTruthy();
    expect(calls[1].search).toContain("page=3");
    expect(screen.queryByText("first")).toBeNull();
  });

  it("starts fresh when the saved conversation no longer exists", async () => {
    await setChatSessionId("u1", "c1", "s-gone");
    mockFetch({
      [`GET ${BASE}/chat-history`]: {
        status: 404,
        body: {
          error: "chat_session_not_found",
          message: "This conversation was not found.",
        },
      },
    });
    renderChat();
    expect(await screen.findByText(/Answers come only/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(chrome.data[CHATS_KEY].byCourse).toEqual({});
  });

  it("New chat forgets the current conversation", async () => {
    const { calls } = mockFetch({ [`POST ${BASE}/chat`]: { body: answer() } });
    renderChat();
    await screen.findByText(/Answers come only/);
    ask("What is MPI?");
    await screen.findByText("MPI ek message passing interface hai [1].");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await screen.findByText(/Answers come only/);
    ask("Another question");
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(2),
    );
    expect(calls.filter((c) => c.method === "POST")[1].body).toEqual({
      question: "Another question",
    });
  });

  it("marks the insufficient-content reply (UC-04 4a)", async () => {
    mockFetch({
      [`POST ${BASE}/chat`]: {
        body: answer({
          status: "insufficient_course_content",
          answer: "I couldn't find this in this course's materials.",
          sources: [],
        }),
      },
    });
    const { container } = renderChat();
    await screen.findByText(/Answers come only/);
    ask("chicken biryani kaise banate hain?");
    await screen.findByText("I couldn't find this in this course's materials.");
    expect(container.querySelector(".message.insufficient")).toBeTruthy();
    expect(screen.queryByText(/Sources/)).toBeNull();
  });

  it("does not send an empty question (UT-03)", async () => {
    const { calls } = mockFetch({});
    renderChat();
    await screen.findByText(/Answers come only/);
    ask("   ");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Please enter a question.",
    );
    expect(calls).toHaveLength(0);
  });

  it("keeps the question after an error so it can be retried (429/502)", async () => {
    mockFetch({
      [`POST ${BASE}/chat`]: {
        status: 429,
        body: {
          error: "too_many_requests",
          message: "You are sending requests too quickly.",
        },
      },
    });
    renderChat();
    await screen.findByText(/Answers come only/);
    ask("What is MPI?");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You are sending requests too quickly.",
    );
    expect(screen.getByRole("textbox").value).toBe("What is MPI?");
  });

  it("sends with Enter but not with Shift+Enter", async () => {
    const { calls } = mockFetch({ [`POST ${BASE}/chat`]: { body: answer() } });
    renderChat();
    await screen.findByText(/Answers come only/);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "What is MPI?" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(calls).toHaveLength(0);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("hands a 401 to the popup", async () => {
    mockFetch({
      [`POST ${BASE}/chat`]: {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    const handleError = vi.fn(() => null);
    renderChat(handleError);
    await screen.findByText(/Answers come only/);
    ask("What is MPI?");
    await waitFor(() => expect(handleError).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
