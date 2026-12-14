import { describe, it, expect, vi } from "vitest";
import { redirect, type LoaderFunctionArgs } from "react-router";

import { login } from "../shopify.server";
import { loader } from "./auth.login";

vi.mock("../shopify.server", () => ({ login: vi.fn() }));

const load = (path: string) =>
  loader({
    request: new Request(`https://app.test${path}`),
  } as LoaderFunctionArgs);

describe("old login URL", () => {
  it("sends a visit without a shop to the landing page", async () => {
    vi.mocked(login).mockResolvedValue({});

    const response = await load("/auth/login");

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/");
  });

  it("keeps the redirect login() makes for a shop link", async () => {
    const install = redirect("https://admin.shopify.test/oauth/install");
    vi.mocked(login).mockRejectedValue(install);

    await expect(load("/auth/login?shop=a.myshopify.com")).rejects.toBe(
      install,
    );
  });
});
