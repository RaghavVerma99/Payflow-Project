import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { RunbookPage } from "./runbook";

describe("RunbookPage", () => {
  it("links to operations, API docs, and health and includes key procedures", () => {
    render(
      <MemoryRouter>
        <RunbookPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Runbook" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Operations" })).toHaveAttribute(
      "href",
      "/ops",
    );
    expect(screen.getByRole("link", { name: "API docs" })).toHaveAttribute(
      "href",
      "/docs",
    );
    expect(screen.getByRole("link", { name: "Health" })).toHaveAttribute(
      "href",
      "/health",
    );
    expect(screen.getAllByText(/npm run load:test/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/docs\/LOAD_TEST_BASELINE.md/).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/X-Payflow-Delivery/, { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/localhost:3001/)).not.toBeInTheDocument();
  });
});
