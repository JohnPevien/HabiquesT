import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import SignInPage from "./page";

type AuthResult = {
  data: null;
  error: { message?: string } | null;
};

const mocks = vi.hoisted(() => ({
  social: vi.fn(async (): Promise<AuthResult> => ({
    data: null,
    error: null,
  })),
  magicLink: vi.fn(async (): Promise<AuthResult> => ({
    data: null,
    error: null,
  })),
  emailOtp: vi.fn(async (): Promise<AuthResult> => ({
    data: null,
    error: null,
  })),
}));

vi.mock("@/lib/auth/client", () => ({
  authClient: {
    signIn: {
      social: mocks.social,
      magicLink: mocks.magicLink,
      emailOtp: mocks.emailOtp,
    },
  },
}));

async function submitEmail(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Email"), "player@example.com");
  await user.click(screen.getByRole("button", { name: /send magic link/i }));
}

describe("SignInPage email magic link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.social.mockResolvedValue({ data: null, error: null });
    mocks.magicLink.mockResolvedValue({ data: null, error: null });
    mocks.emailOtp.mockResolvedValue({ data: null, error: null });
  });

  test("sends a magic link via signIn.magicLink, never the OTP endpoint", async () => {
    const user = userEvent.setup();
    render(<SignInPage />);

    await submitEmail(user);

    expect(mocks.magicLink).toHaveBeenCalledTimes(1);
    expect(mocks.magicLink).toHaveBeenCalledWith({
      email: "player@example.com",
      callbackURL: "/",
    });
    // sign-in/email-otp requires an `otp` field this form never collects.
    expect(mocks.emailOtp).not.toHaveBeenCalled();
    expect(await screen.findByText(/magic link sent to/i)).toBeInTheDocument();
    expect(screen.getByText(/player@example\.com/)).toBeInTheDocument();
  });

  test("shows the server error message and keeps the form for a retry", async () => {
    const user = userEvent.setup();
    mocks.magicLink.mockResolvedValueOnce({
      data: null,
      error: { message: "Email rate limited. Wait a minute." },
    });
    render(<SignInPage />);

    await submitEmail(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Email rate limited. Wait a minute.",
    );
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /send magic link/i }),
    ).toBeEnabled();
  });

  test("falls back to generic copy when the error has no message", async () => {
    const user = userEvent.setup();
    mocks.magicLink.mockResolvedValueOnce({
      data: null,
      error: {},
    });
    render(<SignInPage />);

    await submitEmail(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not send the link. Try again.",
    );
  });

  test("a thrown network failure surfaces an alert and re-enables retry", async () => {
    const user = userEvent.setup();
    mocks.magicLink.mockRejectedValueOnce(new Error("network down"));
    render(<SignInPage />);

    await submitEmail(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not send the link. Try again.",
    );
    expect(
      screen.getByRole("button", { name: /send magic link/i }),
    ).toBeEnabled();
  });

  test("Google sign-in still uses the social flow", async () => {
    const user = userEvent.setup();
    render(<SignInPage />);

    await user.click(
      screen.getByRole("button", { name: /continue with google/i }),
    );

    expect(mocks.social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/",
    });
    expect(mocks.magicLink).not.toHaveBeenCalled();
  });

  test("a thrown Google failure alerts and does not leave the button pending", async () => {
    const user = userEvent.setup();
    mocks.social.mockRejectedValueOnce(new Error("popup blocked"));
    render(<SignInPage />);

    await user.click(
      screen.getByRole("button", { name: /continue with google/i }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google sign-in failed. Try again.",
    );
    expect(
      screen.getByRole("button", { name: /continue with google/i }),
    ).toBeEnabled();
  });
});
