import { describe, expect, it } from "vitest";
import { REDACT_CENSOR, createLogger } from "@chartheart/shared";

function captureLogs(): { lines: string[]; destination: { write(line: string): void } } {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(line: string): void {
        lines.push(line);
      },
    },
  };
}

describe("structured logging redaction", () => {
  it("writes JSON lines and redacts authorization, cookies and credential fields", () => {
    const capture = captureLogs();
    const logger = createLogger({ level: "info", destination: capture.destination });

    const authSecret = ["Bearer", "synthetic", "auth"].join("-");
    const cookieSecret = ["session", "synthetic", "cookie"].join("=");
    const apiKeySecret = ["synthetic", "api", "key"].join("-");
    const passwordSecret = ["synthetic", "password", "value"].join("-");
    const tokenSecret = ["synthetic", "token", "value"].join("-");
    const databaseSecret = ["postgres", "://", "user", ":", "synthetic", "-db-pw", "@db/app"].join("");
    const nestedSecret = ["synthetic", "nested", "secret"].join("-");
    const providerSecret = ["synthetic", "provider", "key", "value"].join("-");
    const vaultSecret = ["synthetic", "vault", "master", "value"].join("-");
    const apiSecretValue = ["synthetic", "api", "secret", "value"].join("-");

    logger.info(
      {
        req: {
          headers: {
            authorization: authSecret,
            cookie: cookieSecret,
            "x-api-key": apiKeySecret,
            "apca-api-key-id": apiKeySecret,
            "apca-api-secret-key": apiSecretValue,
          },
        },
        res: { headers: { "set-cookie": cookieSecret } },
        headers: {
          authorization: authSecret,
          cookie: cookieSecret,
          "x-auth-token": tokenSecret,
          "apca-api-key-id": apiKeySecret,
          "apca-api-secret-key": apiSecretValue,
        },
        password: passwordSecret,
        token: tokenSecret,
        apiKey: apiKeySecret,
        apiSecret: apiSecretValue,
        providerApiKey: providerSecret,
        provider_key: providerSecret,
        vaultKey: vaultSecret,
        master_key: vaultSecret,
        credentials: { username: "operator", password: passwordSecret },
        databaseUrl: databaseSecret,
        nested: {
          password: passwordSecret,
          token: tokenSecret,
          apiKey: apiKeySecret,
          api_secret: apiSecretValue,
          providerSecretValue: providerSecret,
          vault_key: vaultSecret,
          credentials: nestedSecret,
          databaseUrl: databaseSecret,
        },
      },
      "redaction fixture",
    );

    expect(capture.lines).toHaveLength(1);
    const line = capture.lines[0] ?? "";
    const parsed = JSON.parse(line) as Record<string, unknown>;

    expect(parsed.msg).toBe("redaction fixture");
    expect(line).toContain(REDACT_CENSOR);
    for (const secret of [
      authSecret,
      cookieSecret,
      apiKeySecret,
      apiSecretValue,
      passwordSecret,
      tokenSecret,
      databaseSecret,
      nestedSecret,
      providerSecret,
      vaultSecret,
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(parsed.password).toBe(REDACT_CENSOR);
    expect(parsed.token).toBe(REDACT_CENSOR);
    expect(parsed.apiKey).toBe(REDACT_CENSOR);
    expect(parsed.apiSecret).toBe(REDACT_CENSOR);
    expect(parsed.databaseUrl).toBe(REDACT_CENSOR);
  });

  it("keeps ordinary operational fields readable in JSON logs", () => {
    const capture = captureLogs();
    const logger = createLogger({ level: "info", destination: capture.destination });

    logger.info({ service: "worker", jobId: "job-1", attempts: 2 }, "job claimed");

    const parsed = JSON.parse(capture.lines[0] ?? "{}") as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: 30,
      service: "worker",
      jobId: "job-1",
      attempts: 2,
      msg: "job claimed",
    });
  });
});
