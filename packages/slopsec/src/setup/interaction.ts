export function shouldUseHeadlessMode(
  options: { headless?: boolean },
  streams: { stdinIsTTY?: boolean; stdoutIsTTY?: boolean } = {
    stdinIsTTY: process.stdin.isTTY,
    stdoutIsTTY: process.stdout.isTTY,
  },
): boolean {
  return options.headless === true || streams.stdinIsTTY !== true || streams.stdoutIsTTY !== true;
}
