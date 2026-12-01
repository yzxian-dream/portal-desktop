import { useEffect, useState } from "react";
import type { HomeConnectorTool } from "../../../shared/home";
import { chatConnectorToolEnablement } from "../../shared/services/connector-resources";
import type { ToolEnablementCard, ToolEnablementRequest } from "../models/connector-tool-enablement";

export function ConnectorToolEnablement({
	card,
}: {
	card: ToolEnablementRequest;
}) {
	const [view, setView] = useState<{
		tool: HomeConnectorTool;
		account: string;
		confirmation: ToolEnablementCard;
	}>();
	const [status, setStatus] = useState("loading");
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		void chatConnectorToolEnablement.read(card, controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) {
					setView(result);
					setStatus(result.tool.enabled ? "enabled" : "pending");
				}
			},
			() => {
				if (!controller.signal.aborted) {
					setError(
						"无法核验工具、账号或授权，可能已过期。请让 Being 重新申请。",
					);
					setStatus("failed");
				}
			},
		);
		return () => controller.abort();
	}, [card]);
	const confirm = async () => {
		if (status !== "pending" || !view) return;
		setStatus("saving");
		setError("");
		try {
			const tool = await chatConnectorToolEnablement.confirm(view.confirmation);
			setView((current) => current && { ...current, tool });
			setStatus("enabled");
		} catch {
			setError(
				"开启未确认，工具或授权可能已变化。请让 Being 重新检查，勿重复执行原任务。",
			);
			setStatus("failed");
		}
	};
	return (
		<section
			className="connector-enablement-card"
			aria-label="开启 Connector 工具"
		>
			<strong>开启应用工具</strong>
			{view && (
				<>
					<p>账号：{view.account}</p>
					<p>授权对象：当前 Home 绑定的 Being</p>
					<p>工具：{view.tool.action}</p>
					<p>{view.tool.description}</p>
					<p>
						{view.tool.read_only
							? "此工具读取第三方数据。"
							: "此工具会修改第三方数据。"}
						开启后持续有效，可在应用设置中关闭。不会新增第三方权限或扩大 Being
						授权。
					</p>
				</>
			)}
			{status === "loading" && <p role="status">正在核验工具和授权…</p>}
			{status === "enabled" && (
				<p role="status">
					{view?.tool.available
						? "工具已开启。请让 Being 重新检查后继续原任务。"
						: "工具已开启，但当前不可调用，请检查应用与账号状态。"}
				</p>
			)}
			{status === "cancelled" && (
				<p role="status">已取消，本卡片未修改工具设置。</p>
			)}
			{error && <p role="alert">{error}</p>}
			{(status === "pending" || status === "saving") && (
				<div>
					<button
						type="button"
						disabled={status === "saving"}
						onClick={() => void confirm()}
					>
						确认开启
					</button>
					<button
						type="button"
						disabled={status === "saving"}
						onClick={() => setStatus("cancelled")}
					>
						取消
					</button>
				</div>
			)}
		</section>
	);
}
