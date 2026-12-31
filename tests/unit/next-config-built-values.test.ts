/**
 * The value the build writes for Admin, Settings: the address of the editor's files, which the page shows as built in
 * (src/lib/settings/screen.ts reads it). The file sets the variable before it loads next.config.ts, as a build does.
 */
import { expect, test } from "bun:test";

test("the editor's address of the build is written into Studio", async () => {
  process.env.NEXT_PUBLIC_MONACO_VS_PATH = "/assets/vs";
  const { default: nextConfig } = await import("../../next.config");
  expect(nextConfig.env?.NEXT_PUBLIC_BUILT_MONACO_VS_PATH).toBe("/assets/vs");
});
