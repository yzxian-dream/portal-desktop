import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import {
	toolEnablementCard,
	toolEnablementActivity,
	validateToolEnablementRequest,
	readEnablement,
	confirmEnablement,
} from "../desktop/renderer/chat/models/connector-tool-enablement";
import type { ActivityEntry } from "../desktop/renderer/chat/models/chat";
import { completeToolActivity, newToolActivity } from "../desktop/renderer/chat/models/tool-activity";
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
		detail: vi.fn().mockResolvedValue({
			accounts: [{ id, display_name: "Verified account", usable: true }],
		}),
		setTool: vi
			.fn()
			.mockResolvedValue({ ...tool, enabled: true, available: true }),
	};
	return { tool, api, client: api as unknown as HomeConnectorAPI };
}

function clippedReference(request: ReturnType<typeof card>, place = "being-home") {
	const bytes = Buffer.alloc(56);
	Buffer.from(request.installation_id.replaceAll("-", ""), "hex").copy(bytes, 0);
	Buffer.from(request.request_id.replaceAll("-", ""), "hex").copy(bytes, 16);
	bytes.writeBigInt64BE(BigInt(Math.floor(Date.parse(request.expires_at) / 1000)), 32);
	const { component_id, connection_id, export: name, revision, contract_digest } = request.tool;
	createHash("sha256").update(JSON.stringify([
		request.being_profile_id, request.installation_id, component_id, connection_id, name, revision, contract_digest,
	])).digest().copy(bytes, 40, 0, 16);
	return `[${place}] ${JSON.stringify({ _enablement_v1: bytes.toString("base64url"), catalog_revision: 5392015143980156 })}`.slice(0, 120);
}

describe("Connector tool enablement", () => {
	it.each(["same tool", "mixed tools"])("retains both cards for parallel %s results without call IDs", async (scenario) => {
		const f = fixture();
		const first = card();
		const second = { ...card(), request_id: "abcdefab-1234-1234-1234-123456789abc", tool: { ...first.tool, export: "set_cells" } };
		f.api.tools.mockResolvedValue([f.tool, { ...f.tool, ...second.tool }]);
		const name = "kit_prepare_tool_enablement";
		const entries = [first, second].map((request, index) => newToolActivity([], {
			name, input: { place: "being-home", installation_id: id, ...request.tool },
		}, `parallel-${index}`, Date.now())!);
		const mixed = scenario === "mixed tools";
		if (mixed) {
			entries.push(newToolActivity(entries, { name: "kit_call_tool", call_id: "ordinary-read" }, "ordinary", Date.now())!);
		}
		const pending = entries.length;
		const results = [second, first].map(request => ({ name: mixed ? undefined : name, summary: clippedReference(request) }));
		completeToolActivity(entries, { ...results[0], is_error: true });
		completeToolActivity(entries, { ...results[0], name: "portal_exec" });
		completeToolActivity(entries, { ...results[0], summary: clippedReference(second, "being-home-dev") });
		expect(entries).toHaveLength(pending);
		for (const result of [...results, results[0]]) completeToolActivity(entries, result);
		const cards = entries.flatMap(entry => toolEnablementActivity(entry) ?? []);
		expect(cards.map(request => request.kind === "connector_tool_enablement_reference" && request.request_id))
			.toEqual([second.request_id, first.request_id]);
		const confirmed = await Promise.all(cards.map(request => readEnablement(f.client, request)));
		expect(confirmed.map(item => item.confirmation.tool.export)).toEqual(["set_cells", "create_event"]);
		expect(entries.slice(0, pending).every(entry => !entry.done)).toBe(true);
		if (mixed) {
			expect(completeToolActivity(entries, { call_id: "ordinary-read", result: "read completed" }))
				.toMatchObject({ id: "ordinary", resultDetail: "read completed" });
		}
		expect(f.api.setTool).not.toHaveBeenCalled();
	});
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
	it("finds the closed-tool card in Home search results and its single-step act receipt", () => {
		const c = card();
		const diagnostic = { reason: "tool_disabled", installation_id: id };
		const response = {
			items: [],
			diagnostics: { complete: true, items: [diagnostic], enablement: c },
		};
		const direct: ActivityEntry = {
			type: "tool",
			id,
			done: true,
			ts: 0,
			name: "kit_search_tools",
			resultDetail: JSON.stringify(response),
		};
		const act = {
			...direct,
			name: "act",
			inputDetail: JSON.stringify({
				place: "being-home-dev",
				body: 'kit_search_tools query="create calendar event"',
			}),
			resultDetail: `[being-home-dev] [act ✓ 1step completed]\n${direct.resultDetail}`,
		};
		expect(toolEnablementActivity(direct)).toEqual(c);
		expect(toolEnablementActivity(act)).toEqual(c);
		for (const ignored of [
			{ ...act, error: true },
			{
				...act,
				inputDetail: JSON.stringify({
					place: "being-home",
					body: "kit_search_tools",
				}),
			},
			{
				...act,
				inputDetail: JSON.stringify({
					place: "being-home-dev",
					body: "kit_list_installed",
				}),
			},
			{ ...act, resultDetail: act.resultDetail.replace("1step", "2steps") },
			{
				...direct,
				resultDetail: JSON.stringify({
					...response,
					diagnostics: { ...response.diagnostics, complete: false },
				}),
			},
			{
				...direct,
				resultDetail: JSON.stringify({
					...response,
					diagnostics: {
						...response.diagnostics,
						items: [diagnostic, diagnostic],
					},
				}),
			},
			{
				...direct,
				resultDetail: JSON.stringify({
					...response,
					diagnostics: {
						...response.diagnostics,
						items: [{ ...diagnostic, installation_id: "other" }],
					},
				}),
			},
		])
			expect(toolEnablementActivity(ignored)).toBeUndefined();
	});
	it("resolves the real Heart summary using the exact prepare input before confirming", async () => {
		const f = fixture();
		const c = card();
		const entry: ActivityEntry = {
			type: "tool",
			id: "tool-1",
			name: "kit_prepare_tool_enablement",
			done: true,
			ts: Date.now(),
			inputDetail: JSON.stringify({
				place: "being-home",
				installation_id: c.installation_id,
				component_id: c.tool.component_id,
				connection_id: c.tool.connection_id,
				export: c.tool.export,
			}),
			resultDetail: ('[being-home] ' + JSON.stringify({
				account_label: '测试账号',
				being_profile_id: c.being_profile_id,
				expires_at: c.expires_at,
				installation_id: c.installation_id,
			})).slice(0, 120),
		};
		const request = validateToolEnablementRequest(toolEnablementActivity(entry));
		expect(request?.kind).toBe("connector_tool_enablement_summary");
		const { confirmation } = await readEnablement(f.client, request!);
		expect(confirmation.tool).toEqual(c.tool);
		expect(f.api.setTool).not.toHaveBeenCalled();
		f.tool.revision++;
		await expect(confirmEnablement(f.client, confirmation)).rejects.toThrow();
		expect(f.api.setTool).not.toHaveBeenCalled();
		for (const bad of [
			{ ...entry, error: true },
			{ ...entry, resultDetail: entry.resultDetail!.replace("[being-home]", "[being-home-dev]") },
			{ ...entry, name: "kit_search_tools" },
			{ ...entry, inputDetail: JSON.stringify({ place: "being-home" }) },
			{ ...entry, resultDetail: '[being-home] {"status":"needs_authorization"}' },
		]) expect(toolEnablementActivity(bad)).toBeUndefined();
	});

	it("resolves a clipped search with one exact binding and preserves the Home request ID", async () => {
		const f = fixture();
		const c = card();
		const bytes = Buffer.alloc(56);
		const rawId = Buffer.from(id.replaceAll("-", ""), "hex");
		rawId.copy(bytes, 0);
		rawId.copy(bytes, 16);
		bytes.writeBigInt64BE(BigInt(Math.floor(Date.parse(c.expires_at) / 1000)), 32);
		createHash("sha256").update(JSON.stringify([
			c.being_profile_id, c.installation_id, c.tool.component_id, c.tool.connection_id,
			c.tool.export, c.tool.revision, c.tool.contract_digest,
		])).digest().copy(bytes, 40, 0, 16);
		const event: ActivityEntry = {
			type: "tool",
			done: true,
			name: "kit_search_tools",
			inputDetail: JSON.stringify({ place: "being-home", query: "create calendar event" }),
			resultDetail: ('[being-home] ' + JSON.stringify({
				_enablement_v1: bytes.toString("base64url"),
				catalog_revision: 5392015143980156,
			})).slice(0, 120),
		};
		const request = validateToolEnablementRequest(toolEnablementActivity(event));
		expect(request?.kind).toBe("connector_tool_enablement_reference");
		expect(toolEnablementActivity({ ...event, resultDetail: event.resultDetail!.slice(0, 80) })).toBeUndefined();
		expect(toolEnablementActivity({ ...event, inputDetail: JSON.stringify({ place: "being-home-dev" }) })).toBeUndefined();
		const { confirmation } = await readEnablement(f.client, request!);
		expect(confirmation.request_id).toBe(id);
		expect(confirmation.tool).toEqual(c.tool);
		expect(f.api.setTool).not.toHaveBeenCalled();
		f.tool.contract_digest = "b".repeat(64);
		await expect(readEnablement(f.client, request!)).rejects.toThrow();
		await expect(confirmEnablement(f.client, confirmation)).rejects.toThrow();
		expect(f.api.setTool).not.toHaveBeenCalled();
	});
});
