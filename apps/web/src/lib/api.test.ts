import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, setApiKey } from "./api";

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("api client", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setApiKey(null);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns parsed payloads on success", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { status: "ok", object: "overview" }),
    );

    const result = await api.overview();

    expect(result).toEqual({ status: "ok", object: "overview" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("wraps network failures in an ApiError with code network_error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(api.overview()).rejects.toMatchObject({
      status: 0,
      code: "network_error",
    });
  });

  it("surfaces the API error envelope", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, {
        error: {
          code: "unauthorized",
          message: "Missing or invalid API key.",
          request_id: "req_123",
        },
      }),
    );

    await expect(api.overview()).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
      message: "Missing or invalid API key.",
    });
  });
});
