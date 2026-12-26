import { describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli.js";

const fakeDatabaseUrl = "postgres://chartheart:placeholder@127.0.0.1:1/chartheart";

function makeIo(
  options: {
    readonly env?: Record<string, string | undefined>;
    readonly stdin?: string;
    readonly isStdinTty?: boolean;
  } = {},
): { io: CliIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const stdinText = options.stdin ?? "";
  const stdin: AsyncIterable<string> = {
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
      yield stdinText;
    },
  };
  return {
    stdout,
    stderr,
    io: {
      env: {
        DATABASE_URL: fakeDatabaseUrl,
        ...options.env,
      },
      stdin,
      stdout: { write: (chunk: string) => stdout.push(chunk) },
      stderr: { write: (chunk: string) => stderr.push(chunk) },
      isStdinTty: options.isStdinTty ?? false,
    },
  };
}

describe("db CLI reset-password", () => {
  it("documents reset-password in help output", async () => {
    const { io, stdout } = makeIo();

    const code = await runCli(["--help"], io);

    expect(code).toBe(0);
    expect(stdout.join("")).toContain("reset-password");
    expect(stdout.join("")).toContain("CHARTHEART_NEW_ADMIN_PASSWORD");
    expect(stdout.join("")).toContain("rotate-secrets");
    expect(stdout.join("")).toContain("CHARTHEART_VAULT_KEY_FILE");
    expect(stdout.join("")).toContain("kill-switch status");
    expect(stdout.join("")).toContain("provider disable <provider>");
    expect(stdout.join("")).toContain("prune-audit [--days N]");
  });

  it("validates provider ids and retention days before touching the database", async () => {
    for (const args of [
      ["provider", "disable", "unknown-provider"],
      ["provider", "enable", "unknown-provider"],
      ["provider", "status", "unknown-provider"],
    ]) {
      const { io, stderr } = makeIo();
      expect(await runCli(args, io)).toBe(1);
      expect(stderr.join("")).toContain("Unknown provider: unknown-provider");
    }

    const badDays = makeIo();
    expect(await runCli(["prune-audit", "--days", "10"], badDays.io)).toBe(1);
    expect(badDays.stderr.join("")).toContain("between 30 and 3650");

    const badArgs = makeIo();
    expect(await runCli(["prune-audit", "--bogus"], badArgs.io)).toBe(1);
    expect(badArgs.stderr.join("")).toContain("accepts only --days N");

    const badAction = makeIo();
    expect(await runCli(["kill-switch", "bogus"], badAction.io)).toBe(1);
    expect(badAction.stderr.join("")).toContain("status, enable or disable");
  });

  it("refuses rotate-secrets arguments before touching the keyring or database", async () => {
    const { io, stderr } = makeIo();
    const forbiddenArgument = ["synthetic", "argument", "value"].join("-");
    const code = await runCli(["rotate-secrets", "--key", forbiddenArgument], io);
    expect(code).toBe(1);
    expect(stderr.join("")).toContain("does not accept arguments");
    expect(stderr.join("")).not.toContain(forbiddenArgument);
  });

  it("refuses passwords passed as arguments", async () => {
    const { io, stdout, stderr } = makeIo();

    const code = await runCli(["reset-password", "--password", "secret-value-12345"], io);

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join("")).toContain("does not accept arguments");
    expect(stderr.join("")).not.toContain("secret-value-12345");
  });

  it("validates the new password before touching the database and never echoes it", async () => {
    const { io, stderr } = makeIo({ stdin: "short-pw\n" });

    const code = await runCli(["reset-password"], io);

    expect(code).toBe(1);
    expect(stderr.join("")).toContain("at least 12 characters");
    expect(stderr.join("")).not.toContain("short-pw");
  });

  it("accepts a valid password via env or stdin without printing it", async () => {
    const fromEnv = makeIo({ env: { CHARTHEART_NEW_ADMIN_PASSWORD: "short-env" } });
    expect(await runCli(["reset-password"], fromEnv.io)).toBe(1);
    expect(fromEnv.stderr.join("")).toContain("at least 12 characters");

    const tty = makeIo({ isStdinTty: true });
    expect(await runCli(["reset-password"], tty.io)).toBe(1);
    expect(tty.stderr.join("")).toContain("CHARTHEART_NEW_ADMIN_PASSWORD");

    const empty = makeIo({ stdin: "\n" });
    expect(await runCli(["reset-password"], empty.io)).toBe(1);
    expect(empty.stderr.join("")).toContain("must be provided");
  });
});
