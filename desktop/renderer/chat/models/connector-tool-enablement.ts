import type { HomeConnectorTool, HomeConnectorAPI } from "../../../shared/home";

export interface ToolEnablementCard {
	kind: "connector_tool_enablement";
	version: 1;
	status: "confirmation_required";
	request_id: string;
	expires_at: string;
	being_profile_id: string;
	installation_id: string;
	tool: Pick<
		HomeConnectorTool,
		"component_id" | "connection_id" | "export" | "revision" | "contract_digest"
	>;
}

/** Parse only the tool result envelope, never assistant prose or nested arbitrary JSON. */
export function toolEnablementCard(
	text: string,
): ToolEnablementCard | undefined {
	try {
		let value = JSON.parse(text);
		if (value?.content?.length === 1 && value.content[0]?.type === "text")
			value = JSON.parse(value.content[0].text);
		const uuid = (v: unknown) =>
			typeof v === "string" &&
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
		if (
			value?.kind !== "connector_tool_enablement" ||
			value.version !== 1 ||
			value.status !== "confirmation_required" ||
			!uuid(value.request_id) ||
			!uuid(value.being_profile_id) ||
			!uuid(value.installation_id) ||
			!uuid(value.tool?.component_id) ||
			!uuid(value.tool?.connection_id) ||
			typeof value.tool?.export !== "string" ||
			!value.tool.export ||
			value.tool.export.length > 128 ||
			!Number.isSafeInteger(value.tool.revision) ||
			value.tool.revision < 0 ||
			typeof value.tool.contract_digest !== "string" ||
			!/^[0-9a-f]{64}$/i.test(value.tool.contract_digest) ||
			typeof value.expires_at !== "string" ||
			!Number.isFinite(Date.parse(value.expires_at))
		)
			return;
		return value;
	} catch {
		return;
	}
}

type API = Pick<
	HomeConnectorAPI,
	"tools" | "beingAccess" | "installation" | "detail" | "setTool"
>;

export async function readEnablement(api: API, card: ToolEnablementCard) {
	if (Date.parse(card.expires_at) <= Date.now())
		throw new Error("确认已过期，请让 Being 重新申请。");
	const [tools, access, installation] = await Promise.all([
		api.tools(card.installation_id),
		api.beingAccess(card.installation_id),
		api.installation(card.installation_id),
	]);
	if (
		!access.enabled ||
		access.being_profile_id !== card.being_profile_id ||
		installation.desired_state !== "enabled"
	) {
		throw new Error("Being 授权或应用状态已变化，请刷新后重试。");
	}
	const tool = tools.find(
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
		!tool.enabled &&
		(tool.revision !== card.tool.revision ||
			tool.contract_digest !== card.tool.contract_digest)
	) {
		throw new Error("工具设置已变化，请让 Being 重新申请。");
	}
	return { tool, account: account.display_name || account.id };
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
