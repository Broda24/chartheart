import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const fixtureScript = fileURLToPath(
  new URL("../../../scripts/ai-fixture-server.mjs", import.meta.url),
);
const children: ChildProcess[] = [];

afterEach(() => {
  while (children.length > 0) {
    const child = children.pop();
    if (child !== undefined && child.exitCode === null) {
      child.kill("SIGTERM");
    }
  }
});

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        server.close();
        reject(new Error("Could not allocate a fixture port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function startFixtureServer(): Promise<string> {
  const port = await findFreePort();
  const child = spawn(process.execPath, [fixtureScript], {
    env: { ...process.env, PORT: String(port), FIXTURE_CHUNK_DELAY_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`AI fixture did not start: ${output}`));
    }, 5_000);
    child.stdout?.on("data", (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.includes("AI fixture server listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`AI fixture exited early with code ${String(code)}`));
    });
  });
  return `http://127.0.0.1:${String(port)}`;
}

describe("deterministic AI fixture server contract", () => {
  it("serves provider-specific model lists, streaming chat completions and secret-free request metadata", async () => {
    const baseUrl = await startFixtureServer();
    const cloudModels = await fetch(`${baseUrl}/v1/models`, {
      headers: { authorization: "Bearer synthetic-cloud-key" },
    });
    expect(cloudModels.status).toBe(200);
    expect(await cloudModels.json()).toEqual({
      object: "list",
      data: [{ id: "chartheart-cloud-model", object: "model" }],
    });
    const ollamaModels = await fetch(`${baseUrl}/ollama/v1/models`);
    expect(ollamaModels.status).toBe(200);
    expect(await ollamaModels.json()).toEqual({
      object: "list",
      data: [
        { id: "chartheart-local-model", object: "model" },
        { id: "chartheart-fail-model", object: "model" },
      ],
    });
    const vllmModels = await fetch(`${baseUrl}/vllm/v1/models`);
    expect(await vllmModels.json()).toMatchObject({
      data: [{ id: "chartheart-vllm-model", object: "model" }],
    });

    const chat = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic-cloud-key",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "chartheart-cloud-model",
        stream: true,
        messages: [{ role: "user", content: "Explain the setup" }],
      }),
    });
    expect(chat.status).toBe(200);
    expect(chat.headers.get("content-type")).toContain("text/event-stream");
    const streamText = await chat.text();
    expect(streamText).toContain("data: [DONE]");
    const deltas = streamText
      .split("\n\n")
      .filter((frame) => frame.startsWith("data: {"))
      .map(
        (frame) =>
          JSON.parse(frame.slice("data: ".length)) as {
            choices?: Array<{ delta?: { content?: string } }>;
          },
      )
      .map((chunk) => chunk.choices?.[0]?.delta?.content ?? "")
      .join("");
    expect(deltas).toBe(
      "Fixture chartheart-cloud-model reply: Explain the setup",
    );
    expect(streamText).not.toContain("synthetic-cloud-key");

    const state = (await (
      await fetch(`${baseUrl}/__fixture/state`)
    ).json()) as {
      requestCount: number;
      requests: Array<{
        method: string;
        pathKind: string;
        model: string | null;
        authorizationPresent: boolean;
        secretEcho: boolean;
      }>;
    };
    expect(state.requestCount).toBeGreaterThanOrEqual(4);
    expect(state.requests.at(-1)).toMatchObject({
      method: "POST",
      pathKind: "cloud",
      model: "chartheart-cloud-model",
      authorizationPresent: true,
      secretEcho: false,
    });
    expect(JSON.stringify(state)).not.toContain("synthetic-cloud-key");
  });

  it("supports invalid token, deterministic failure, unauthorized mode and reset/config controls", async () => {
    const baseUrl = await startFixtureServer();
    const invalid = await fetch(`${baseUrl}/v1/models`, {
      headers: { authorization: "Bearer invalid-synthetic-key" },
    });
    expect(invalid.status).toBe(401);
    const missingAuth = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "chartheart-cloud-model", messages: [] }),
    });
    expect(missingAuth.status).toBe(401);
    const localFailure = await fetch(`${baseUrl}/ollama/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "chartheart-fail-model",
        stream: true,
        messages: [{ role: "user", content: "fail" }],
      }),
    });
    expect(localFailure.status).toBe(500);

    const configured = await fetch(`${baseUrl}/__fixture/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chatMode: "unauthorized", chunkDelayMs: 0 }),
    });
    expect(configured.status).toBe(200);
    const unauthorized = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic-cloud-key",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "chartheart-cloud-model",
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(unauthorized.status).toBe(401);

    const reset = await fetch(`${baseUrl}/__fixture/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(reset.status).toBe(200);
    const state = (await (
      await fetch(`${baseUrl}/__fixture/state`)
    ).json()) as { requestCount: number };
    expect(state.requestCount).toBe(0);
    const badConfig = await fetch(`${baseUrl}/__fixture/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chatMode: "invalid" }),
    });
    expect(badConfig.status).toBe(400);
  });
});
