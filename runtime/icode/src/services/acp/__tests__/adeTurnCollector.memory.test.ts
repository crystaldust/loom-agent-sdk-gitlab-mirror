import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = mkdtempSync(join(tmpdir(), 'loom-collector-memory-'))
const artifact = join(directory, 'collector.cjs')

beforeAll(async () => {
  // 独立 Node 堆和真实 GC 验证保留量。构建只写本用例的临时目录，不读写共享 dist。
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL('../adeTurnCollector.ts', import.meta.url))],
    target: 'node', format: 'cjs', outdir: directory, naming: 'collector.cjs',
  })
  if (!build.success) throw new Error(build.logs.map(log => log.message).join('\n'))
})

afterAll(() => rmSync(directory, { recursive: true, force: true }))

describe('AdeTurnCollector retained memory', () => {
  for (const kind of ['text', 'thinking', 'tool_use', 'tool_result']) {
    it(`${kind} 不保留截断前 32 MiB 来源`, () => {
      const output = execFileSync('node', ['--expose-gc', '-e', `
        const {createAdeTurnCollector}=require(process.argv[1]);
        const kind=process.argv[2];
        const activities=[];
        const collector=createAdeTurnCollector({sessionId:'s',budgetChars:16000,onActivity:a=>activities.push(a)});
        const heap=()=>{for(let i=0;i<4;i++)global.gc();return process.memoryUsage().heapUsed;};
        const before=heap();
        (()=>{
          const text=JSON.parse(JSON.stringify('x'.repeat(32*1024*1024)));
          const update=value=>collector.handleSessionUpdate({sessionId:'s',update:value});
          if(kind==='text'||kind==='thinking') update({sessionUpdate:kind==='text'?'agent_message':'agent_thought',messageId:'large',content:{type:'text',text}});
          else if(kind==='tool_use') update({sessionUpdate:'tool_call',toolCallId:'tool',rawInput:{body:text}});
          else {
            update({sessionUpdate:'tool_call',toolCallId:'tool'});
            update({sessionUpdate:'tool_call_update',toolCallId:'tool',status:'completed',content:[{type:'content',content:{type:'text',text}}]});
          }
          collector.handlePromptResult({stopReason:'end_turn'});
        })();
        const retainedBytes=heap()-before;
        const activity=activities.find(value=>value.kind===kind);
        console.log(JSON.stringify({retainedBytes,sourceTruncated:activity?.sourceTruncated}));
      `, artifact, kind], { encoding: 'utf8', timeout: 15_000 })
      const result: unknown = JSON.parse(output)
      if (typeof result !== 'object' || result === null || !('retainedBytes' in result) || !('sourceTruncated' in result)) {
        throw new Error('Memory probe did not report retainedBytes and sourceTruncated')
      }
      expect(result.sourceTruncated).toBe(true)
      // 实际保留预览仅几十 KiB，允许运行时噪声，但不能继续持有 32 MiB 来源。
      expect(result.retainedBytes).toBeLessThan(8 * 1024 * 1024)
    })
  }
})
