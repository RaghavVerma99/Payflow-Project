import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBadge } from "./status";

describe("StatusBadge", () => {
  it("labels a succeeded payment", () => {
    render(<StatusBadge status="succeeded" kind="payment" />);
    expect(screen.getByText("Succeeded")).toBeInTheDocument();
  });

  it("falls back to the raw status for unknown values", () => {
    render(<StatusBadge status="mystery" kind="payment" />);
    expect(screen.getByText("mystery")).toBeInTheDocument();
  });
});
