import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright";
const server = await createServer({
	configFile: false,
	optimizeDeps: {
		include: [
			"react",
			"react/jsx-runtime",
			"react-dom/client",
			"motion/react",
			"highlight.js/lib/common",
			"marked",
			"clsx",
		],
	},
	resolve: { dedupe: ["react", "react-dom"] },
	server: { port: 0 },
	esbuild: { jsx: "automatic" },
	plugins: [
		{
			name: "confirmation-test",
			configureServer(s) {
				s.middlewares.use("/confirmation-test", async (_req, res) => {
					const html = `<html><head><style>body{font:14px system-ui;padding:32px;background:#fafafa}section{background:white;padding:24px;border:1px solid #ddd;border-radius:12px;max-width:520px}button{padding:8px 16px;margin-right:12px}</style></head><body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatActivity } from '/desktop/renderer/chat/components/messages.tsx';
const id='12345678-1234-1234-1234-123456789abc';
const card={kind:'connector_tool_enablement',version:1,status:'confirmation_required',request_id:id,expires_at:new Date(Date.now()+60000).toISOString(),being_profile_id:id,installation_id:id,tool:{component_id:id,connection_id:id,export:'create_event',revision:2,contract_digest:'a'.repeat(64)}};
const tool={...card.tool,action:'feishu.create_event',description:'创建飞书日历日程',read_only:false,enabled:false,available:false,account_authorized:true};
window.fixture={writes:[]};
window.beings={home:{connectors:{tools:async()=>[tool],beingAccess:async()=>({enabled:true,being_profile_id:id}),installation:async()=>({desired_state:'enabled',root_release_id:id}),detail:async()=>({accounts:[{id,display_name:'飞书测试账号',usable:true}]}),setTool:async(installation,input)=>{window.fixture.writes.push({installation,input});return {...tool,enabled:true,available:true}}}}};
createRoot(document.getElementById('root')).render(React.createElement(ChatActivity,{showDetails:false,run:{start:Date.now()-1000,end:Date.now(),status:'done',entries:[{type:'tool',done:true,name:'kit_prepare_tool_enablement',resultDetail:JSON.stringify(card)}]}}));
</script></body></html>`;
					res.setHeader("Content-Type", "text/html");
					res.end(await s.transformIndexHtml("/confirmation-test", html));
				});
			},
		},
	],
});
let browser;
try {
	await server.listen();
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const page = await browser.newPage({ viewport: { width: 900, height: 700 } }),
		errors = [];
	page.setDefaultTimeout(15000);
	page.on("console", (m) => {
		if (m.type() === "error") console.error(m.text());
	});
	page.on("requestfailed", (r) => console.error(r.url(), r.failure()));
	page.on("pageerror", (e) => {
		errors.push(e.message);
		console.error(e.message);
	});
	const url = `${server.resolvedUrls.local[0]}confirmation-test`;
	await page.goto(url);
	await page.getByRole("button", { name: "确认开启", exact: true }).waitFor();
	assert.equal(await page.evaluate(() => fixture.writes.length), 0);
	await page.getByRole("button", { name: "取消", exact: true }).click();
	await page.getByText("已取消，本卡片未修改工具设置。").waitFor();
	assert.equal(await page.evaluate(() => fixture.writes.length), 0);
	await page.reload();
	await page.getByRole("button", { name: "确认开启", exact: true }).waitFor();
	await mkdir("output/playwright", { recursive: true });
	await page.screenshot({
		path: "output/playwright/connector-tool-confirmation.png",
	});
	await page.getByRole("button", { name: "确认开启", exact: true }).click();
	await page
		.getByText("工具已开启。请让 Being 重新检查后继续原任务。")
		.waitFor();
	const writes = await page.evaluate(() => fixture.writes);
	assert.equal(writes.length, 1);
	assert.equal(writes[0].input.confirm_write, true);
	assert.equal(writes[0].input.export, "create_event");
	assert.deepEqual(errors, []);
	console.log(
		"PASS: real chat tool-result card, cancel without write, confirmed exact write, success state",
	);
} finally {
	await browser?.close();
	await server.close();
}
