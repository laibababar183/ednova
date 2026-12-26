import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import ChatPanel from "./ChatPanel";

const BASE = "/api/courses/c1";
const SOURCE = {
  index: 1,
  title: "Lecture 3 MVC",
  source_type: "material",
  source_id: "s1",
  link: "https://classroom.google.com/c/demo/m/1/details",
  snippet: "MVC separates concerns",
  score: 0.61,
  cited: true,
};

/** API-06 ka fake jawab. */
function answer(overrides = {}) {
  return {
    session_id: "s-new",
    status: "answered",
    answer: "MVC separates concerns [1].",
    sources: [SOURCE],
    question_message_id: "m1",
    answer_message_id: "m2",
    sync_status: "success",
    last_synced_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

/** Question box mein text likh kar Ask dabata hai. */
function ask(text) {
  fireEvent.change(screen.getByLabelText("Your question"), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}

beforeEach(() => {
  window.localStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatPanel (FR-006, FR-007, UC-04)", () => {
  it("asks a question and shows the grounded answer with its sources", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-sessions`]: { body: { sessions: [] } },
      [`POST ${BASE}/chat`]: { body: answer() },
    });
    render(<ChatPanel courseId="c1" onSignedOut={vi.fn()} />);
    ask("What does MVC separate?");

    expect(await screen.findByText("MVC separates concerns [1].")).toBeTruthy();
    expect(screen.getByText("What does MVC separate?")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Lecture 3 MVC" });
    expect(link.getAttribute("href")).toBe(
      "https://classroom.google.com/c/demo/m/1/details",
    );
    expect(link.getAttribute("rel")).toContain("noopener");
    const post = calls.find((c) => c.method === "POST");
    expect(post.body).toEqual({ question: "What does MVC separate?" });
    expect(screen.getByLabelText("Your question").value).toBe("");
  });

  it("sends follow-ups in the same session", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-sessions`]: { body: { sessions: [] } },
      [`POST ${BASE}/chat`]: { body: answer() },
    });
    render(<ChatPanel courseId="c1" onSignedOut={vi.fn()} />);
    ask("Explain MVC");
    await screen.findByText("MVC separates concerns [1].");
    ask("What are its drawbacks?");
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(2),
    );
    expect(calls.filter((c) => c.method === "POST")[1].body).toEqual({
      question: "What are its drawbacks?",
      session_id: "s-new",
    });
  });

  it("shows the insufficient-content reply clearly (UC-04 4a)", async () => {
    mockFetch({
      [`GET ${BASE}/chat-sessions`]: { body: { sessions: [] } },
      [`POST ${BASE}/chat`]: {
        body: answer({
          status: "insufficient_course_content",
          answer: "I couldn't find this in this course's materials.",
          sources: [],
        }),
      },
    });
    const { container } = render(
      <ChatPanel courseId="c1" onSignedOut={vi.fn()} />,
    );
    ask("photosynthesis?");
    await screen.findByText("I couldn't find this in this course's materials.");
    expect(container.querySelector(".message.insufficient")).toBeTruthy();
    expect(screen.queryByText(/Sources/)).toBeNull();
  });

  it("does not send an empty question (UT-03)", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-sessions`]: { body: { sessions: [] } },
    });
    render(<ChatPanel courseId="c1" onSignedOut={vi.fn()} />);
    ask("   ");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "Please enter a question.",
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("keeps the question after an AI error so it can be retried", async () => {
    mockFetch({
      [`GET ${BASE}/chat-sessions`]: { body: { sessions: [] } },
      [`POST ${BASE}/chat`]: {
        status: 502,
        body: {
          error: "ai_unavailable",
          message: "The AI assistant is not responding. Please try again.",
        },
      },
    });
    render(<ChatPanel courseId="c1" onSignedOut={vi.fn()} />);
    ask("What is MVC?");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "not responding",
    );
    expect(screen.getByLabelText("Your question").value).toBe("What is MVC?");
  });

  it("opens a past conversation (FR-007)", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/chat-sessions`]: {
        body: {
          sessions: [
            {
              id: "s1",
              title: "Explain MVC",
              message_count: 2,
              created_at: "2026-12-01T10:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
            },
          ],
        },
      },
      [`GET ${BASE}/chat-history`]: {
        body: {
          messages: [
            {
              id: "m1",
              session_id: "s1",
              role: "user",
              content: "Explain MVC",
              sources: [],
              created_at: "2026-12-01T10:00:00Z",
            },
            {
              id: "m2",
              session_id: "s1",
              role: "assistant",
              content: "Old answer [1]",
              status: "answered",
              sources: [SOURCE],
              created_at: "2026-12-01T10:00:01Z",
            },
          ],
          page: 1,
          limit: 100,
          total: 2,
          has_more: false,
        },
      },
      [`POST ${BASE}/chat`]: { body: answer({ session_id: "s1" }) },
    });
    render(<ChatPanel courseId="c1" onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Explain MVC" }));
    expect(await screen.findByText("Old answer [1]")).toBeTruthy();
    ask("And its drawbacks?");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body.session_id).toBe(
        "s1",
      ),
    );
  });

  it("signs out when the session expired", async () => {
    mockFetch({
      [`GET ${BASE}/chat-sessions`]: {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in again." },
      },
    });
    const onSignedOut = vi.fn();
    render(<ChatPanel courseId="c1" onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});
