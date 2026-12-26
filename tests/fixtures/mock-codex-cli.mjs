import fs from 'node:fs';

const argv = process.argv.slice(2);
let outFile = '';
let isResume = false;
let resumeThreadId = '';

for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '-o' && argv[i + 1]) {
    outFile = argv[i + 1];
    i += 1;
  } else if (argv[i] === 'resume') {
    isResume = true;
    const maybeId = argv[argv.length - 2];
    if (maybeId && !maybeId.startsWith('-')) resumeThreadId = maybeId;
  }
}

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});

process.stdin.on('end', async () => {
  const threadId = resumeThreadId || '01900000-0000-7000-8000-000000000001';
  console.log(JSON.stringify({ type: 'thread.started', thread_id: threadId }));
  console.log(JSON.stringify({ type: 'turn.started' }));

  if (prompt.includes('REVIEW_FALSE_POSITIVE_TEST')) {
    for (let i = 1; i <= 3; i += 1) {
      console.log(
        JSON.stringify({
          type: 'error',
          message: `Reconnecting... ${i}/5 (status_code=503, transient)`,
        }),
      );
      await new Promise((r) => setTimeout(r, 1300));
    }
    await new Promise((r) => setTimeout(r, 800));
    console.log(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_fp',
          type: 'agent_message',
          phase: 'commentary',
          text: '已恢复连接，继续正常分析目标文件。',
        },
      }),
    );
  }

  if (prompt.includes('STALL_SCORE_TEST')) {
    for (let i = 1; i <= 4; i += 1) {
      console.log(
        JSON.stringify({
          type: 'error',
          message: `Reconnecting... ${i}/5 (status_code=503, Our servers are currently overloaded)`,
        }),
      );
      await new Promise((r) => setTimeout(r, 1300));
    }
    await new Promise((r) => setTimeout(r, 10000));
  }

  if (prompt.includes('BILLING_STOP_TEST')) {
    console.log(
      JSON.stringify({
        type: 'turn.failed',
        error: { message: 'insufficient_quota: 当前账户余额不足，请充值' },
      }),
    );
    process.exit(1);
  }

  if (prompt.includes('SLOW_CANCEL_TEST')) {
    console.log(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_p1',
          type: 'agent_message',
          phase: 'commentary',
          text: '正在等待长程任务用于测试人工中止。',
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 15000));
  }

  console.log(
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_1',
        type: 'agent_message',
        phase: 'commentary',
        text: '正在按只读提示词核对目标文件并整理摘要。',
      },
    }),
  );

  await new Promise((r) => setTimeout(r, 150));

  console.log(
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_2',
        type: 'command_execution',
        command: 'powershell.exe -NoProfile -Command "Get-Content README.md -TotalCount 5"',
        exit_code: 0,
      },
    }),
  );

  const reply = isResume
    ? `RESUME_OK (thread=${threadId})`
    : `INTEGRATION_VERIFY_OK\n\n- prompt_len=${prompt.trim().length}`;

  console.log(
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_3',
        type: 'agent_message',
        text: reply,
      },
    }),
  );
  console.log(
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 120, cached_input_tokens: 0, output_tokens: 32 },
    }),
  );

  if (outFile) {
    fs.writeFileSync(outFile, reply, 'utf8');
  }
});
