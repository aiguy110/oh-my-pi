import { describe, expect, test } from "bun:test";
import { withEnv } from "./helpers";
import { diskAuthFixture } from "./helpers/uai1";

describe("stored subscription credentials", () => {
	const fixture = diskAuthFixture();

	test("Mistral Vibe login keys count as subscription, but pasted and env keys remain metered", async () => {
		await fixture.auth.credentials.set("mistral", { type: "api_key", key: "pasted-key" });
		expect(fixture.auth.credentials.hasSubscription("mistral")).toBe(false);
		expect(fixture.auth.credentials.hasOAuth("mistral")).toBe(false);

		await withEnv({ MISTRAL_API_KEY: "env-key" }, () => {
			expect(fixture.auth.credentials.hasSubscription("mistral")).toBe(false);
		});

		await fixture.auth.credentials.set("mistral", { type: "api_key", key: "vibe-key", source: "login" });
		expect(fixture.store.listAuthCredentials("mistral")[0]?.credential).toEqual({
			type: "api_key",
			key: "vibe-key",
			source: "login",
		});
		expect(fixture.auth.credentials.hasSubscription("mistral")).toBe(true);
		expect(fixture.auth.credentials.hasOAuth("mistral")).toBe(false);
	});

	test("resolved keys carry the billing of the credential that supplied them", async () => {
		const { keys, credentials } = fixture.auth;
		const billing = async (provider: string) => (await keys.getWithCredential(provider))?.billing;
		await credentials.set("mistral", { type: "api_key", key: "pasted-key" });
		expect(await billing("mistral")).toBe("payPerUse");
		await credentials.set("mistral", { type: "api_key", key: "vibe-key", source: "login" });
		expect(await billing("mistral")).toBe("subscription");
		await credentials.set("anthropic", {
			type: "oauth",
			access: "oauth-access",
			refresh: "oauth-refresh",
			expires: Date.now() + 3_600_000,
		});
		expect(await billing("anthropic")).toBe("subscription");
		// A key for a provider omp does not define, or one that needs no key, may reach a local server.
		await credentials.set("my-gateway", { type: "api_key", key: "gateway-key" });
		expect(await billing("my-gateway")).toBeUndefined();
		await credentials.set("ollama", { type: "api_key", key: "ollama-key" });
		expect(await billing("ollama")).toBeUndefined();
	});

	test("environment keys are metered unless they are OAuth bearers", async () => {
		const billing = async () => (await fixture.auth.keys.getWithCredential("anthropic"))?.billing;
		await withEnv({ ANTHROPIC_OAUTH_TOKEN: undefined, ANTHROPIC_API_KEY: "sk-ant-api" }, async () => {
			expect(await billing()).toBe("payPerUse");
		});
		await withEnv({ ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat", ANTHROPIC_API_KEY: undefined }, async () => {
			expect(await billing()).toBe("subscription");
		});
	});

	test("login keys without a subscription policy remain metered; OAuth remains a subscription", async () => {
		await fixture.auth.credentials.set("kagi", { type: "api_key", key: "login-key", source: "login" });
		expect(fixture.auth.credentials.hasSubscription("kagi")).toBe(false);
		expect(fixture.auth.credentials.hasOAuth("kagi")).toBe(false);

		await fixture.auth.credentials.set("mistral", {
			type: "oauth",
			access: "oauth-access",
			refresh: "oauth-refresh",
			expires: Date.now() + 60_000,
		});
		expect(fixture.auth.credentials.hasSubscription("mistral")).toBe(true);
		expect(fixture.auth.credentials.hasOAuth("mistral")).toBe(true);
	});
});
