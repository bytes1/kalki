import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { ProfilePanel } from "@/components/profile/profile-panel";
import { ErrorState, FeedSkeleton } from "@/components/shared/states";
import { HomeFeed } from "@/components/social/home-feed";
import { draftKey, PostComposer } from "@/components/social/post-composer";
import { featureFlags } from "@/lib/features";
import type { Publication } from "@/lib/social";

const profileFixture = {
  id: "6e689c27-7c0f-4fb8-8e32-2724bda94a10",
  handle: "preview",
  displayName: "Preview fixture",
  bio: "Profile component test",
  website: "https://example.com",
  joined: { label: "December 2026", dateTime: "2026-12-12" },
};
const preview: Publication = {
  id: "preview-fixture",
  author: profileFixture,
  createdAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z",
  parentId: null, rootId: null, depth: 0, version: 1, deleted: false, contentWarning: null, replies: 0, media: [],
  text: "A publication fixture for render verification.",
};

describe("social shell", () => {
  it("renders the empty public feed and no publication fixtures by default", () => {
    render(<HomeFeed />);
    expect(screen.getByRole("heading", { name: "Your feed starts here" })).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("renders ordinary publications and leaves deferred event kinds inactive", () => {
    render(<HomeFeed forYou={[{ kind: "publication", publication: preview }, { kind: "market", id: "unavailable" }]} />);
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText(preview.text!)).toBeVisible();
    expect(screen.getByRole("button", { name: "Like unavailable" })).toBeDisabled();
  });

  it("reveals warned text as text without creating elements from user markup", () => {
    const text = "<img src=x onerror=alert(1)><script>alert(1)</script>";
    const { container } = render(<HomeFeed forYou={[{
      kind: "publication", publication: { ...preview, text, contentWarning: "Test warning" },
    }]} />);
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reveal publication" }));
    expect(screen.getByText(text)).toBeVisible();
    expect(container.querySelector("script, [onerror]")).toBeNull();
  });

  it("persists local draft text without enabling publication", () => {
    const { unmount } = render(<PostComposer />);
    fireEvent.change(screen.getByRole("textbox", { name: "Create a post" }), { target: { value: "Keep this draft" } });
    expect(screen.getByText("15/2000")).toBeVisible();
    expect(localStorage.getItem(draftKey)).toBe("Keep this draft");
    expect(screen.getByRole("button", { name: /^Publish$/ })).toBeDisabled();
    unmount();

    render(<PostComposer />);
    expect(screen.getByRole("textbox", { name: "Create a post" })).toHaveValue("Keep this draft");
  });

  it("shows profile details without inventing follower data or enabling actions", () => {
    render(<ProfilePanel profile={profileFixture} />);
    expect(screen.getByRole("heading", { name: "Preview fixture" })).toBeVisible();
    expect(screen.getByRole("link", { name: "example.com" })).toHaveAttribute("href", "https://example.com/");
    expect(screen.queryByText("Followers")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Follow$/ })).toBeDisabled();
  });

  it("exposes the loading state and retries recoverable errors", () => {
    const retry = vi.fn();
    render(<><FeedSkeleton /><ErrorState retry={retry} /></>);
    expect(screen.getByRole("region", { name: "Loading publications" })).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("reports frontend health without requiring application services", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", service: "kalki-web" });
    expect(featureFlags).toMatchObject({
      localComposer: true, walletAuth: true, publications: true, payments: false, spotTrading: false, predictions: false,
    });
  });
});
