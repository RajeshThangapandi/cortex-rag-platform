import { describe, it, expect } from "vitest";
import { formatBytes, formatPercent, cn } from "../src/lib/utils";

describe("Frontend utility functions", () => {
  it("formats byte sizes into human-readable strings", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1048576)).toBe("1.0 MB");
  });

  it("formats ratios into percentages", () => {
    expect(formatPercent(0.854)).toBe("85.4%");
    expect(formatPercent(1)).toBe("100.0%");
    expect(formatPercent(0)).toBe("0.0%");
  });

  it("merges Tailwind classes cleanly via cn", () => {
    expect(cn("p-2 text-xs", "p-4")).toBe("text-xs p-4");
  });
});
