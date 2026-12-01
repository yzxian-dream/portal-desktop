import type { HomeConnectorTool, HomeConnectorAPI } from "../../../shared/home";
import { HOME_DEV } from "../../../shared/home";
import type { ActivityEntry } from "./chat";

type ToolBinding = Pick<HomeConnectorTool, "component_id" | "connection_id" | "export">;

export interface ToolEnablementCard {
	kind: "connector_tool_enablement";
	version: 1;
	status: "confirmation_required";
	request_id: string;
	expires_at: string;
	being_profile_id: string;
	installation_id: string;
	tool: ToolBinding & Pick<HomeConnectorTool, "revision" | "contract_digest">;
}

interface ToolEnablementSummary {
	kind: "connector_tool_enablement_summary";
	activity_id: string;
	place: string;
	expires_at: string;
	being_profile_id: string;
	installation_id: string;
	tool: ToolBinding;
}

interface ToolEnablementReference {
	kind: "connector_tool_enablement_reference";
	place: string;
	request_id: string;
	expires_at: string;
	installation_id: string;
	fingerprint: string;
}

export type ToolEnablementRequest = ToolEnablementCard | ToolEnablementSummary | ToolEnablementReference;

const uuid = (v: unknown) =>
	typeof v === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function hasBinding(request: Pick<ToolEnablementCard, "installation_id" | "being_profile_id" | "expires_at"> & { tool: ToolBinding }) {
	return uuid(request.installation_id) && uuid(request.being_profile_id) &&
		uuid(request.tool?.component_id) && uuid(request.tool?.connection_id) &&
		typeof request.tool?.export === "string" && request.tool.export.length > 0 &&
		request.tool.export.length <= 128 && typeof request.expires_at === "string" &&
		Number.isFinite(Date.parse(request.expires_at));
}

export function validateToolEnablementRequest(value: unknown): ToolEnablementRequest | undefined {
	const summary = value as ToolEnablementReference | ToolEnablementSummary | null;
	const place = HOME_DEV ? "being-home-dev" : "being-home";
	if (summary?.kind === "connector_tool_enablement_reference") {
		if (summary.place === place && uuid(summary.request_id) && uuid(summary.installation_id) &&
			typeof summary.expires_at === "string" && Number.isFinite(Date.parse(summary.expires_at)) &&
			typeof summary.fingerprint === "string" && /^[0-9a-f]{32}$/.test(summary.fingerprint)) return summary;
		return;
	}
	if (summary?.kind !== "connector_tool_enablement_summary") return validateToolEnablementCard(value);
	if (summary.place !== place ||
		typeof summary.activity_id !== "string" || !summary.activity_id || !hasBinding(summary)) return;
	return summary;
}

const hex = (bytes: Uint8Array) =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");

function referenceUuid(bytes: Uint8Array) {
	const str = hex(bytes);
	return [str.slice(0, 8), str.slice(8, 12), str.slice(12, 16), str.slice(16, 20), str.slice(20)].join("-");
}

function enablementReference(text: string, place: string): ToolEnablementReference | undefined {
	const encoded = /^\{"_enablement_v1":"([A-Za-z0-9_-]{75})"/.exec(text)?.[1];
	if (!encoded) return;
	const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
	return {
		kind: "connector_tool_enablement_reference",
		place,
		installation_id: referenceUuid(bytes.subarray(0, 16)),
		request_id: referenceUuid(bytes.subarray(16, 32)),
		expires_at: new Date(Number(new DataView(bytes.buffer).getBigInt64(32)) * 1000).toISOString(),
		fingerprint: hex(bytes.subarray(40, 56)),
	};
}

export function toolEnablementKey(request: ToolEnablementRequest) {
	if (request.kind === "connector_tool_enablement_reference")
		return `${request.installation_id}:${request.fingerprint}`;
	const { component_id, connection_id, export: name } = request.tool;
	return JSON.stringify([request.being_profile_id, request.installation_id, component_id, connection_id, name]);
}

/** Parse only the tool result envelope, never assistant prose or nested arbitrary JSON. */
export function toolEnablementCard(
	text: string,
	fromSearch = false,
): ToolEnablementCard | undefined {
	try {
		let value = JSON.parse(text);
		if (value?.content?.length === 1 && value.content[0]?.type === "text")
			value = JSON.parse(value.content[0].text);
		if (fromSearch) {
			if (
				!Array.isArray(value?.items) ||
				value.items.length !== 0 ||
				value.diagnostics?.complete !== true ||
				value.diagnostics.items?.length !== 1 ||
				value.diagnostics.items[0]?.reason !== "tool_disabled" ||
				value.diagnostics.items[0]?.installation_id !==
					value.diagnostics.enablement?.installation_id
			)
				return;
			value = value.diagnostics.enablement;
		}
		return validateToolEnablementCard(value);
	} catch {
		return;
	}
}

export function validateToolEnablementCard(value: unknown): ToolEnablementCard | undefined {
	const card = value as ToolEnablementCard | null;
	if (
		card?.kind !== "connector_tool_enablement" ||
		card.version !== 1 ||
		card.status !== "confirmation_required" ||
		!uuid(card.request_id) ||
		!hasBinding(card) ||
		!Number.isSafeInteger(card.tool.revision) ||
		card.tool.revision < 0 ||
		typeof card.tool.contract_digest !== "string" ||
		!/^[0-9a-f]{64}$/i.test(card.tool.contract_digest)
	)
		return;
	return card;
}

export function toolEnablementActivity(
	entry: ActivityEntry,
): ToolEnablementRequest | undefined {
	if (entry.type !== "tool" || !entry.done || entry.error) return;
	if (entry.toolEnablement) return entry.toolEnablement;
	const result = entry.resultDetail || entry.result || "";
	const prepare = entry.name?.endsWith("kit_prepare_tool_enablement") === true;
	if (prepare || entry.name?.endsWith("kit_search_tools")) {
		const cover = /^\[(being-home(?:-dev)?)\] (?=\{)/.exec(result);
		if (!cover) return toolEnablementCard(result, !prepare);
		try {
			const input = JSON.parse(entry.inputDetail || "");
			const place = cover[1];
			if (input?.place !== place) return;
			const body = result.slice(cover[0].length);
			const reference = enablementReference(body, place);
			if (reference) return reference;
			const complete = toolEnablementCard(body, !prepare);
			if (complete) return complete;
			// Heart currently clips the direct tool summary at 120 characters.
			// Only an explicit successful Home prepare supplies an exact binding.
			if (entry.name !== "kit_prepare_tool_enablement" || result.length !== 120 ||
				!entry.id || !entry.ts) return;
			const profile = /^\{"account_label":(?:null|"(?:[^"\\]|\\.)*"),"being_profile_id":"([0-9a-f-]{36})","expires_at":"/i.exec(body)?.[1];
			if (!profile) return;
			const request: ToolEnablementSummary = {
				kind: "connector_tool_enablement_summary",
				activity_id: entry.id,
				place,
				expires_at: new Date(entry.ts + 10 * 60_000).toISOString(),
				being_profile_id: profile,
				installation_id: input.installation_id,
				tool: { component_id: input.component_id, connection_id: input.connection_id, export: input.export },
			};
			if (hasBinding(request)) return request;
		} catch {
			return;
		}
		return;
	}
	if (entry.name !== "act") return;
	try {
		const input = JSON.parse(entry.inputDetail || "");
		const receipt =
			/^\[(being-home(?:-dev)?)\] \[act ✓ 1step completed\]\s+/.exec(result);
		if (
			!receipt ||
			input?.place !== receipt[1] ||
			typeof input.body !== "string"
		)
			return;
		const command =
			/^(kit_prepare_tool_enablement|kit_search_tools)(?:[ \t].*)?$/.exec(
				input.body.trim(),
			);
		if (command) {
			const body = result.slice(receipt[0].length);
			return enablementReference(body, receipt[1]) || toolEnablementCard(body, command[1] === "kit_search_tools");
		}
	} catch {
		return;
	}
}

type API = Pick<
	HomeConnectorAPI,
	"tools" | "beingAccess" | "installation" | "detail" | "setTool"
>;

export async function readEnablement(api: API, card: ToolEnablementRequest) {
	if (Date.parse(card.expires_at) <= Date.now())
		throw new Error("确认已过期，请让 Being 重新申请。");
	const [tools, access, installation] = await Promise.all([
		api.tools(card.installation_id),
		api.beingAccess(card.installation_id),
		api.installation(card.installation_id),
	]);
	const reference = card.kind === "connector_tool_enablement_reference";
	if (
		!access.enabled ||
		(!reference && access.being_profile_id !== card.being_profile_id) ||
		installation.desired_state !== "enabled"
	) {
		throw new Error("Being 授权或应用状态已变化，请刷新后重试。");
	}
	const tool = reference ? await referencedTool(tools, access.being_profile_id, card) : tools.find(
		(t) =>
			t.component_id === card.tool.component_id &&
			t.connection_id === card.tool.connection_id &&
			t.export === card.tool.export,
	);
	if (!tool?.account_authorized)
		throw new Error("工具不存在或账号需要重新授权。");
	const detail = await api.detail(installation.root_release_id);
	const account = detail.accounts.find((a) => a.id === tool.connection_id);
	if (!account?.usable) throw new Error("账号不可用，请先补充账号授权。");
	if (
		card.kind === "connector_tool_enablement" &&
		!tool.enabled &&
		(tool.revision !== card.tool.revision ||
			tool.contract_digest !== card.tool.contract_digest)
	) {
		throw new Error("工具设置已变化，请让 Being 重新申请。");
	}
	const confirmation: ToolEnablementCard = card.kind === "connector_tool_enablement" ? card : {
		kind: "connector_tool_enablement",
		version: 1,
		status: "confirmation_required",
		request_id: reference ? card.request_id : crypto.randomUUID(),
		expires_at: card.expires_at,
		being_profile_id: access.being_profile_id,
		installation_id: card.installation_id,
		tool: {
			component_id: tool.component_id,
			connection_id: tool.connection_id,
			export: tool.export,
			revision: tool.revision,
			contract_digest: tool.contract_digest,
		},
	};
	return { tool, account: account.display_name || account.id, confirmation };
}

async function referencedTool(tools: HomeConnectorTool[], profile: string, card: ToolEnablementReference) {
	// The digest pins the original tool binding and revision across the truncated result.
	const matches = (await Promise.all(tools.filter(tool => tool.account_authorized).map(async tool => {
		const binding = JSON.stringify([
			profile, card.installation_id, tool.component_id, tool.connection_id,
			tool.export, tool.revision, tool.contract_digest,
		]);
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(binding));
		return hex(new Uint8Array(digest, 0, 16)) === card.fingerprint ? tool : undefined;
	}))).filter(tool => tool !== undefined);
	return matches.length === 1 ? matches[0] : undefined;
}

export async function confirmEnablement(api: API, card: ToolEnablementCard) {
	const { tool } = await readEnablement(api, card);
	if (tool.enabled) return tool;
	return api.setTool(card.installation_id, {
		being_profile_id: card.being_profile_id,
		component_id: tool.component_id,
		connection_id: tool.connection_id,
		export: tool.export,
		contract_digest: tool.contract_digest,
		request_id: card.request_id,
		expected_revision: tool.revision,
		enabled: true,
		confirm_write: !tool.read_only,
	});
}
