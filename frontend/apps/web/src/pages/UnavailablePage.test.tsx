import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { UNAVAILABLE_FEATURES, UnavailablePage } from "./UnavailablePage";

describe("UnavailablePage", () => {
  it("labels each future feature with its planned phase", () => {
    expect(UNAVAILABLE_FEATURES.length).toBeGreaterThan(0);
    for (const feature of UNAVAILABLE_FEATURES) {
      expect(feature.phase).toBeGreaterThanOrEqual(2);
      expect(feature.path).toMatch(/^\//);
    }
  });

  it("renders an honest unavailable state without pretending data exists", () => {
    const feature = UNAVAILABLE_FEATURES.find((f) => f.path === "/risk")!;
    render(<UnavailablePage feature={feature} />);

    expect(screen.getByRole("heading", { name: "Risk Analysis" })).toBeInTheDocument();
    expect(screen.getByText(`Phase ${feature.phase}`)).toBeInTheDocument();
    expect(
      screen.getByText(/This capability is planned and not available yet/i),
    ).toBeInTheDocument();
  });
});
