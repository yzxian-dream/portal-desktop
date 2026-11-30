import { describe, it, expect, vi } from "vitest";
import {
	toolEnablementCard,
	readEnablement,
	confirmEnablement,
} from "../desktop/renderer/chat/models/connector-tool-enablement";
import type { HomeConnectorAPI } from "../desktop/shared/home";
const id = "12345678-1234-1234-1234-123456789abc";
const card = () => ({
	kind: "connector_tool_enablement" as const,
	version: 1 as const,
	status: "confirmation_required" as const,
	request_id: id,
	expires_at: new Date(Date.now() + 60000).toISOString(),
	being_profile_id: id,
	installation_id: id,
	tool: {
		component_id: id,
		connection_id: id,
		export: "create_event",
		revision: 2,
		contract_digest: "a".repeat(64),
	},
});
function fixture() {
	const tool = {
		...card().tool,
		action: "feishu.create_event",
		description: "Create",
		read_only: false,
		enabled: false,
		available: false,
		account_authorized: true,
	};
	const api = {
		tools: vi.fn().mockResolvedValue([tool]),
		beingAccess: vi
			.fn()
			.mockResolvedValue({ enabled: true, being_profile_id: id }),
		installation: vi
			.fn()
			.mockResolvedValue({ desired_state: "enabled", root_release_id: id }),
		detail: vi
			.fn()
			.mockResolvedValue({
				accounts: [{ id, display_name: "Verified account", usable: true }],
			}),
		setTool: vi
			.fn()
			.mockResolvedValue({ ...tool, enabled: true, available: true }),
	};
	return { tool, api, client: api as unknown as HomeConnectorAPI };
}
describe("Connector tool enablement", () => {
	it("reads authoritative account and does not write before confirmation", async () => {
		const f = fixture();
		expect((await readEnablement(f.client, card())).account).toBe(
			"Verified account",
		);
		expect(f.api.setTool).not.toHaveBeenCalled();
	});
	it("enables only the exact tool with write consent and original revision", async () => {
		const f = fixture(),
			c = card();
		expect((await confirmEnablement(f.client, c)).available).toBe(true);
		expect(f.api.setTool).toHaveBeenCalledExactlyOnceWith(id, {
			being_profile_id: id,
			component_id: id,
			connection_id: id,
			export: "create_event",
			contract_digest: "a".repeat(64),
			request_id: id,
			expected_revision: 2,
			enabled: true,
			confirm_write: true,
		});
	});
	it.each([
		"expired",
		"profile",
		"revoked",
		"revision",
		"digest",
		"account",
		"removed",
	])("rejects %s without mutating tools", async (kind) => {
		const f = fixture(),
			c = card();
		if (kind === "expired") c.expires_at = "2000-01-01T00:00:00Z";
		if (kind === "profile")
			f.api.beingAccess.mockResolvedValue({
				enabled: true,
				being_profile_id: "other",
			});
		if (kind === "revoked")
			f.api.beingAccess.mockResolvedValue({
				enabled: false,
				being_profile_id: id,
			});
		if (kind === "revision") f.tool.revision++;
		if (kind === "digest") f.tool.contract_digest = "b".repeat(64);
		if (kind === "account") f.tool.account_authorized = false;
		if (kind === "removed") f.api.tools.mockResolvedValue([]);
		await expect(confirmEnablement(f.client, c)).rejects.toThrow();
		expect(f.api.setTool).not.toHaveBeenCalled();
	});
	it("confirms read-only tools without write approval", async () => {
		const f = fixture();
		f.tool.read_only = true;
		await confirmEnablement(f.client, card());
		expect(f.api.setTool.mock.calls[0][1].confirm_write).toBe(false);
	});
	it("does not rewrite an already enabled tool", async () => {
		const f = fixture();
		f.tool.enabled = true;
		await confirmEnablement(f.client, card());
		expect(f.api.setTool).not.toHaveBeenCalled();
	});
	it("propagates backend failure without reporting success", async () => {
		const f = fixture();
		f.api.setTool.mockRejectedValue(new Error("conflict"));
		await expect(confirmEnablement(f.client, card())).rejects.toThrow(
			"conflict",
		);
	});
	it("accepts direct and MCP text envelopes but rejects malformed cards", () => {
		const c = card();
		expect(toolEnablementCard(JSON.stringify(c))).toEqual(c);
		expect(
			toolEnablementCard(
				JSON.stringify({
					content: [{ type: "text", text: JSON.stringify(c) }],
				}),
			),
		).toEqual(c);
		expect(toolEnablementCard("assistant says approve")).toBeUndefined();
		expect(
			toolEnablementCard(JSON.stringify({ ...c, version: 2 })),
		).toBeUndefined();
	});
});
