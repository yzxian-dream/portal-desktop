import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "../scripts/renderer-build.mjs";
import { browserAssets } from "./support/browser-assets.mjs";
import { launchDesktop } from "./support/electron-lifecycle.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "portal-connector-card-"));
const profile = path.join(directory, "profile");
await mkdir(profile);
const id = "12345678-1234-1234-1234-123456789abc";
const card = {
  kind: "connector_tool_enablement", version: 1, status: "confirmation_required",
  request_id: id, being_profile_id: id, installation_id: id,
  expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
  tool: { component_id: id, connection_id: id, export: "create_calendar_event", revision: 2, contract_digest: "a".repeat(64) },
};
const tool = { ...card.tool, action: "feishu.create_calendar_event", description: "创建飞书日程", read_only: false, enabled: false, available: false, account_authorized: true };
const place = "being-home-dev";
const summarize = value => ('[' + place + '] ' + JSON.stringify(value)).slice(0, 120);
function receipt(request, value) {
  const reference = Buffer.alloc(56);
  const asBytes = uuid => Buffer.from(uuid.replaceAll("-", ""), "hex");
  asBytes(request.installation_id).copy(reference, 0);
  asBytes(request.request_id).copy(reference, 16);
  reference.writeBigInt64BE(BigInt(Math.floor(Date.parse(request.expires_at) / 1000)), 32);
  const { component_id, connection_id, export: name, revision, contract_digest } = request.tool;
  createHash("sha256").update(JSON.stringify([
    request.being_profile_id, request.installation_id, component_id, connection_id, name, revision, contract_digest,
  ])).digest().copy(reference, 40, 0, 16);
  return summarize({ _enablement_v1: reference.toString("base64url"), ...value });
}
const prompt = "帮我在飞书建一个测试日程";
const reply = "需要你确认开启创建日程工具。";
const sheetPrompt = "用开发环境的飞书帮我新建一个测试表格，在 A1 写入 test。";
const sheetReply = "需要你确认开启建表和写入单元格。";
const excelPrompt = "Excel 能连接吗？";
const excelLinkPrompt = "有 Excel 吗？";
const excelId = "12345678-1234-1234-1234-123456789abe";
const foreignId = "12345678-1234-1234-1234-123456789abd";
const excelLink = `https://dev.beings.town/being-home/#kit-connector/${excelId}`;
const excelReply = `有 Excel，可以连接。\n\n[连接入口](${excelLink})`;
const excelLinkReply = [
  "Excel 还没连接。安装入口：",
  `- 生产：https://home.beings.town/#kit-connector/${foreignId}`,
  `- 开发：\`${excelLink}\``,
  `- [外部链接](https://dev.beings.town.example/being-home/#kit-connector/${foreignId})`,
  `- [应用安装详情](${excelLink}/${foreignId})`,
  `- 旧版本发布 ID：\`${foreignId}\``,
  `- 示例命令：\`curl https://dev.beings.town/being-home/#kit-connector/${foreignId}\``,
].join("\n");
const excel = { release_id: excelId, name: "Excel", availability: "listed", runtimes: ["shared"],
  requires_accounts: true, installation_ids: [], description: "", account_providers: ["excel"] };
const authorization = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const scene = "connector-card";
const encodeEvents = events => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join("");
const events = [
  ["meta", { stream_id: "connector-probe", scene_id: scene }],
  ["tool_use", { name: "kit_search_tools", input: { place, query: "feishu create calendar event", effect: "write", limit: 5 } }],
  ["tool_result", { name: "kit_search_tools", summary: receipt(card, {
    catalog_revision: 5392015143980156,
    diagnostics: { complete: true, enablement: card },
  }) }],
  ["content_block_delta", { delta: { text: reply } }],
  ["meta", { persisted: { kind: "self", seq: 2, from: "final", stream_id: "connector-probe" } }],
  ["message_stop", {}],
];
const workbookTool = { ...tool, export: "create_workbook", action: "feishu.create_workbook", description: "新建飞书表格" };
const setCellsTool = { ...tool, export: "set_cells", action: "feishu.set_cells", description: "写入单元格" };
const sheetTools = [workbookTool, setCellsTool];
const sheetRequests = sheetTools.map((sheetTool, index) => ({
  ...card, request_id: `abcd000${index}-1234-1234-1234-123456789abc`, tool: sheetTool,
}));
const prepareTool = "kit_prepare_tool_enablement";
const sheetEvents = [
  ["meta", { stream_id: "connector-sheets-probe", scene_id: scene }],
  ...sheetRequests.map(request => ["tool_use", { name: prepareTool, input: {
    place, installation_id: id, component_id: id, connection_id: id, export: request.tool.export,
  } }]),
  ["tool_use", { name: "kit_call_tool", call_id: "read-existing-sheet", input: { place } }],
  ...[...sheetRequests].reverse().map(request => ["tool_result", {
    summary: receipt(request, { kind: request.kind, status: request.status }),
  }]),
  ["tool_result", { call_id: "read-existing-sheet", result: "Read completed" }],
  ["content_block_delta", { delta: { text: sheetReply } }],
  ["meta", { persisted: { kind: "self", seq: 2, from: "final", stream_id: "connector-sheets-probe" } }],
  ["message_stop", {}],
];
const excelEvents = [
  ["meta", { stream_id: "excel-probe", scene_id: scene }],
  ["tool_use", { name: "kit_market_search", call_id: "production", input: { place: "being-home", query: "excel" } }],
  ["tool_use", { name: "kit_market_search", call_id: "development", input: { place, query: "excel" } }],
  ["tool_result", { call_id: "production", summary: `[being-home] {"_connection_v1":"being-home/${foreignId}","items":[` }],
  ["tool_result", { call_id: "development", summary: summarize({ _connection_v1: `${place}/${excelId}`, items: [excel] }) }],
  ["content_block_delta", { delta: { text: excelReply } }],
  ["meta", { persisted: { kind: "self", seq: 2, from: "final", stream_id: "excel-probe" } }],
  ["message_stop", {}],
];
const excelLinkEvents = [
  ["meta", { stream_id: "excel-link-probe", scene_id: scene }],
  ["tool_use", { name: "kit_list_installed", input: { place, query: "excel" } }],
  ["tool_result", { name: "kit_list_installed", summary: summarize({ items: [] }) }],
  ["content_block_delta", { delta: { text: excelLinkReply } }],
  ["meta", { persisted: { kind: "self", seq: 2, from: "final", stream_id: "excel-link-probe" } }],
  ["message_stop", {}],
];

async function bundle(name, contents, platform) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, outfile: path.join(directory, name), platform,
    format: platform === "node" ? "cjs" : "iife", jsx: "automatic",
    external: platform === "node" ? ["electron"] : [],
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    plugins: platform === "browser" ? [browserAssets()] : [],
    define: { "process.env.NODE_ENV": '"production"', PORTAL_DESKTOP_HOME_DEV: "true" },
  });
  for (const file of result.outputFiles) await writeFile(file.path, file.contents);
}

await bundle("shell.js", `
  import { createRoot } from "react-dom/client";
  import { useRef } from "react";
  import { useChatBridge } from "./desktop/renderer/app/hooks/use-chat-bridge";
  import { AppModel } from "./desktop/renderer/app/models/app";
  import { ConnectorSettings } from "./desktop/renderer/app/components/connectors";
  import { useModel } from "./desktop/renderer/shared/hooks/use-model";
  const id = ${JSON.stringify(id)};
  const tools = ${JSON.stringify([tool, ...sheetTools])};
  const writes = [];
  const reads = [];
  const connections = [];
  const excel = ${JSON.stringify(excel)};
  const excelDetail = { name: "Excel", accounts: [], skills: [], methods: [{ method: "oauth2", fields: [] }] };
  const awaiting = { id, release_id: excel.release_id, status: "awaiting_account", authorization_url: ${JSON.stringify(authorization)} };
  window.fixture = { writes, reads, connections };
  const app = new AppModel({ localKits: async () => ({ kits: [] }), home: {
    state: async () => ({ authenticated: true }), subscribe: () => () => {}, connectors: {
    appDetail: async (releaseId) => { reads.push(releaseId); return { kind: "cloud_connector", app: excel, connector: excelDetail }; },
    catalog: async () => ({ enabled: true, items: [excel] }),
    installations: async () => ({ items: [] }),
    tools: async () => tools,
    beingAccess: async () => ({ enabled: true, being_profile_id: id }),
    installation: async () => ({ desired_state: "enabled", root_release_id: id }),
    detail: async (releaseId) => releaseId === excel.release_id ? excelDetail : { accounts: [{ id, display_name: "飞书测试账号", usable: true }] },
    preview: async (releaseId, input) => { connections.push(["preview", releaseId, input]); return { id, requires_adoption: false }; },
    confirm: async (intentId, input) => { connections.push(["confirm", intentId, input]); return awaiting; },
    openAuthorization: async (url) => { connections.push(["authorize", url]); },
    advance: async () => awaiting,
    setTool: async (installation, input) => {
      writes.push({ installation, input });
      return { ...tools.find(tool => tool.export === input.export), enabled: true, available: true };
    },
  } } });
  function Shell() {
    useModel(app);
    const frame = useRef(null);
    useChatBridge(app, frame);
    return <>
      <iframe id="chat" ref={frame} src="beings://chat/?revision=fixture&scene_id=${scene}" style={{width:"100%",height:"94vh",border:0}} sandbox="allow-scripts allow-same-origin" />
      {app.settingsRoute === "apps" && <ConnectorSettings model={app} />}
    </>;
  }
  createRoot(document.getElementById("root")).render(<Shell />);
`, "browser");

await bundle("main.cjs", `
  import { app, BrowserWindow, protocol } from "electron";
  import { createServer } from "node:http";
  import { readFile } from "node:fs/promises";
  import path from "node:path";
  import { registerLocalProtocol } from "./desktop/main/app/protocol";
  app.setPath("userData", process.env.PORTAL_DESKTOP_USER_DATA);
  protocol.registerSchemesAsPrivileged([{ scheme: "beings", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
  app.whenReady().then(async () => {
    const history = [];
    const json = (value) => Response.json(value);
    const proxy = { handle: async (request) => {
      switch (new URL(request.url).pathname) {
        case "/health": return new Response("OK");
        case "/api/history": return json({ messages: history });
        case "/api/stream/active": return new Response(null, { status: 204 });
        case "/api/chat/stream": {
          const input = await request.json();
          const isExcel = input.message === ${JSON.stringify(excelPrompt)};
          const isExcelLink = input.message === ${JSON.stringify(excelLinkPrompt)};
          const isSheet = input.message === ${JSON.stringify(sheetPrompt)};
          if (!isExcelLink && !isExcel && !isSheet && input.message !== ${JSON.stringify(prompt)}) return new Response(null, { status: 400 });
          const reply = isExcelLink ? ${JSON.stringify(excelLinkReply)} : isExcel ? ${JSON.stringify(excelReply)} : isSheet ? ${JSON.stringify(sheetReply)} : ${JSON.stringify(reply)};
          history.splice(0, history.length, ...[[1, "user", input.message], [2, "being", reply]].map(([seq, role, content]) => ({
            seq, role, content, scene_id: ${JSON.stringify(scene)}, at: new Date().toISOString(),
          })));
          const stream = isExcelLink ? ${JSON.stringify(encodeEvents(excelLinkEvents))} : isExcel ? ${JSON.stringify(encodeEvents(excelEvents))} : isSheet ? ${JSON.stringify(encodeEvents(sheetEvents))} : ${JSON.stringify(encodeEvents(events))};
          return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
        }
        default: return json({ being_name: "飞书测试", sbs_enabled: false });
      }
    } };
    // Use the product protocol for the sandboxed chat assets and stream.
    const shell = createServer(async (request, response) => {
      if (request.url === "/shell.js") {
        response.setHeader("Content-Type", "text/javascript");
        response.end(await readFile(path.join(__dirname, "shell.js")));
        return;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/shell.js"></script>');
    });
    await new Promise(resolve => shell.listen(0, "127.0.0.1", resolve));
    shell.unref();
    registerLocalProtocol(${JSON.stringify(path.resolve("desktop/generated"))}, proxy);
    const window = new BrowserWindow({ width: 1050, height: 800, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: false } });
    await window.loadURL("http://127.0.0.1:" + shell.address().port);
  });
`, "node");

let client;
try {
  client = await launchDesktop({ args: [path.join(directory, "main.cjs")], env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  const page = await client.firstWindow();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const chat = page.frameLocator("#chat");
  const prepare = async () => {
    await chat.locator("#input").fill(prompt);
    await chat.locator("#send-btn").click();
    await chat.getByRole("button", { name: "确认开启", exact: true }).waitFor();
    await chat.getByText(reply, { exact: true }).waitFor();
    assert.equal(await chat.locator("body").evaluate(() => typeof window.beings), "undefined");
    assert.equal(await page.evaluate(() => fixture.writes.length), 0);
  };
  await prepare();
  await chat.getByRole("button", { name: "取消", exact: true }).click();
  await chat.getByText("已取消，本卡片未修改工具设置。").waitFor();
  assert.equal(await page.evaluate(() => fixture.writes.length), 0);
  await page.reload();
  await prepare();
  await chat.getByRole("button", { name: "确认开启", exact: true }).click();
  await chat.getByText("工具已开启。请让 Being 重新检查后继续原任务。").waitFor();
  const [write, ...extraWrites] = await page.evaluate(() => fixture.writes);
  assert.deepEqual(extraWrites, []);
  assert.deepEqual(write, {
    installation: id, input: { request_id: id, being_profile_id: id, component_id: id, connection_id: id,
      export: "create_calendar_event", contract_digest: card.tool.contract_digest, expected_revision: 2, enabled: true, confirm_write: true },
  });
  assert.deepEqual(errors, []);
  console.log("PASS: natural prompt and 120-character search receipt only, cancel without write, confirm exact tool once");
  await page.reload();
  await chat.locator("#input").fill(sheetPrompt);
  await chat.locator("#send-btn").click();
  await chat.getByText(sheetReply, { exact: true }).waitFor();
  const cards = chat.getByRole("region", { name: "开启 Connector 工具" });
  const workbookCard = cards.filter({ hasText: "feishu.create_workbook" });
  const setCellsCard = cards.filter({ hasText: "feishu.set_cells" });
  await Promise.all([workbookCard, setCellsCard].map(item => item.getByRole("button", { name: "确认开启", exact: true }).waitFor()));
  assert.equal(await cards.count(), 2);
  assert.deepEqual(await page.evaluate(() => fixture.writes), []);
  await workbookCard.getByRole("button", { name: "确认开启", exact: true }).click();
  await workbookCard.getByText("工具已开启。请让 Being 重新检查后继续原任务。").waitFor();
  await setCellsCard.getByRole("button", { name: "确认开启", exact: true }).click();
  await setCellsCard.getByText("工具已开启。请让 Being 重新检查后继续原任务。").waitFor();
  assert.deepEqual(await page.evaluate(() => fixture.writes.map(write => [write.input.export, write.input.request_id])),
    sheetRequests.map(request => [request.tool.export, request.request_id]));
  assert.deepEqual(errors, []);
  console.log("PASS: build and write receipts mixed with a read yield two independent clickable cards");
  await page.reload();
  await chat.locator("#input").fill(excelPrompt);
  await chat.locator("#send-btn").click();
  const connect = chat.getByRole("button", { name: "连接 Excel", exact: true });
  const excelCard = chat.getByRole("region", { name: "连接 Excel", exact: true });
  const description = excelCard.getByText("连接 Microsoft 账号，让 Being 读取 Excel 工作簿、更新单元格。");
  await connect.waitFor();
  await description.waitFor();
  assert.deepEqual(await page.evaluate(() => fixture.reads), [excelId]);
  assert.deepEqual(await page.evaluate(() => fixture.connections), []);
  await connect.click();
  await excelCard.getByText("请按连接页面的提示完成连接，再返回聊天。").waitFor();
  await description.waitFor();
  await page.waitForFunction(() => fixture.connections.length === 3);
  assert.deepEqual(await page.evaluate(() => fixture.connections), [
    ["preview", excelId, { method: "oauth2" }],
    ["confirm", id, { adopt: false, values: {} }],
    ["authorize", authorization],
  ]);
  assert.deepEqual(errors, []);
  console.log("PASS: clipped DEV market result displays one Excel card and starts the existing OAuth flow only on click");
  await page.reload();
  await connect.waitFor();
  await page.evaluate(() => { fixture.reads.length = 0; });
  await chat.locator("#input").fill(excelLinkPrompt);
  await chat.locator("#send-btn").click();
  await chat.getByText("Excel 还没连接。安装入口：").waitFor();
  await connect.waitFor();
  assert.deepEqual(await page.evaluate(() => fixture.reads), [excelId]);
  assert.deepEqual(await page.evaluate(() => fixture.connections), []);
  await page.reload();
  await connect.waitFor();
  assert.deepEqual(await page.evaluate(() => fixture.reads), [excelId]);
  assert.deepEqual(await page.evaluate(() => fixture.connections), []);
  await connect.click();
  await page.waitForFunction(() => fixture.connections.length === 3);
  assert.deepEqual(await page.evaluate(() => fixture.connections), [
    ["preview", excelId, { method: "oauth2" }],
    ["confirm", id, { adopt: false, values: {} }],
    ["authorize", authorization],
  ]);
  assert.deepEqual(errors, []);
  console.log("PASS: an inline-coded DEV Home link shows one validated connection card live and after reload");
} finally {
  await client?.close();
}
