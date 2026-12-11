// agent 自验结论落盘（UI-R7，10-27 用户令「1 采的视频都要先你验过没问题才进入我审」）
// 用法（在工作台服务起来之后跑）：
//   node shots/agent_check.mjs --ep=2 --seg=SEG-4 --stage=first_pass --status=passed \
//        --run-tag=<preview manifest 里的在版 run_tag> --note="依据：…" \
//        --evidence="shots/qc_x/f12.png,lap med 5.4@1376x768"
// 口径：这里只写 agent_check（送审前置闸的账），绝不写用户判定 status——判定权归用户（skill 铁律18）。
// 服务端闸：status 枚举 / note 必填 / passed 必带 evidence / run_tag 必须等于页面上能看到的那一发。
const B = 'http://127.0.0.1:43117';
// 参数解析按"整串取到下一个 -- 前"不行（note 里有空格），必须逐个 argv 项取 = 右侧全部
// 10-27 实测：原先的 new RegExp('--ep=([^]*)') 是贪婪匹配，会把后面所有参数一起吞进 ep，
// 结果 Number('2 --seg=…')=NaN→JSON 里变 null，被服务端闸一句"ep 只认 1/2"拦下。
const arg = (n, d) => {
  const p = process.argv.slice(2).find(x => x.startsWith('--' + n + '='));
  return p ? p.slice(n.length + 3) : d;
};
const o = {
  ep: Number(arg('ep', 2)),
  seg: arg('seg'),
  stage: arg('stage', 'first_pass'),
  status: arg('status'),
  run_tag: arg('run-tag'),
  note: arg('note'),
  evidence: (arg('evidence', '') || '').split(',').map(s => s.trim()).filter(Boolean),
  at: new Date().toISOString(),
};
if (!o.seg || !o.status || !o.run_tag || !o.note) {
  console.error('缺参数：--seg --status --run-tag --note 都要给（--evidence 逗号分隔，判 passed 必填）');
  process.exit(2);
}
if (![1, 2].includes(o.ep) || !Number.isInteger(o.ep)) { console.error('--ep 只认 1/2（参数没解析对？），收到 ' + arg('ep', 2)); process.exit(2); }
const r = await fetch(B + '/api/agentcheck', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o),
  signal: AbortSignal.timeout(15000),
});
const j = await r.json().catch(() => ({}));
if (!r.ok || !j.ok) { console.error('✗ 被闸拦下：' + (j.error || ('HTTP ' + r.status))); process.exit(1); }
console.log(`✓ ${o.seg} ${o.stage} agent_check=${o.status}（用户判定当前=${j.user_status}）`);
if (j.user_verdict_voided) console.log('  注：这一段换了产物，用户在这一档的旧判定已作废回「待审」');
